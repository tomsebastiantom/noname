import fs from "node:fs";
import path from "node:path";

/**
 * Hardcoded UI copy, counted (AUDIT-HARDCODED-COPY, 2026-12-12).
 *
 * Copy is supposed to arrive as flat props from a layout document (`spec-driven-ui`); a literal in TSX is the third
 * source that has no translator and no store override. Three classes are counted, because each is a word a person
 * reads and each was found in the sweep behind `docs/2026-12-12/AUDIT-HARDCODED-COPY.md`:
 *
 *   - `jsx`         an English text node between tags — `>Or describe it<`
 *   - `placeholder` a `placeholder="…"` string that starts with a letter
 *   - `accessible`  a `title="…"` / `aria-label="…"` string that starts with a letter
 *
 * This is a **proxy metric**, like `boundary-casts.ts`: it counts rendered literals, not "copy that matters". A data
 * hint (`0 3 * * *`, `en-US (optional)`) counts here even though a locale may keep it identical, and server data
 * (ids, error text) never counts. The allowlist is the record of the current number per file; the ratchet is that it
 * may only fall, one reviewed file at a time.
 *
 * Lives next to its test in `packages/client/src/`; no application module imports it, so it is not in the browser bundle.
 */
const ROOT = "packages/client/src";
const ALLOWLIST = "packages/client/src/lib/no-hardcoded-copy.allow.json";

export type CopyCounts = {
  jsx: number;
  placeholder: number;
  accessible: number;
};

export type CopyAllowlist = Record<string, CopyCounts>;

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

export function countCopy(root = ROOT): CopyAllowlist {
  const counts: CopyAllowlist = {};
  for (const file of walk(root)) {
    const found = countInSource(fs.readFileSync(file, "utf8"));
    if (totalOf(found) > 0) counts[file.replace(/\\/g, "/")] = found;
  }
  return Object.fromEntries(
    Object.entries(counts).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
}

export function readAllowlist(file = ALLOWLIST): CopyAllowlist {
  return JSON.parse(fs.readFileSync(file, "utf8")) as CopyAllowlist;
}

export function writeAllowlist(counts: CopyAllowlist, file = ALLOWLIST): void {
  fs.writeFileSync(file, `${JSON.stringify(counts, null, 2)}\n`);
}

export function totalCopy(counts: CopyAllowlist): number {
  return Object.values(counts).reduce((sum, entry) => sum + totalOf(entry), 0);
}

export function formatCounts(counts: CopyCounts): string {
  return `${counts.jsx} jsx, ${counts.placeholder} placeholder, ${counts.accessible} accessible`;
}

/**
 * The ratchet. Returns one line per disagreement; empty means the tree matches the snapshot.
 *
 * The comparison is **exact** in both directions, on purpose: a conversion that lowers a file must write the new
 * number down in the same commit, otherwise the file could regress back up to the stale entry and the test would
 * still pass. That is the difference between a snapshot and a ratchet.
 */
export function compareCopy(current: CopyAllowlist, allowed: CopyAllowlist): string[] {
  const issues: string[] = [];
  for (const [file, counts] of Object.entries(current)) {
    const entry = allowed[file];
    if (!entry) {
      issues.push(
        `new copy site: ${file} (${formatCounts(counts)}) — move it to the label bundle or argue for it here`,
      );
      continue;
    }
    for (const key of ["jsx", "placeholder", "accessible"] as const) {
      if (counts[key] > entry[key]) {
        issues.push(`copy grew: ${file} ${key} ${entry[key]} → ${counts[key]}`);
      } else if (counts[key] < entry[key]) {
        issues.push(`lower the allowlist: ${file} ${key} ${entry[key]} → ${counts[key]}`);
      }
    }
  }
  for (const file of Object.keys(allowed)) {
    if (!(file in current)) {
      issues.push(`stale allowlist entry: ${file} has no literals left — delete the entry`);
    }
  }
  return issues;
}
