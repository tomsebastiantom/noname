import fs from "node:fs";
import path from "node:path";

/**
 * Client `/api/…` path literals (CON-03) — zero-tolerance guard after the migration.
 *
 * The 7 literal paths that existed on 2026-12-14 were moved onto contract route
 * constants/helpers in `@noname/contracts`. A new quoted `/api/...` literal in client
 * source is now a failure; there is no allowlist or snapshot.
 *
 * Limitation, unchanged: the scan is lexical. A path built by concatenation or inside
 * a nested template is not counted, so route helpers must be the convention in review.
 */
const ROOT = "packages/client/src";
const LITERAL = /["'`](\/api\/[^"'`\s]+)["'`]/g;

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (
      /\.tsx?$/.test(entry.name) &&
      !/\.test\./.test(entry.name) &&
      !/\.test-helper\.tsx?$/.test(entry.name)
    )
      out.push(full);
  }
  return out;
}

export function countPathLiterals(root = ROOT): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const file of walk(root)) {
    const source = fs
      .readFileSync(file, "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    const found = source.match(LITERAL)?.length ?? 0;
    if (found > 0) counts[file.replace(/\\/g, "/")] = found;
  }
  return Object.fromEntries(
    Object.entries(counts).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
}
