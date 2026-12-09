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
 *    migrations (`packages/server/drizzle/0*.sql` before `0057`) and its generated snapshots (`meta/`). A migration is
 *    an applied fact; renaming inside it would describe a schema that never existed. The rename migration `0057` itself
 *    *is* in scope, and is the only `.sql` file that may mention the old names — as the target of its own statements.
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
    prefix:
      /^packages\/server\/drizzle\/0(?:0[0-9][0-9]|1[0-9][0-9]|2[0-9][0-9]|3[0-9][0-9]|4[0-9][0-9]|5[0-6])_/,
    reason:
      "applied migrations are immutable facts; 0057 is the rename that retires the vocabulary",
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

function isAllowedTerm(line: string): boolean {
  return ALLOWED_TERMS.some(({ pattern }) => pattern.test(line));
}

/** Scan one file's text. Exported so the self-test can prove the scanner detects a planted legacy name. */
export function scanText(
  relativePath: string,
  text: string,
  isExcludedPath: (path: string) => boolean = isExcluded,
): Violation[] {
  if (isExcludedPath(relativePath)) return [];
  const violations: Violation[] = [];
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    const match = LEGACY.exec(line);
    if (!match) continue;
    if (isAllowedTerm(line)) continue;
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
