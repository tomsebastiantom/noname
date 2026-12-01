import fs from "node:fs";
import path from "node:path";

/**
 * Client `/api/…` path literals (CON-03).
 *
 * The audit's ~158 is reproducible: **158** quoted literals including test files, **149** in the 31 production files this
 * scan covers. Both are a **floor**, and this is a **proxy metric**: the regex needs a quote immediately before `/api/`, so
 * `const base = "/api"; \`${base}/flags\`` is invisible — the number can fall by evasion as easily as by migration, and
 * the finding's actual deliverable is the `{ method, path, response }` descriptor, which this does not produce.
 *
 * Each counted literal is a path a client module spells itself instead of importing a route constant, so a server-side rename
 * compiles everywhere and 404s at runtime. `flagsRoutes` and `analyticsTracesRoutes` are the two families migrated; a migration
 * shows up here as a file's count dropping.
 *
 * `regressions()` is the one comparison the guard and the CLI both use — the previous tool in this cluster shipped two
 * divergent copies of the same rule, so the lesson is encoded here rather than re-learned.
 */
export const PATH_LITERAL_SOURCE_ROOT = "packages/client/src";
export const PATH_LITERAL_SNAPSHOT = "packages/client/tools/path-literals.snapshot.json";

const LITERAL = /["'`](\/api\/[^"'`\s]+)["'`]/g;

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (/\.tsx?$/.test(entry.name) && !/\.test\./.test(entry.name)) out.push(full);
  }
  return out;
}

export function countPathLiterals(root = PATH_LITERAL_SOURCE_ROOT): Record<string, number> {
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

export function totalLiterals(counts: Record<string, number>): number {
  return Object.values(counts).reduce((sum, value) => sum + value, 0);
}

/** Files whose literal count grew, or that appeared with literals at all. Empty means no regression. */
export function regressions(
  current: Record<string, number>,
  snapshot: Record<string, number>,
): { file: string; from: number; to: number }[] {
  return Object.keys(current)
    .filter((file) => current[file] > (snapshot[file] ?? 0))
    .map((file) => ({ file, from: snapshot[file] ?? 0, to: current[file] }));
}

/** Snapshot entries with no literals left, or files with literals that the snapshot does not record. */
export function staleness(
  current: Record<string, number>,
  snapshot: Record<string, number>,
): string[] {
  const migrated = Object.keys(snapshot).filter((file) => (current[file] ?? 0) === 0);
  const unrecorded = Object.keys(current).filter((file) => !(file in snapshot));
  return [
    ...migrated.map((file) => `${file}: migrated, drop it from the snapshot`),
    ...unrecorded.map((file) => `${file}: not in the snapshot`),
  ];
}

export function readSnapshot(file = PATH_LITERAL_SNAPSHOT): Record<string, number> {
  return JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, number>;
}

export function writeSnapshot(counts: Record<string, number>, file = PATH_LITERAL_SNAPSHOT): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(counts, null, 2)}\n`);
}
