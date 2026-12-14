import fs from "node:fs";
import path from "node:path";

/**
 * Hardcoded UI copy, counted (AUDIT-HARDCODED-COPY, 2026-12-12) — zero-tolerance guard.
 *
 * Copy arrives as flat props from a layout document (`spec-driven-ui`); a literal in TSX is the third
 * source that has no translator and no store override. Three classes are counted:
 *
 *   - `jsx`         an English text node between tags — `>Or describe it<`
 *   - `placeholder` a `placeholder="…"` string that starts with a letter
 *   - `accessible`  a `title="…"` / `aria-label="…"` string that starts with a letter
 *
 * Migration finished 2026-12-14: the 280 legacy sites in 52 files moved to flat label props/
 * defaults/seed (catalog schema + layout-defaults); the allowlist and `scripts/no-hardcoded-copy.mts`
 * writer were removed. Any new literal fails the test.
 *
 * This is a **proxy metric**: it counts rendered literals, not "copy that matters". A data hint
 * (`0 3 * * *`, `en-US (optional)`) counts here even though a locale may keep it identical, and
 * server data (ids, error text) never counts. Lives next to its test; no application module imports it.
 */
const ROOT = "packages/client/src";

export type CopyCounts = {
  jsx: number;
  placeholder: number;
  accessible: number;
};

const PATTERNS: ReadonlyArray<readonly [keyof CopyCounts, RegExp]> = [
  ["jsx", />\s*[A-Z][A-Za-z][^<>{}]{2,60}</g],
  ["placeholder", /placeholder="[A-Za-z]/g],
  ["accessible", /(aria-label|title)="[A-Za-z]/g],
];

export function countInSource(source: string): CopyCounts {
  const counts: CopyCounts = { jsx: 0, placeholder: 0, accessible: 0 };
  for (const [key, pattern] of PATTERNS) {
    counts[key] = source.match(pattern)?.length ?? 0;
  }
  return counts;
}

export function totalOf(counts: CopyCounts): number {
  return counts.jsx + counts.placeholder + counts.accessible;
}

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (/\.tsx$/.test(entry.name) && !/\.test\.tsx$/.test(entry.name)) out.push(full);
  }
  return out;
}

export function countCopy(root = ROOT): Record<string, CopyCounts> {
  const counts: Record<string, CopyCounts> = {};
  for (const file of walk(root)) {
    const found = countInSource(fs.readFileSync(file, "utf8"));
    if (totalOf(found) > 0) counts[file.replace(/\\/g, "/")] = found;
  }
  return Object.fromEntries(
    Object.entries(counts).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
}
