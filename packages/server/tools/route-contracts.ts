import fs from "node:fs";
import path from "node:path";

/**
 * The server-side route/contract census (CON-01, CON-03) — **lexical, not AST**.
 *
 * A true AST census needs a parser, and none is available to this run: TypeScript 7's package exposes only a version string
 * (no `createSourceFile`), and acorn / meriyah / @babel/parser / @swc/core / esbuild are absent — install-blocked (§36). So
 * this counts textually and is deliberately **conservative**: a payload built into a variable and then passed counts as
 * unparsed, so the deficit is overstated rather than flattered.
 *
 *   - `routes`: `routes.<verb>(` registrations — exact.
 *   - `responders`: `ok(c, …)` / `created(c, …)` calls — exact.
 *   - `parsed`: responders whose second argument starts with a `.parse(…)` call **or** a `parse*(…)` helper. This means "the route validates its own
 *     payload inline", **not** "no schema ran": every response is parsed by `platform/respond.ts` against
 *     `apiSuccessSchema`, whose `data` is `z.unknown()` — the envelope is validated, the payload is not.
 *
 * Only `packages/server/src` is scanned. The worker's `routes.get("*")` / `/_assets/*` / proxy passthroughs are not JSON
 * routes: they have no responder, and counting them adds a permanent floor to a deficit nobody can pay down.
 */
const ROUTE_CONTRACT_ROOTS = ["packages/server/src"];
const ROUTE_CONTRACT_SNAPSHOT = "packages/server/tools/route-contracts.snapshot.json";

const REGISTRATION = /\broutes\.(get|post|put|patch|delete|all)\s*\(/g;
const RESPONDER = /\b(ok|created)\s*\(/g;

export type FileCensus = { routes: number; responders: number; parsed: number };
export type Census = Record<string, FileCensus>;

function walk(dir: string): string[] {
  const out: string[] = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) out.push(full);
  }
  return out;
}

/** The text of a call's argument list, from the opening paren to its matching close. */
function argumentsText(source: string, openIndex: number): string {
  let depth = 0;
  for (let index = openIndex; index < source.length; index += 1) {
    const char = source[index];
    if (char === "(") depth += 1;
    else if (char === ")") {
      depth -= 1;
      if (depth === 0) return source.slice(openIndex + 1, index);
    }
  }
  return source.slice(openIndex + 1);
}

/** Split on top-level commas, so a nested call does not look like an argument separator. */
function splitArguments(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const char of text) {
    if (char === "(" || char === "[" || char === "{") depth += 1;
    if (char === ")" || char === "]" || char === "}") depth -= 1;
    if (char === "," && depth === 0) {
      parts.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

export function censusFile(file: string): FileCensus | null {
  const source = fs
    .readFileSync(file, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");

  const routes = [...source.matchAll(REGISTRATION)].length;
  if (routes === 0) return null;

  let responders = 0;
  let parsed = 0;
  for (const match of source.matchAll(RESPONDER)) {
    responders += 1;
    const openIndex = (match.index ?? 0) + match[0].length - 1;
    const args = splitArguments(argumentsText(source, openIndex));
    // A payload counts as validated when it is an inline `.parse(...)` **or** a call to a parse-prefixed helper (e.g.
    // `parseFlagListResponse(flags)`), which is the shape a route takes once the error mapping is worth sharing.
    const payload = args[1]?.replace(/\s+/g, " ") ?? "";
    if (/^[\w$.]+\s*\.parse\s*\(/.test(payload) || /^parse[A-Z][\w$]*\s*\(/.test(payload))
      parsed += 1;
  }

  return { routes, responders, parsed };
}

export function census(roots: readonly string[] = ROUTE_CONTRACT_ROOTS): Census {
  const out: Census = {};
  for (const root of roots) {
    for (const file of walk(root)) {
      const result = censusFile(file);
      if (result) out[file.replace(/\\/g, "/")] = result;
    }
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

export function totals(entry: Census): FileCensus {
  return Object.values(entry).reduce<FileCensus>(
    (sum, file) => ({
      routes: sum.routes + file.routes,
      responders: sum.responders + file.responders,
      parsed: sum.parsed + file.parsed,
    }),
    { routes: 0, responders: 0, parsed: 0 },
  );
}

/**
 * The one comparison both the guard and the CLI use.
 *
 * `worsened` is the only thing that should fail a gate: a grown deficit, or a lost parsed payload. A **new file** counts
 * against its own zero baseline, so adding routes elsewhere cannot mask it — the previous version exempted new files, which
 * meant two unparsed routes could be added in one file while two were removed in another and the guard stayed green.
 */
export function drift(
  current: Census,
  snapshot: Census,
): { file: string; from: FileCensus; to: FileCensus }[] {
  const files = new Set([...Object.keys(current), ...Object.keys(snapshot)]);
  const empty: FileCensus = { routes: 0, responders: 0, parsed: 0 };
  return [...files]
    .map((file) => ({
      file,
      from: snapshot[file] ?? empty,
      to: current[file] ?? empty,
    }))
    .filter(
      (entry) => entry.from.routes !== entry.to.routes || entry.from.parsed !== entry.to.parsed,
    )
    .sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
}

export function deficitOf(entry: FileCensus): number {
  return entry.routes - entry.parsed;
}

export function readSnapshot(file = ROUTE_CONTRACT_SNAPSHOT): Census {
  return JSON.parse(fs.readFileSync(file, "utf8")) as Census;
}

export function writeSnapshot(entry: Census, file = ROUTE_CONTRACT_SNAPSHOT): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(entry, null, 2)}\n`);
}
