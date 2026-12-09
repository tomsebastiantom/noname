import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * **The zero-legacy-vocabulary scan** (ADR-RUNTIME-NAMING-AND-AGGREGATE-PORT §7.2).
 *
 * The hard rename has no compatibility layer, so the only defence left is a test that reads the tree and refuses the
 * old vocabulary anywhere it is reachable from code, schema, routes, events, metrics, contracts or living docs. It runs
 * on every `pnpm test`, which is also why it is cheap: no TypeScript, no imports, one pass over the files that matter.
 *
 * Two kinds of exception exist, and both are named rather than silent:
 *
 * 1. **Structural exclusions** — paths that are *records of a past state* and cannot be rewritten without falsifying it:
 *    dated docs (`docs/<date>/`), the progress ledgers, `docs/archive/`, the docs site's dated ADRs, drizzle's applied
 *    migrations (`packages/server/drizzle/0*.sql` **up to `0056`**) and its generated snapshots (`meta/`). A migration
 *    is an applied fact; renaming inside it would describe a schema that never existed. From `0057` on, migrations
 *    **are scanned**: `0057` is the rename itself and may name the old vocabulary only in the FROM position of its own
 *    statements (path-scoped allowance below), and `0059` may document in a comment the two legacy enum labels it
 *    deliberately leaves in place (also allow-listed, comment lines only). Any other migration that spells the old
 *    vocabulary is a violation.
 * 2. **Vendor terms** — ZITADEL calls a service account a *machine user* and its key a *machine key*; its management
 *    API path (`/management/v1/users/machine`) and its container's first-instance config keys are ZITADEL's vocabulary,
 *    not ours, and renaming them would either break the local stack or misdescribe the vendor's API. The list below is
 *    exhaustive and each entry says why it is allowed.
 */

const REPO_ROOT = (() => {
  let directory = dirname(fileURLToPath(import.meta.url));
  while (!existsSync(join(directory, "pnpm-workspace.yaml"))) {
    const parent = dirname(directory);
    if (parent === directory) throw new Error("repository root not found");
    directory = parent;
  }
  return directory;
})();

const SCANNED_EXTENSIONS = [
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".mjs",
  ".cjs",
  ".js",
  ".jsx",
  ".sql",
  ".json",
  ".yml",
  ".yaml",
  ".md",
];

/** Paths that are a record of a past state (see the class comment): never rewritten. */
const STRUCTURAL_EXCLUSIONS: readonly { readonly prefix: RegExp; readonly reason: string }[] = [
  { prefix: /^\.git\//, reason: "git objects are history" },
  {
    prefix: /^\.dsh\//,
    reason: "git-ignored agent scratch (rename script, rehearsal output), not part of the tree",
  },
  { prefix: /^node_modules\//, reason: "installed dependencies" },
  { prefix: /^pnpm-lock\.yaml$/, reason: "lockfile" },
  {
    prefix: /^docs\/(?:19|20)\d{2}-\d{2}-\d{2}\//,
    reason: "dated record of the state at that date",
  },
  { prefix: /^docs\/archive\//, reason: "archived record" },
  {
    prefix: /^docs\/progress\//,
    reason: "lane ledgers are the record of what was done, in the words of that time",
  },
  { prefix: /^docs\/README-/, reason: "monthly index of the dated records" },
  { prefix: /^docs\/AUDITS-CLOSED\.md$/, reason: "closed-audit record" },
  { prefix: /^docs\/product\//, reason: "product findings record" },
  { prefix: /^apps\/docs\/docs\/decisions\//, reason: "dated ADRs on the docs site" },
  {
    prefix: /^packages\/server\/drizzle\/meta\//,
    reason: "drizzle's generated snapshot history",
  },
  {
    // P2 T4: the range stops at 0056. The old exclusion covered every `0xxx` and every `5xx` migration, so `0057`–`0299`
    // were never read — a migration added after the rename could reintroduce the vocabulary and the scan would not see
    // it. From 0057 on, the scan reads migrations; the two files that must mention the old names say so explicitly below.
    prefix: /^packages\/server\/drizzle\/0(?:0[0-4][0-9]|05[0-6])_/,
    reason:
      "applied migrations before the rename are immutable facts; 0057 onward is scanned (see ALLOWED_LINES)",
  },
  {
    prefix: /^packages\/server\/src\/domains\/runtime\/legacy-vocabulary-scan\.test\.ts$/,
    reason: "this scanner: it must spell the vocabulary it forbids (patterns, self-test fixtures)",
  },
  { prefix: /^(?:[\w.-]+\/)*(?:dist|build|coverage|\.next|\.turbo)\//, reason: "build output" },
];

/**
 * The two vocabularies that are **not** ours to rename here: the vendor's, and one stored document format.
 *
 * Every entry is exhaustive and carries the reason it survives. `machine-state:` / `machine-final:` are the
 * `end.reason` prefixes written into workflow documents that are **already published**; the document computer reads a
 * document's target state back with `startsWith`, so renaming them without republishing every definition (the
 * `plan:aggregate-backfill --apply` estate operation) would make every existing document answer "no target state" and
 * every transition on a live instance fail. That rename is a data migration, not a vocabulary edit — recorded in L34's
 * ledger as the one named follow-up.
 */
const ALLOWED_TERMS: readonly { readonly pattern: RegExp; readonly why: string }[] = [
  {
    pattern: /\bmachine-(?:state|final):/,
    why: "stored document format: the `end.reason` prefix of already-published workflow documents (a republish is the rename)",
  },
  {
    pattern: /ZITADEL_(?:FIRSTINSTANCE_[A-Z_]*MACHINE[A-Z_]*|MACHINE_KEY_(?:PATH|JSON))/,
    why: "ZITADEL's service-account key: the env name the local stack and deploy charts already use",
  },
  {
    pattern: /\/management\/v1\/users\/machine\b/,
    why: "ZITADEL Management API path for creating a machine user",
  },
  {
    pattern: /(?:\b[Mm]achine[ -](?:user|key|token|identity|actor)s?\b|\bmachine-user\b)/,
    why: "ZITADEL's term for a service account and its credential",
  },
  { pattern: /^\s*Machine(?:Key)?:/, why: "ZITADEL Management API request body keys" },
];

/**
 * Lines that **one named file** may carry, each with the reason it survives.
 *
 * Path-scoped on purpose: the same sentence in any other file is a violation, so allowing it here cannot widen the scan.
 * Both entries are migrations that are scanned (from `0057` on) and genuinely have to name the retired vocabulary — as
 * the target of a rename, or as a comment about a label the enum migration deliberately keeps.
 */
const ALLOWED_LINES: readonly {
  readonly path: RegExp;
  readonly pattern: RegExp;
  readonly why: string;
}[] = [
  {
    path: /^packages\/server\/drizzle\/0057_l34_runtime_rename\.sql$/,
    // Comments and its own ALTER/DROP statements only: the old name appears in the FROM position of the rename, which
    // cannot be written any other way. Any other statement in this file naming the vocabulary is still a violation.
    pattern: /^(?:\s*--|\s*(?:ALTER|DROP)\b)/,
    why: "the rename migration itself: the old name appears only in the FROM position of its own ALTER/DROP statement",
  },
  {
    path: /^packages\/server\/drizzle\/0059_l52_agent_enum_aggregate_type\.sql$/,
    pattern: /^\s*--/,
    why: "0059 documents the two legacy enum labels it deliberately leaves in place (ADD VALUE cannot remove a label); comments only, no statement there names the old vocabulary",
  },
];

export interface Violation {
  readonly file: string;
  readonly line: number;
  readonly token: string;
  readonly text: string;
}

const LEGACY = /[A-Za-z0-9_@./-]*machine[A-Za-z0-9_@./-]*/i;

function isExcluded(relativePath: string): boolean {
  return STRUCTURAL_EXCLUSIONS.some(({ prefix }) => prefix.test(relativePath));
}

/** A line is allowed when a vendor/stored-format term matches anywhere, or a named file may carry it for its reason. */
function isAllowedLine(relativePath: string, line: string): boolean {
  if (ALLOWED_TERMS.some(({ pattern }) => pattern.test(line))) return true;
  return ALLOWED_LINES.some(({ path, pattern }) => path.test(relativePath) && pattern.test(line));
}

/** Scan one file's text. Exported so the self-test can prove the scanner detects a planted legacy name. */
export function scanText(
  relativePath: string,
  text: string,
  isExcludedPath: (path: string) => boolean = isExcluded,
  isAllowed: (path: string, line: string) => boolean = isAllowedLine,
): Violation[] {
  if (isExcludedPath(relativePath)) return [];
  const violations: Violation[] = [];
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    const match = LEGACY.exec(line);
    if (!match) continue;
    if (isAllowed(relativePath, line)) continue;
    violations.push({
      file: relativePath,
      line: index + 1,
      token: match[0],
      text: line.trim().slice(0, 160),
    });
  }
  return violations;
}

/**
 * The files the scan reads: **tracked** files only.
 *
 * A filesystem walk also picks up local artifacts — `.playwright-mcp/` page dumps from a UI run, a stray pnpm store, a
 * generated docusaurus cache — and those carry the old vocabulary because they are snapshots of past pages. Scanning them
 * made the gate depend on whether a browser run happened in the same checkout (it flapped red after a walk), which is not
 * a property of the repository. `git ls-files` is the repository, by definition; the structural exclusions then narrow it.
 */
function trackedFiles(): string[] {
  const output = execFileSync("git", ["ls-files", "-z"], { cwd: REPO_ROOT, encoding: "utf8" });
  return output
    .split("\0")
    .filter(Boolean)
    .filter((path) => SCANNED_EXTENSIONS.some((extension) => path.endsWith(extension)));
}

export function scanRepository(): Violation[] {
  return trackedFiles().flatMap((path) =>
    scanText(path, readFileSync(join(REPO_ROOT, path), "utf8")),
  );
}

describe("no legacy machine vocabulary survives the rename", () => {
  it("scanner detects a planted legacy name (the test can fail)", () => {
    const planted = [
      'const machineInstances = db.select().from("machine_instances");',
      "POST /api/machines/cart/start",
      'eventBus.publish("machine.transition", payload);',
      "noname_machine_post_commit_hook_failures_total",
      "| `machines` | the instance store |",
    ];
    for (const line of planted) {
      const violations = scanText("planted.ts", line);
      expect(violations, line).toHaveLength(1);
    }
    // …and a clean line, a vendor term, and an excluded path stay clean.
    expect(scanText("clean.ts", "const aggregateInstances = runtime.aggregateType;")).toEqual([]);
    expect(scanText("vendor.ts", "process.env.ZITADEL_MACHINE_KEY_PATH")).toEqual([]);
    expect(scanText("docs/2026-12-08/OLD.md", "machine_instances everywhere")).toEqual([]);
  });

  it("scans migrations from 0057 on, allowing only the two files that must name the old vocabulary (P2 T4)", () => {
    const rename = 'ALTER TABLE "machine_instances" RENAME TO "aggregate_instances";';
    // Before the rename a migration is an immutable record and stays out of scope.
    expect(
      scanText("packages/server/drizzle/0056_fearless_hitman.sql", 'DROP TABLE "machines";'),
    ).toEqual([]);
    // From 0057 on it is scanned. This assertion is the parent-failing one: the old exclusion also covered `05xx` and
    // `0xxx`, so this line used to come back clean and a post-rename migration could reintroduce the vocabulary unseen.
    expect(
      scanText(
        "packages/server/drizzle/0058_audience_type_vocabulary.sql",
        'ALTER TABLE "machines" ADD COLUMN "machine_name" text;',
      ),
    ).toHaveLength(1);
    // The rename statement itself is allowed — in its own file only.
    expect(scanText("packages/server/drizzle/0057_l34_runtime_rename.sql", rename)).toEqual([]);
    expect(
      scanText("packages/server/drizzle/0058_audience_type_vocabulary.sql", rename),
    ).toHaveLength(1);
    // 0059's comment about the retained enum labels is allowed; a *statement* naming one is not: the allowance is
    // comment-only, so the file cannot use it to smuggle a legacy label back into the schema.
    expect(
      scanText(
        "packages/server/drizzle/0059_l52_agent_enum_aggregate_type.sql",
        "-- `machine` / `generate_machine` are left in place: ADD VALUE cannot remove a label",
      ),
    ).toEqual([]);
    expect(
      scanText(
        "packages/server/drizzle/0059_l52_agent_enum_aggregate_type.sql",
        `ALTER TYPE "agent_task_type" ADD VALUE 'generate_machine';`,
      ),
    ).toHaveLength(1);
  });

  // Reading every file in the tree is IO-bound: under the full suite's parallel load this pass takes 10-20 s, and
  // the 15 s default timeout made it fail as a timeout while a concurrent suite was writing. The bound is generous and
  // explicit because a repository scan is exactly the kind of test whose cost is the point of it.
  it("the repository contains zero legacy identifiers outside the named records and allowed terms", {
    timeout: 120_000,
  }, () => {
    const violations = scanRepository();
    const report = violations
      .slice(0, 40)
      .map(
        (violation) =>
          `${violation.file}:${violation.line}  ${violation.token}  | ${violation.text}`,
      )
      .join("\n");
    expect(violations, `${violations.length} legacy name(s) survive:\n${report}`).toEqual([]);
  });
});
