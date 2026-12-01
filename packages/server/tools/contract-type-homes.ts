import fs, { readFileSync } from "node:fs";
import path from "node:path";

/**
 * CON-03 §5.1, mechanically: a type that `@noname/contracts` exports must not be redeclared elsewhere.
 *
 * The rule existed only as a pattern list for two names (`EdgeSchemaResponse`, `LayoutRenderAs`) in a client test, so re-copying
 * `ReplaySessionSummary` — or any other wire shape — passed CI green. This derives the names from the package's own exports and
 * scans every other TypeScript file, so a new wire type is covered the day it is added.
 *
 * Types that legitimately diverge (a domain shape with `Date`s, a producer-side type) are listed in
 * `contract-type-homes.allow.json` with the reason. The list is a ratchet: a new structural copy fails, and an entry whose copy is
 * gone fails too, so it cannot rot.
 */
export const CONTRACT_TYPE_REDECLARATIONS_ALLOWED: Record<string, string> = JSON.parse(
  readFileSync("packages/server/tools/contract-type-homes.allow.json", "utf8"),
) as Record<string, string>;

const CONTRACTS_INDEX = "packages/contracts/src/index.ts";

function exportedTypeNames(): string[] {
  const index = readFileSync(CONTRACTS_INDEX, "utf8");
  const names = new Set<string>();
  for (const match of index.matchAll(/^\s*(?:type\s+|schema\s+)?([A-Z][A-Za-z0-9]+),?$/gm)) {
    names.add(match[1] as string);
  }
  for (const match of index.matchAll(/\bas\s+([A-Z][A-Za-z0-9]+)/g)) {
    names.add(match[1] as string);
  }
  return [...names];
}

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "dist") continue;
      out.push(...walk(full));
    } else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) out.push(full);
  }
  return out;
}

export function contractTypeRedeclarations(options: { allowListed?: boolean } = {}): string[] {
  const names = exportedTypeNames();
  // `interface X` or `type X = {` / `type X = A | B` is a copy; `type X = Imported` and `type X = Omit<…> & {…}` are derivations.
  const declaration = new RegExp(
    `\\b(?:export\\s+)?(?:interface\\s+(${names.join("|")})\\b|type\\s+(${names.join("|")})\\s*=\\s*(?:\\{|\\())`,
    "g",
  );
  const violations: string[] = [];
  for (const raw of walk("packages")) {
    const file = raw.replace(/\\/g, "/");
    if (file.startsWith("packages/contracts/")) continue;
    const source = readFileSync(raw, "utf8");
    for (const match of source.matchAll(declaration)) {
      const key = `${file}#${match[1] ?? match[2]}`;
      if (options.allowListed || !(key in CONTRACT_TYPE_REDECLARATIONS_ALLOWED))
        violations.push(key);
    }
  }
  return [...new Set(violations)].sort();
}
