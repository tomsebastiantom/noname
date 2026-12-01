import fs from "node:fs";
import path from "node:path";

/**
 * Client boundary reads that declare their payload by cast (CON-01).
 *
 * Lives in `packages/client/tools/` — outside `src/`, because it reads the filesystem and must not ship in the browser bundle.
 *
 * The snapshot is the only record of the current count. The first version saw 94 and missed fourteen calls that pass no
 * generic at all — `apiFetchData(\`/api/x\`)` — which are the same defect as `apiFetch<Thing>(...)` with less typing; widening the
 * pattern was a **re-baseline**, not progress, and the two must not be read as one movement.
 *
 * This is a **proxy metric**, and it says so: the finding counts *server route registrations* (297) and nothing enumerates
 * those. What is countable is the client side — a read whose payload type is declared by cast, because a cast is precisely
 * "the type claims the shape and nothing checks it".
 *
 * Patterns, and what each is for:
 *   - `apiFetch<T>` / `apiFetchOptional<T>` / `apiFetchData<T>` / `apiFetchDataOptional<T>` — transports and their wrappers
 *   - `unwrapData<T>` — the envelope helper, generic over the payload
 *   - `(await res.json()) as X` — a hand-rolled read past all of them
 *
 * Declarations are excluded: `export async function apiFetch<T>` is the cure, not a cast (the first version counted it).
 */
const ROOT = "packages/client/src";
const ALLOWLIST = "packages/client/src/lib/boundary-casts.allow.json";

const CALL_PATTERNS = [
  // A call, not a declaration: the generic follows the name at a use site.
  // A call, not a declaration. Both spellings count: `apiFetch<T>(…)` declares the payload by generic, and `apiFetchData(…)`
  // without a generic declares nothing at all — the same defect with less typing. `apiFetchDataParsed` is excluded because its
  // name continues past the helper, so the trailing `[<(]` does not follow it.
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
    else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) out.push(full);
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

export function readAllowlist(file = ALLOWLIST): Record<string, number> {
  return JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, number>;
}

export function writeAllowlist(counts: Record<string, number>, file = ALLOWLIST): void {
  fs.writeFileSync(file, `${JSON.stringify(counts, null, 2)}\n`);
}

export function totalCasts(counts: Record<string, number>): number {
  return Object.values(counts).reduce((sum, value) => sum + value, 0);
}
