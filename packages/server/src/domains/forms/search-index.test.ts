import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * The submissions search index (RFC-FORM-003 §6) — the ordered pair the L17 handoff §5.3 named.
 *
 * The search matches **answer values**, not the row's JSON text, so an index over `data::text` would never be read:
 * the planner cannot use an index on an expression the predicate does not reference. The fix is a pair, and this file
 * pins both halves together so a later edit cannot index one thing and read another:
 *
 * 1. the migration's generated column is `string_agg(value …)` over `jsonb_each_text(data)` — values, never keys —
 *    with a GIN trigram index over it;
 * 2. the adapter's clause reads `search_text ILIKE …`, and never `jsonb_each_text` (whose per-row set-returning probe
 *    is what made the search a sequential scan).
 *
 * `adapters/postgres.test.ts` asserts half 2 against the rendered SQL; this file asserts half 1 against the shipped
 * migration, plus the journal entry that makes it run.
 */

const DRIZZLE_DIR = new URL("../../../drizzle/", import.meta.url);
const JOURNAL = new URL("../../../drizzle/meta/_journal.json", import.meta.url);

/**
 * Every shipped migration, concatenated.
 *
 * The journal was squashed into one baseline (RFC-WORKFLOW-008): the objects this file pins used to live in
 * `0055_l19_forms_ops.sql`, and an assertion on that file name now asserts history rather than the shipped schema.
 * What matters is that `db:migrate` runs a migration containing them, so the search reads an index that exists.
 */
function migrationSql(): string {
  return readdirSync(fileURLToPath(DRIZZLE_DIR))
    .filter((name) => name.endsWith(".sql"))
    .sort()
    .map((name) => readFileSync(new URL(name, DRIZZLE_DIR), "utf8"))
    .join("\n");
}

/** The migration's statements, with the explanatory comments removed (they quote the rejected designs). */
function statementsOnly(): string {
  return migrationSql()
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n");
}

describe("the search index migration", () => {
  it("is in the journal, so `db:migrate` runs it", () => {
    const journal = JSON.parse(readFileSync(JOURNAL, "utf8")) as {
      entries: { idx: number; tag: string }[];
    };
    // The squash leaves one ordered baseline; every entry must name a file that exists, which is what "the
    // migration this test asserts on is actually run" means now.
    expect(journal.entries.length).toBeGreaterThan(0);
    for (const entry of journal.entries) {
      expect(readdirSync(fileURLToPath(DRIZZLE_DIR))).toContain(`${entry.tag}.sql`);
    }
    expect(journal.entries.map((entry) => entry.idx)).toEqual(
      journal.entries.map((_, index) => index),
    );
  });

  it("computes the column from the answer values, ordered, so the value is immutable and deterministic", () => {
    const sql = migrationSql();
    expect(sql).toContain("CREATE EXTENSION IF NOT EXISTS pg_trgm");
    expect(sql).toContain("CREATE FUNCTION form_submissions_search_text(data jsonb)");
    expect(sql).toContain("LANGUAGE sql IMMUTABLE PARALLEL SAFE");
    // Values, not keys: `value` is aggregated, and `key` is only the ordering. A column built from `data::text` would
    // reintroduce the "searching email matches every row" defect the gate exists to prevent.
    expect(sql).toContain("string_agg(value, ' ' ORDER BY key)");
    expect(sql).toContain("jsonb_each_text(data)");
    // No statement indexes `data::text`: that was the rejected design, and it is only mentioned in the comment.
    expect(statementsOnly()).not.toContain("data::text");
  });

  it("adds a STORED generated column and a GIN trigram index over it", () => {
    const sql = migrationSql();
    // A squashed baseline creates the column inline (no `ADD COLUMN`): assert the definition, not the DDL shape.
    expect(sql).toContain(
      '"search_text" text GENERATED ALWAYS AS (form_submissions_search_text(data)) STORED',
    );
    expect(sql).toContain(
      'CREATE INDEX "form_submissions_search_text_trgm" ON "form_submissions" USING gin ("search_text" gin_trgm_ops)',
    );
    // The index is on the generated column, not on `data`: an index the predicate does not read is a write cost with
    // no read benefit, which is exactly the mistake the handoff warned about.
    expect(sql).not.toMatch(/gin \("data"\)/);
  });

  it("carries the labels column and its containment index in the same migration", () => {
    // One journal change for the lane's schema work: the columns are added together, so a half-applied migration
    // cannot leave the tag feature reading a column that does not exist.
    const sql = migrationSql();
    expect(sql).toMatch(/"tags" text\[\] DEFAULT '\{\}'::text\[\] NOT NULL/);
    expect(sql).toContain(
      'CREATE INDEX "form_submissions_tags" ON "form_submissions" USING gin ("tags")',
    );
  });
});

describe("the adapter reads what the migration indexes", () => {
  it("matches `search_text`, never the per-row `jsonb_each_text` probe", () => {
    const source = readFileSync(new URL("./adapters/postgres.ts", import.meta.url), "utf8");
    expect(source).toContain("search_text ilike");
    // The old clause interpolated the column into a set-returning function: that interpolation is what must be gone
    // (it stays mentioned in the comment that explains where the aggregation moved).
    expect(source).not.toContain("jsonb_each_text(${");
  });
});
