import fs from "node:fs";
import path from "node:path";

/**
 * Client boundary reads that declare their payload by cast (CON-01) — zero-tolerance guard.
 *
 * Lives next to its test in `packages/client/src/`; no application module imports it, so it is not in the browser bundle.
 *
 * Migration finished 2026-12-14: the 10 cast sites moved onto contract schemas/parsed transports; the
 * allowlist and `scripts/boundary-casts.mts` writer were removed. Any remaining call to a raw
 * `apiFetch*` / `unwrapData<…>` helper or a `json() as …` cast fails this guard.
 */
const ROOT = "packages/client/src";

const CALL_PATTERNS = [
  new RegExp(
    ["(?<!function )\\bapiFetch", "(Optional|Data|DataOptional)?", "\\s*[<(]"].join(""),
    "g",
  ),
  /\bunwrapData\s*</g,
  /\bjson\(\s*\)\s*as\s+/g,
];

function stripComments(source: string): string {
  // Comments are prose (this module's docblock names the patterns); counting them would drift on documentation edits.
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (
      /\.tsx?$/.test(entry.name) &&
      !/\.test\.tsx?$/.test(entry.name) &&
      !/\.test-helper\.tsx?$/.test(entry.name)
    )
      out.push(full);
  }
  return out;
}

export function countCasts(root = ROOT): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const file of walk(root)) {
    const source = stripComments(fs.readFileSync(file, "utf8"));
    const found = CALL_PATTERNS.reduce(
      (sum, pattern) => sum + (source.match(pattern)?.length ?? 0),
      0,
    );
    if (found > 0) counts[file.replace(/\\/g, "/")] = found;
  }
  return Object.fromEntries(
    Object.entries(counts).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
}
