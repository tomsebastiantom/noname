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
 *     payload inline", **not** "no schema ran": every response is parsed by `kernel/http/respond.ts` against
 *     `apiSuccessSchema`, whose `data` is `z.unknown()` — the envelope is validated, the payload is not.
 *
 * Only `packages/server/src` is scanned. The worker's `routes.get("*")` / `/_assets/*` / proxy passthroughs are not JSON
 * routes: they have no responder, and counting them adds a permanent floor to a deficit nobody can pay down.
 */
const ROUTE_CONTRACT_ROOTS = ["packages/server/src"];
const ROUTE_CONTRACT_SNAPSHOT = "packages/server/src/route-contracts.snapshot.json";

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
    else if (
      /\.tsx?$/.test(entry.name) &&
      !/\.test\.tsx?$/.test(entry.name) &&
      !/\.test-helper\.tsx?$/.test(entry.name)
    )
      out.push(full);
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
  const source = stripComments(fs.readFileSync(file, "utf8"));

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

/**
 * Remove comments, **line comments first**.
 *
 * The order is load-bearing, not cosmetic: stripping block comments over the raw source lets a block-comment opener
 * that appears *inside* a line comment (a doc sentence quoting a public path ending in an asterisk, say) start a block
 * that runs to the next block-comment closer — silently swallowing every route and responder in between. That is
 * exactly what happened to `domains/forms/http/routes.ts`, whose census read 11/9/9 instead of 18/17/17 and left 8
 * responders uncounted, so a "fully contracted" ratchet was protecting half the file. A line comment cannot hide a
 * closer, so removing line comments first makes the block pass exact.
 *
 * The lesson is recorded here rather than in a commit message because the next asterisk-slash in a comment is one
 * paste away — this very paragraph had to be rewritten to avoid one.
 */
export function stripComments(source: string): string {
  return source.replace(/^\s*\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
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

/**
 * Unvalidated responders.
 *
 * Not `routes - parsed`: a route with no JSON body — SSE, a CSV download, a proxy passthrough — has no responder at all, and
 * counting it as outstanding made the deficit unpayable. `routes` stays in the snapshot for context, not for the target.
 */
export function deficitOf(entry: FileCensus): number {
  return entry.responders - entry.parsed;
}

export function readSnapshot(file = ROUTE_CONTRACT_SNAPSHOT): Census {
  return JSON.parse(fs.readFileSync(file, "utf8")) as Census;
}

export function writeSnapshot(entry: Census, file = ROUTE_CONTRACT_SNAPSHOT): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(entry, null, 2)}\n`);
}

/**
 * Domains whose routes are all contracted (CON-03 §5.2).
 *
 * A family that is "finished" but can silently regress is not finished: this list is evaluated against the **working tree**, so
 * a route added to one of these domains without a descriptor fails the guard before the snapshot is ever regenerated.
 */
/**
 * Domains whose routes are all contracted (CON-03 §5.2), with the date the list was last completed.
 *
 * `node scripts/check-contracts.mts` (and `pnpm check:contracts`, wired into `verify`) enforces it in CI.
 */
export const CONTRACTED_DOMAINS = [
  // Every JSON responder validates its payload against a descriptor.
  "packages/server/src/domains/flags/http",
  "packages/server/src/domains/audiences/http",
  "packages/server/src/domains/reports/http",
  // Every JSON responder in the domain validates: traces, trace detail, the audience-performance aggregate, replay sessions, the
  // four query routes and the four ingest acknowledgements.
  "packages/server/src/domains/analytics/http",
  // L163 observability errors: list, detail and status PATCH all parse through
  // `observabilityErrorsRouteTable`; the browser ingest ack parses through the analytics ingest table.
  "packages/server/src/domains/observability/http",
  "packages/server/src/domains/schedules/http",
  "packages/server/src/domains/release/http",
  "packages/server/src/domains/runtime/http",
  "packages/server/src/domains/agent/http",
  "packages/server/src/domains/documents/http",
  "packages/server/src/domains/notifications/http",
  // Evidence audit and links: the shared cursor-page conversions added descriptors for every JSON responder.
  "packages/server/src/domains/evidence/http",
  // Preview (L6, 2026-12-05): the session, review-share and approval JSON responders all validate against
  // the edge contract. The reviewer's HTML pages are not JSON responders (`c.html`), so they are outside
  // this census by construction.
  "packages/server/src/domains/preview/http",
  // AI generation (L14, 2026-12-05): the one `generate-form` responder validates its payload against
  // `aiGenerationRouteTable.generateForm.response`. The route exists in the domain and is mounted by
  // the composition root at integration; listing it now means a later route in this directory cannot
  // regress unnoticed, whether or not the mount has landed.
  "packages/server/src/domains/ai-generation/http",
  // Forms (L19, 2026-12-06): every JSON responder validates — the form list/row/list rows/write/archive/publish
  // (formAdminRow(s)Schema), the submissions page, row, bulk outcome, CSV presets, distribution, the settings PATCH
  // and the public password unlock. The two non-JSON answers (the CSV download and the QR SVG) have no `ok`/`created`
  // responder, so they are outside this census by construction; the payment-settlement subscriber is registered in
  // the domain, not as an HTTP route.
  "packages/server/src/domains/forms/http",
  // Workflows (L24/A3, 2026-12-08): every JSON responder validates against its `workflowRouteTable` descriptor —
  // the same table the typed SDK is generated from — and every route is a projection of the row rather than the row
  // itself. A route added here without a descriptor now fails this list before it fails a client.
  "packages/server/src/domains/workflows/http",
  // Signup (G3/L32, 2026-12-08): five public responders, each parsed against its contract — the constant 202 body
  // included, because "the response does not reveal whether an email exists" is a shape guarantee. Refusals are
  // `{ error, code }` through the error also here, so they are outside the envelope census by construction.
  "packages/server/src/domains/tenant-registry/signup/http",
  // Platform admin registry (L31, 2026-12-17): every JSON responder — the platform-only management
  // routes and the signed-in manifest — validates through platformAdminRouteTable descriptors.
  "packages/server/src/domains/platform-admin",
  // External connections (AR-B3, 2026-12-20): the four own-connection responders (create, list,
  // revoke, grant replace) parse their payloads through the externalConnection* response descriptors.
  "packages/server/src/domains/external-connections",
  // LLM HTTP (L2, 2026-12-23): every org and platform JSON responder parses through its
  // `llmOrgRouteTable`/`llmPlatformRouteTable` descriptor; a route added without a descriptor
  // now fails this list before it reaches a client.
  "packages/server/src/domains/llm/http",
] as const;

/** A JSON responder that bypasses the envelope helpers: `c.json({...})` where the argument is not an error body. */
const RAW_JSON_RESPONDER = /c\.json\s*\(\s*\{(?!\s*(?:error|error:|code)\b)/g;

export function rawJsonResponders(source: string): number {
  // Error bodies are the one legitimate direct answer: they are shaped by `error()`/`notFound()` or carry `{ error }`, and the
  // error envelope is its own contract. Everything else should have gone through `ok`/`created` with a descriptor.
  return [...source.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(RAW_JSON_RESPONDER)].length;
}

export function contractedDomainViolations(entry: Census = census()): string[] {
  return Object.entries(entry)
    .filter(([file]) => CONTRACTED_DOMAINS.some((root) => file.startsWith(root)))
    .flatMap(([file, fileCensus]) => {
      const violations: string[] = [];
      if (deficitOf(fileCensus) > 0) {
        violations.push(`${file}: ${deficitOf(fileCensus)} unvalidated responder(s)`);
      }
      // The deficit only counts `ok`/`created`; a raw `c.json(...)` payload would slip past it, so it is checked directly.
      const raw = rawJsonResponders(fs.readFileSync(file, "utf8"));
      if (raw > 0)
        violations.push(`${file}: ${raw} raw c.json payload(s) outside the envelope helpers`);
      return violations;
    });
}

/** Every domain directory with at least one JSON responder. */
export function domainDirectories(entry: Census = census()): Map<string, FileCensus> {
  const domains = new Map<string, FileCensus>();
  for (const [file, fileCensus] of Object.entries(entry)) {
    if (fileCensus.responders === 0) continue;
    const marker = file.indexOf("/http");
    if (marker < 0) continue;
    const domain = file.slice(0, marker);
    const running = domains.get(domain) ?? { routes: 0, responders: 0, parsed: 0 };
    domains.set(domain, {
      routes: running.routes + fileCensus.routes,
      responders: running.responders + fileCensus.responders,
      parsed: running.parsed + fileCensus.parsed,
    });
  }
  return domains;
}

/**
 * Fully contracted domains missing from {@link CONTRACTED_DOMAINS}.
 *
 * A domain with responders and no unvalidated responder is, by definition, contracted — so if it is not listed, the list is
 * behind the code and the ratchet is protecting less than it claims.
 */
export function unlistedContractedDomains(entry: Census = census()): string[] {
  const listed = new Set<string>(CONTRACTED_DOMAINS.map((root) => root.replace(/\/http$/, "")));
  return [...domainDirectories(entry)]
    .filter(([domain, fileCensus]) => deficitOf(fileCensus) === 0 && !listed.has(domain))
    .map(([domain]) => domain);
}

/**
 * Domains that are **not** yet contracted, with what remains (CON-03 §5.5: visible, not blocking).
 *
 * Kept next to the ratchet so the gap is a number a reader can see, rather than a sentence in a comment that goes stale — the
 * first draft of the analytics note said "3 besides the aggregate" when `query.ts` has four raw responders.
 */
/**
 * Things still outside the contract that are **not** unvalidated responders, so they do not belong in a count.
 *
 * Kept visible because "contract the response" and "contract the request" are different jobs, and only the first is ratcheted.
 */
export const UNCONTRACTED_REQUESTS = [
  "domains/notifications/preferences.ts: notificationPreferencesUpdateSchema (the PUT body)",
  "domains/notifications/http/api.ts: body schemas for device, timezone, broadcast and scheduled-cancel",
  // Replay (L21): the read filters and the retention write body are bounded by `replay-retention.ts` (derived from the
  // contract's own field schemas) but are not declared as route descriptors, because a query string has no descriptor slot in
  // this census. Listed so the gap is visible rather than implied.
  "domains/analytics/http/routes/replay.ts: sessions query params (q, userId, userEmail, from, to)",
  "domains/analytics/http/routes/replay.ts: replayRetentionUpdateSchema (the PUT body)",
] as const;

export const TODO_UNCONTRACTED: ReadonlyArray<{ domain: string; remaining: string[] }> = [
  // A domain being migrated piecemeal appears here with what is left, so the gap is a number the gate prints (§5.5: visible, not
  // blocking) rather than a sentence someone has to remember.
];

/** Total unvalidated responders in domains that are not on the contracted list. */
export function todoUncontractedCount(entry: Census = census()): number {
  const roots = TODO_UNCONTRACTED.map((entry_) => entry_.domain);
  return Object.entries(entry)
    .filter(([file]) => roots.some((root) => file.startsWith(root)))
    .reduce((sum, [, fileCensus]) => sum + deficitOf(fileCensus), 0);
}

/**
 * A wire-named declaration outside `packages/contracts` (CON-03 §5.2's second ratchet).
 *
 * The gate counts both `interface FooResponse` and `type FooResponse =`, because a wire DTO moved
 * from an interface to a type alias is still a wire DTO outside the contract package. Internal
 * shapes are expected to be named Input/Output/Result/Event/Query/Claims (or anything that does not
 * claim to be a wire Request/Response/Payload).
 */
export type WireNamedDeclaration = {
  file: string;
  line: number;
  name: string;
  kind: "interface" | "type";
};

const WIRE_NAMED_SUFFIX = /(?:Response|Request|Payload)$/;
// `type` imports (`import { type FooRequest }`) have no `=` and must not count. Full-line comments
// are stripped before scanning; inline comments/strings are a known false-positive risk, not a false negative.
const WIRE_NAMED_DECLARATION = /\b(interface|type)\s+([A-Za-z_$][\w$]*)\b/g;

function skipWhitespace(source: string, index: number): number {
  let cursor = index;
  while (cursor < source.length && /\s/.test(source.charAt(cursor))) cursor += 1;
  return cursor;
}

/**
 * A type alias is `type Name<...> = ...`, where the generic list can itself contain nested angle
 * brackets (`Record<string, string>`). A hand-rolled balanced scan is used because a regex cannot
 * match the nested `>`, and an import's `type Name` has no `=` at all.
 */
function isTypeAliasDeclaration(source: string, afterName: number): boolean {
  let cursor = skipWhitespace(source, afterName);
  if (source.charAt(cursor) === "<") {
    let depth = 0;
    for (; cursor < source.length; cursor += 1) {
      const char = source.charAt(cursor);
      if (char === "<") {
        depth += 1;
      } else if (char === ">" && source.charAt(cursor - 1) !== "=") {
        depth -= 1;
        if (depth === 0) {
          cursor += 1;
          break;
        }
      }
    }
    if (depth !== 0) return false;
    cursor = skipWhitespace(source, cursor);
  }
  return source.charAt(cursor) === "=";
}

/** Declarations in one source text; exported so the ratchet's own test can pin the syntax it accepts. */
export function wireNamedDeclarationsInSource(
  source: string,
  file = "<source>",
): WireNamedDeclaration[] {
  const stripped = stripComments(source);
  const declarations: WireNamedDeclaration[] = [];
  for (const match of stripped.matchAll(WIRE_NAMED_DECLARATION)) {
    const kind = match[1];
    const name = match[2];
    if ((kind !== "interface" && kind !== "type") || !name || !WIRE_NAMED_SUFFIX.test(name)) {
      continue;
    }
    const afterName = (match.index ?? 0) + match[0].length;
    if (kind === "type" && !isTypeAliasDeclaration(stripped, afterName)) continue;
    declarations.push({
      file,
      line: stripped.slice(0, match.index ?? 0).split("\n").length,
      name,
      kind,
    });
  }
  return declarations;
}

/**
 * Every wire-named declaration under `roots`, excluding `packages/contracts` — the one package
 * where wire shapes are supposed to live. Used by `scripts/check-contracts.mts` and its test.
 */
export function wireNamedDeclarations(
  roots: readonly string[] = ["packages"],
  excludedRoots: readonly string[] = ["packages/contracts"],
): WireNamedDeclaration[] {
  const out: WireNamedDeclaration[] = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === "dist") continue;
      const full = `${dir}/${entry.name}`;
      if (entry.isDirectory()) {
        if (
          excludedRoots.some(
            (root) =>
              full === root.replace(/\/$/, "") || full.startsWith(`${root.replace(/\/$/, "")}/`),
          )
        ) {
          continue;
        }
        walk(full);
      } else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
        out.push(...wireNamedDeclarationsInSource(fs.readFileSync(full, "utf8"), full));
      }
    }
  };
  for (const root of roots) walk(root);
  return out;
}
