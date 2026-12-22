export type MigrationClass = "expand" | "backfill" | "destructive" | "unknown";

export type ClassifiedStatement = {
  file: string;
  index: number;
  sql: string;
  class: MigrationClass;
  reason: string;
  /**
   * True when the statement is not safe to apply unattended: it either locks writes (non-concurrent index build) or needs data before it can
   * succeed (NOT NULL column without a default). Separate from `class` so existing report consumers keep working.
   */
  unsafe: boolean;
};

export type MigrationReport = {
  statements: ClassifiedStatement[];
  destructive: number;
  /** Count of `unsafe` statements — what the release gate refuses. */
  unsafe: number;
  promotable: boolean;
};

const DESTRUCTIVE: ReadonlyArray<{ pattern: RegExp; reason: string }> = [
  { pattern: /\bdrop\s+table\b/i, reason: "DROP TABLE" },
  { pattern: /\bdrop\s+column\b/i, reason: "DROP COLUMN" },
  { pattern: /\brename\s+column\b/i, reason: "RENAME COLUMN" },
  { pattern: /\brename\s+to\b/i, reason: "RENAME TO" },
  { pattern: /\balter\s+column\b[\s\S]*\btype\b/i, reason: "ALTER COLUMN TYPE" },
  { pattern: /\bdrop\s+type\b/i, reason: "DROP TYPE" },
  { pattern: /\btruncate\b/i, reason: "TRUNCATE" },
  { pattern: /\bdelete\s+from\b/i, reason: "DELETE FROM" },
  { pattern: /\bdrop\s+constraint\b/i, reason: "DROP CONSTRAINT" },
];

const EXPAND: ReadonlyArray<{ pattern: RegExp; reason: string }> = [
  { pattern: /^create\s+table\b/i, reason: "CREATE TABLE" },
  { pattern: /^create\s+type\b/i, reason: "CREATE TYPE" },
  { pattern: /^create\s+(unique\s+)?index\b/i, reason: "CREATE INDEX" },
  { pattern: /^create\s+sequence\b/i, reason: "CREATE SEQUENCE" },
  { pattern: /\badd\s+column\b/i, reason: "ADD COLUMN" },
  { pattern: /\badd\s+constraint\b/i, reason: "ADD CONSTRAINT" },
];

const BACKFILL: ReadonlyArray<{ pattern: RegExp; reason: string }> = [
  { pattern: /^insert\s+into\b/i, reason: "INSERT" },
  { pattern: /^update\b/i, reason: "UPDATE" },
];

/** Split Drizzle output on its statement separator and drop SQL comments. */
export function splitMigrationStatements(sql: string): string[] {
  return sql
    .split("--> statement-breakpoint")
    .map((part) =>
      part
        .split("\n")
        .filter((line) => !line.trim().startsWith("--"))
        .join("\n")
        .trim(),
    )
    .filter(Boolean)
    .map((statement) => statement.replace(/;+\s*$/, ""));
}

// Drizzle emits `ADD COLUMN "x" boolean DEFAULT false NOT NULL`, where the default precedes NOT NULL.
// DEFAULT detection must stay inside the same ADD COLUMN action and ignore quoted identifiers/literals:
// `ADD COLUMN "default" text NOT NULL` is an unsafe column named default, and a mixed ALTER can have
// one safe action and one unsafe action.
const ADD_COLUMN = /\badd\s+column\b/i;
const NOT_NULL = /\bnot\s+null\b/i;
const HAS_DEFAULT = /\bdefault\b/i;
const SET_NOT_NULL = /\bset\s+not\s+null\b/i;
const NON_CONCURRENT_INDEX = /^create\s+(unique\s+)?index\b(?!\s+concurrently)/i;
// A unique index built non-concurrently also blocks writes; both non-CONCURRENTLY forms are flagged by the same check.

/** Split a DDL statement on top-level commas, leaving quoted text and parenthesised lists intact. */
function splitTopLevelActions(sql: string): string[] {
  const actions: string[] = [];
  let current = "";
  let depth = 0;
  let quote: "'" | '"' | null = null;
  for (let index = 0; index < sql.length; index += 1) {
    const char = sql.charAt(index);
    if (quote) {
      current += char;
      if (char === quote) {
        if (sql.charAt(index + 1) === quote) {
          current += sql.charAt(index + 1);
          index += 1;
        } else {
          quote = null;
        }
      }
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      current += char;
      continue;
    }
    if (char === "(") depth += 1;
    else if (char === ")") depth = Math.max(0, depth - 1);
    else if (char === "," && depth === 0) {
      actions.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  actions.push(current);
  return actions;
}

/** Replace quoted identifiers and string literals with spaces so keywords inside them are not counted. */
function stripQuotedSql(sql: string): string {
  let output = "";
  let quote: "'" | '"' | null = null;
  for (let index = 0; index < sql.length; index += 1) {
    const char = sql.charAt(index);
    if (quote) {
      if (char === quote) {
        if (sql.charAt(index + 1) === quote) index += 1;
        else quote = null;
      }
      output += " ";
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      output += " ";
      continue;
    }
    output += char;
  }
  return output;
}

function columnConstraintBackfillReason(sql: string): string | null {
  for (const action of splitTopLevelActions(sql)) {
    const unquoted = stripQuotedSql(action);
    // SET NOT NULL needs the existing rows filled first, even in a mixed ALTER with a safe ADD COLUMN.
    if (SET_NOT_NULL.test(unquoted)) return "SET NOT NULL (needs backfill)";
    if (ADD_COLUMN.test(unquoted) && NOT_NULL.test(unquoted) && !HAS_DEFAULT.test(unquoted)) {
      return "ADD COLUMN NOT NULL (needs DEFAULT or backfill)";
    }
  }
  return null;
}

export function classifyStatement(sql: string): {
  class: MigrationClass;
  reason: string;
  unsafe: boolean;
} {
  for (const rule of DESTRUCTIVE) {
    if (rule.pattern.test(sql)) return { class: "destructive", reason: rule.reason, unsafe: true };
  }
  // Ordered before EXPAND: these match `ADD COLUMN` / `CREATE INDEX` too, and the narrower answer is the true one.
  const backfillReason = columnConstraintBackfillReason(sql);
  if (backfillReason) {
    return {
      class: "backfill",
      reason: backfillReason,
      unsafe: true,
    };
  }
  if (NON_CONCURRENT_INDEX.test(sql)) {
    return { class: "expand", reason: "CREATE INDEX (not CONCURRENTLY)", unsafe: true };
  }
  for (const rule of EXPAND) {
    if (rule.pattern.test(sql)) return { class: "expand", reason: rule.reason, unsafe: false };
  }
  for (const rule of BACKFILL) {
    if (rule.pattern.test(sql)) return { class: "backfill", reason: rule.reason, unsafe: false };
  }
  return { class: "unknown", reason: "unclassified statement", unsafe: true };
}

export function classifyMigration(file: string, sql: string): ClassifiedStatement[] {
  return splitMigrationStatements(sql).map((statement, index) => ({
    file,
    index,
    sql: statement,
    ...classifyStatement(statement),
  }));
}

export function classifyMigrations(
  files: ReadonlyArray<{ file: string; sql: string }>,
): MigrationReport {
  const statements = files.flatMap(({ file, sql }) => classifyMigration(file, sql));
  const destructive = statements.filter((statement) => statement.class === "destructive").length;
  const unsafe = statements.filter((statement) => statement.unsafe).length;
  return { statements, destructive, unsafe, promotable: destructive === 0 };
}
