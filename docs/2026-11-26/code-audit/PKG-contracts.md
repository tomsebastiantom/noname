> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# `@noname/contracts` — audit

> **Scope:** 3 files, 127 non-blank lines (2 source / 85; 1 test / 42) under `packages/contracts/src`, plus the
> client and server code that consumes — or should consume — them. **Date:** 2026-11-26.
> **Status:** analysis only; no code changed.
> Read with: [rubric](01-SEVERITY-RUBRIC-AND-TAXONOMY.md) · [root causes](02-SYSTEMIC-ROOT-CAUSES.md)

## 1. Contract — what this package is for

`@noname/contracts` is the **single home for types that cross HTTP**, written as zod so the type can be derived
(`z.infer`) and the payload can be checked at runtime. It exists because the client may not import the server
([`edge.ts:6-15`](../../../packages/contracts/src/edge.ts:6)) and because `@noname/shared` forbids DTOs. The rule
the package was created under: *"a type that crosses HTTP has exactly one home in `@noname/contracts`, and it is
written as a schema so it can be checked at runtime as well as compile time"* — RFC-CLEANUP-001 §9.

- **Public surface:** **one** contract family. `edgeSchemaResponseSchema` and four nested schemas, with
  `EdgeSchemaResponse`, `ExperienceAttribution`, `ExperiencePreview`, `LayoutRenderAs` inferred from them
  ([`index.ts:7-17`](../../../packages/contracts/src/index.ts:7),
  [`edge.ts:22-75`](../../../packages/contracts/src/edge.ts:22)).
- **Consumers:** 2 production files and 1 test —
  [`use-app-page-loader.ts:39`](../../../packages/client/src/platform/use-app-page-loader.ts:39),
  [`edge/ports.ts:6`](../../../packages/server/src/domains/edge/ports.ts:6),
  [`edge/service.test.ts:1`](../../../packages/server/src/domains/edge/service.test.ts:1). Declared as a
  dependency by `@noname/client` and `@noname/server` only.
- **Must never do:** hold domain logic, import the server, or become a second `shared` package. It also must not
  become a *type-only* package: the schema exists so it can be **run**.

**The measured gap.** The package covers one route family. Against it:

| Measurement | Value | Command (all on the tracked tree) |
|---|---|---|
| Production importers of `@noname/contracts` | **2** | `git grep -l @noname/contracts -- packages` (excl. `package.json`, `index.ts`, tests) |
| Route registrations in `packages/server/src/domains` (non-test) | **297** in 65 files | node scan for `/\.(get\|post\|put\|patch\|delete)\(\s*["'` + backtick + `]/` |
| Hand-written `interface …(Response\|Request\|Payload)` in server domains | **17** | `git grep -h 'interface .*\(Response\|Request\|Payload\)' -- packages/server/src/domains` |
| `z.object(` occurrences, server domains | **76** in 30 files | `git grep -o 'z\.object(' -- packages/server/src/domains` |
| `z.object(` occurrences, catalog | 189 in 8 files (component prop schemas, a different contract layer) | `git grep -o 'z\.object(' -- packages/catalog/src` |
| `z.object(` occurrences, client | 9 in 2 files | `git grep -o 'z\.object(' -- packages/client/src` |
| `/api/…` path literals in client | **158** in 33 files | node scan for `/["'` + backtick + `]\/api\//` |

So: **one contract module for 1 of 297 route registrations**, and the one thing every route shares — its path and
its `{ data }` envelope — is not in the module at all.

## 2. Findings

Local root causes (`LRC-C1…C6`); each is a candidate for `02-SYSTEMIC-ROOT-CAUSES.md`.

| ID | Sev | Class | Smell | Evidence | Root cause |
|---|---|---|---|---|---|
| `CON-01` | S1 | AX | Leaky abstraction: the schema never runs at the boundary | [`api.ts:96-102`](../../../packages/client/src/lib/api.ts:96) | LRC-C1 |
| `CON-02` | S2 | AX | Duplicated source of truth survives the fix that claimed it | [`admin-panel-prefetch.ts:9-12`](../../../packages/client/src/platform/admin-panel-prefetch.ts:9) | LRC-C2 |
| `CON-03` | S2 | AX | Ambiguous ownership: routes and paths have no contract home | 2 importers vs 297 routes | LRC-C3 |
| `CON-04` | S3 | AX | The shared envelope is a convention, not a contract | [`respond.ts:4-18`](../../../packages/server/src/platform/respond.ts:4) | LRC-C4 |
| `CON-05` | S3 | AX | `LayoutRenderAs` declared four times | [`edge.ts:22`](../../../packages/contracts/src/edge.ts:22) vs 3 hand copies | LRC-C5 |
| `CON-06` | S3 | DX | Drift test asserts the schema, never the producer | [`service.test.ts:310`](../../../packages/server/src/domains/edge/service.test.ts:310) | LRC-C6 |

## 3. Findings in detail

### `CON-01` — The schema is never executed on the client; every response is asserted with `as`
- **Symptom:** the failure RFC §9 was written for — a renamed or removed server field becoming `undefined` at
  runtime — is still possible for every route. The client types the response and casts it.
- **Evidence:** the client transport casts: `return (await res.json()) as T;`
  ([`api.ts:96-102`](../../../packages/client/src/lib/api.ts:96)); the envelope unwrapper only checks presence
  ([`api.ts:126-137`](../../../packages/client/src/lib/api.ts:126)); the edge loader casts too
  ([`use-app-page-loader.ts:253`](../../../packages/client/src/platform/use-app-page-loader.ts:253)). The schema's
  only production consumer is a **test**
  ([`edge/service.test.ts:310`](../../../packages/server/src/domains/edge/service.test.ts:310)); `safeParse`/`parse`
  appear in 2 test files and 0 client files
  (`git grep -n 'edgeSchemaResponseSchema' -- packages apps` → 13 hits, all in `edge.test.ts`, `service.test.ts`,
  `edge.ts`, `index.ts`).
- **Root cause:** **LRC-C1** — the package ships a type *and* a schema, but the client's single fetch path has no
  parse step, so the schema has no caller; a type cannot fail at runtime.
- **Impact now:** the guarantee in RFC §9 ("a server change fails a test, not a page") holds only when a client
  file happens to reference the changed field. Add/rename on the server and the client compiles.
- **Impact at 10×:** every new consumer surface (embed, extension, mobile) inherits the cast, and the contract
  package's value stays at compile time.
- **Fix:** make parsing the default at the boundary — `apiFetchData(url, schema)` returning
  `schema.parse(unwrapData(body))` — and migrate the two edge call sites first. Routes without a schema keep the
  cast and are counted (see `CON-03`). Invariant: *a response the client consumes is either parsed or on an
  explicit, shrinking allowlist.*
- **OSS precedent:** Fastify compiles a per-route response schema and validates/serializes at the boundary, so a
  shape mismatch surfaces as a server error rather than an `undefined` in a template. That is the property the
  package was created for.
- **Effort / risk:** S / med (2 call sites to start); **Depends on:** `CON-04`.
- **Do not:** add `safeParse` calls ad hoc in components — that is 158 more places to forget.

### `CON-02` — The duplicate the RFC says was deleted still exists, in a second client file
- **Symptom:** there are three descriptions of the edge response: the contract, one client file that imports it,
  and one client file that re-declares it locally with different fields.
- **Evidence:** [`admin-panel-prefetch.ts:9-12`](../../../packages/client/src/platform/admin-panel-prefetch.ts:9)
  declares `type EdgeSchemaResponse = { layout?: Spec; renderAs?: string }` and casts at
  [`admin-panel-prefetch.ts:47`](../../../packages/client/src/platform/admin-panel-prefetch.ts:47) —
  `(await res.json()) as { data?: EdgeSchemaResponse }`. The copy types `renderAs` as `string`, so the guard
  `body?.data?.renderAs !== "panel"`
  ([`admin-panel-prefetch.ts:49`](../../../packages/client/src/platform/admin-panel-prefetch.ts:49)) loses the
  enum the contract defines. The same file's sibling re-declares `LayoutRenderAs`
  ([`use-app-page-loader.ts:31`](../../../packages/client/src/platform/use-app-page-loader.ts:31)) even while it
  imports `EdgeSchemaResponse` from the contract (`:39`).
  RFC §9's "Evidence of done" states "the client's copy is deleted (it imports and re-exports the contract)" —
  true for `use-app-page-loader.ts`, false for `admin-panel-prefetch.ts`.
- **Root cause:** **LRC-C2** — the one-home rule has no gate; a local copy is structurally compatible with `tsc`
  and invisible to review, so "deleted" was verified by reading one file.
- **Impact now:** the admin prefetch path accepts any `renderAs` string and silently drops every other field; a
  server change that the contract would catch has no effect here.
- **Impact at 10×:** each new consumer surface re-declares; the contract's authority erodes without a single
  failing build.
- **Fix:** delete the local type, import `EdgeSchemaResponse` and read `renderAs` as `LayoutRenderAs`; add the CI
  gate in §5 that fails on any `type|interface EdgeSchemaResponse` outside `packages/contracts`.
- **OSS precedent:** Kubernetes keeps API types in `k8s.io/api` and every component imports them; a component
  declaring its own copy would not build against the scheme, so duplication is structurally impossible.
- **Effort / risk:** S / low; **Depends on:** nothing.
- **Do not:** rely on a comment ("the wire contract is `@noname/contracts`'") as the enforcement.

### `CON-03` — One contract module for 1 of 297 routes, and even the path is a literal in two places
- **Symptom:** the module that exists to make HTTP shapes unambiguous covers one family; the other ~296 routes
  declare their request/response inline, and the client re-types the path string.
- **Evidence:** the table in §1. Concretely: flags has no shared contract — the server returns `FlagDTO[]`
  ([`ports.ts:40-53`](../../../packages/server/src/domains/flags/ports.ts:40),
  [`crud.ts:42-55`](../../../packages/server/src/domains/flags/routes/crud.ts:42)) while the client declares its own
  `FlagRow` with `type: string; status: string`
  ([`flags.ts:3-11`](../../../packages/client/src/admin/flags.ts:3)) against server enums
  ([`ports.ts:1-2`](../../../packages/server/src/domains/flags/ports.ts:1)); the public-flag response is typed
  inline at the call site
  ([`browser-observability.ts:65-73`](../../../packages/client/src/platform/browser-observability.ts:65)). The
  audiences write route casts the body (`body.activityType as string`, `as never`) instead of a schema
  ([`definitions.ts:51-59`](../../../packages/server/src/domains/audiences/routes/definitions.ts:51)).
- **Root cause:** **LRC-C3** — nothing requires a new HTTP type or path to land in one package; the §9 rule is
  prose, and a path string has no type at all, so client and server spell it independently (158 client literals).
- **Impact now:** a flag status/type renamed on the server keeps compiling in the client and renders an
  unstyled/empty row; a path change is a runtime 404 found by clicking.
- **Impact at 10×:** 297 routes × 2 sides of hand-maintained shape is the drift engine; the contract package's
  coverage ratio (~0.3%) is invisible because no number is tracked.
- **Fix (incremental, not a rewrite):** pick the **flags** domain first (smallest clean shape, already has a
  client call): add `flagTypeSchema`, `flagStatusSchema`, `flagDtoSchema`, `flagRowSchema = flagDtoSchema.omit(...)`,
  `publicFlagsSchema`, and a route descriptor `{ method: "GET", path: "/api/flags", response: z.array(flagDtoSchema) }`
  to `packages/contracts/src/flags.ts`; the server route imports the schema for its return type, the client's
  `listFlags()` parses it. Test that fails on drift: a server route test that `JSON.parse(JSON.stringify(result))`
  and `safeParse`s it (the pattern already used at `service.test.ts:310`), plus a client test that a response
  missing `status` rejects. Then repeat for audiences and reports; add the path constants
  (`flagsRoutes.list`) so the 158 literals can shrink monotonically.
- **OSS precedent:** Medusa v2 keeps all admin/store HTTP types in `@medusajs/types` and the JS SDK builds URLs
  from the same route definitions, so server and client cannot disagree about either half. The transferable part
  is *one package per boundary*, adopted per domain.
- **Effort / risk:** M / med; **Depends on:** `CON-04`.
- **Do not:** try to move 297 routes at once — the ratchet in §5 is what makes progress durable.

### `CON-04` — The `{ data }` / `{ error }` envelope every route uses is not a contract
- **Symptom:** the only true cross-route contract is a convention implemented twice: `ok()`/`error()` on the
  server and `unwrapData`/`ApiErrorBody` on the client. Neither is in `@noname/contracts`.
- **Evidence:** [`respond.ts:4-18`](../../../packages/server/src/platform/respond.ts:4) wraps every success as
  `{ data }` and every failure as `{ error }`; [`api.ts:3-6`](../../../packages/client/src/lib/api.ts:3) declares
  `ApiErrorBody` locally and [`api.ts:126-137`](../../../packages/client/src/lib/api.ts:126) unwraps
  `{ data?: T }`, throwing a bare `Error("Missing data in API response")` when the convention breaks. All 297
  registrations go through these two helpers (grep `return ok(`, `return created(`, `error(c`).
- **Root cause:** **LRC-C4** — contracts was created for one payload shape, not for the transport envelope, so the
  envelope stayed in a server helper and a client helper that agree only by convention.
- **Impact now:** a route returning a bare array or a differently-named key fails only at the call site, with a
  message that does not name the route or the field; error bodies carry no machine-readable code, so clients
  string-match the human message ([`api.ts:27-35`](../../../packages/client/src/lib/api.ts:27)).
- **Impact at 10×:** every new client surface re-implements unwrapping and error interpretation; the envelope
  cannot evolve (e.g. adding `meta` for pagination) without touching every call site.
- **Fix:** add `apiSuccessSchema = z.object({ data: z.unknown() })`,
  `apiErrorSchema = z.object({ error: z.string(), code: z.string().optional() })` and a generic
  `parseApiData(schema, body)`; make `unwrapData` a thin wrapper over the contract. Invariant: *the envelope has
  one definition, and it is a schema.*
- **OSS precedent:** JSON:API specifies the top-level document (`data` / `errors` / `meta`) once, so every
  endpoint's envelope is known to every client library without per-endpoint documentation.
- **Effort / risk:** S / low; **Depends on:** nothing.
- **Do not:** add a second helper (`okWithMeta`) before the envelope is a schema.

### `CON-05` — `LayoutRenderAs` is declared four times, although the contract package owns its schema
- **Symptom:** the render target enum that crosses HTTP exists as a zod enum plus three hand-written literal
  unions; adding a value requires four edits and only one is validated.
- **Evidence:** the canonical copy is
  [`edge.ts:22`](../../../packages/contracts/src/edge.ts:22) (`z.enum(["standalone","shell","panel","editor"])`)
  with the type inferred at [`edge.ts:72`](../../../packages/contracts/src/edge.ts:72); hand copies live at
  [`use-app-page-loader.ts:31`](../../../packages/client/src/platform/use-app-page-loader.ts:31),
  [`layout-defaults/src/index.ts:45`](../../../packages/layout-defaults/src/index.ts:45) and
  [`documents/ports.ts:204`](../../../packages/server/src/domains/documents/ports.ts:204). All four spell the same
  four strings.
- **Root cause:** **LRC-C5** — the one-home rule was applied to the *response* type but not to the value types
  inside it; in-process consumers consider a local union cheaper than a cross-package import.
- **Impact now:** a fifth value (e.g. `"embed"`) added to the zod enum is rejected by `readRenderAs`
  ([`layout-helpers.ts:25`](../../../packages/server/src/domains/documents/services/layout-helpers.ts:25)) and by
  the editor's switch, with three compiler errors in three packages — or worse, no error where a `string` is used.
- **Impact at 10×:** every shared value type (render targets, flag statuses, preview modes) acquires a copy per
  consumer until `contracts` is descriptive rather than authoritative.
- **Fix:** export `LayoutRenderAs`/`layoutRenderAsSchema` from contracts and re-export in `documents` and
  `layout-defaults` (both may depend on contracts; no cycle, contracts depends only on zod); delete the three
  literal unions. Invariant: *an enum that appears in a wire type has exactly one literal list.*
- **OSS precedent:** Protobuf/OpenAPI generate enums into every language binding from one definition; a
  hand-written enum per consumer is the anti-pattern those formats exist to prevent.
- **Effort / risk:** S / low; **Depends on:** nothing.
- **Do not:** widen `renderAs` to `string` to make the copies agree.

### `CON-06` — The drift test asserts the schema against a fixture, never the producer against the schema
- **Symptom:** the test suite proves the schema rejects a *hand-written* wrong object. It cannot fail when the
  server changes, because the producer is not under test and the schema strips unknown fields.
- **Evidence:** [`edge.test.ts:5-19`](../../../packages/contracts/src/edge.test.ts:5) is a hand-written fixture;
  [`edge.test.ts:33-38`](../../../packages/contracts/src/edge.test.ts:33) covers a removed field and a wrong enum
  only. RFC §9 says "the edge service test parses a **real** response with the schema", but
  [`service.test.ts:310`](../../../packages/server/src/domains/edge/service.test.ts:310) parses the service's
  in-memory return value — no `JSON.stringify`, so Date/undefined/serialization effects are not represented. A
  zod object **strips unknown keys by default**, so a field the server *adds* produces no failure anywhere. And
  `layout`/`shell` are `z.record(z.string(), z.unknown())`
  ([`edge.ts:52-55`](../../../packages/contracts/src/edge.ts:52)), so the output of the permission projection
  ([`filter-spec.ts:86-167`](../../../packages/server/src/domains/edge/filter-spec.ts:86)) has no schema at all —
  the only check is `assertAdminPanelSpec` in the client.
- **Root cause:** **LRC-C6** — the contract test is written against the contract's own fixture, so the direction
  that matters (producer → contract) is untested.
- **Impact now:** the class of bug in RFC §9 (a field added on the server, stale on the client) is invisible to
  the test suite; only removals are caught, and only in the in-memory object.
- **Impact at 10×:** the schema will be trusted more than it is verified as more consumers adopt it.
- **Fix:** in the server test, assert on `JSON.parse(JSON.stringify(result))`; add a `strictEdgeSchemaResponseSchema`
  (`.strict()` or a key-set assertion) used **only in tests** so additions are noticed; keep `z.unknown()` for
  `layout`/`shell` (see §4) but add a shallow `layoutSpecSchema` (`root`: string, `elements`: record) for the
  projection's output and validate it in `filter-spec`'s test.
- **OSS precedent:** schema-first contract testing validates the **running producer** against the spec
  (OpenAPI/JSON-Schema response validation, `additionalProperties: false` for closed objects); validating a
  fixture only proves the validator works.
- **Effort / risk:** S / med; **Depends on:** `CON-01`.
- **Do not:** make the production schema `.strict()` — that would turn a forward-compatible server addition into
  a broken page.

## 4. What is already right (protect it)

- **The RFC §9 decision itself is sound:** one zod source, `z.infer` for the type, no codegen. The package is
  85 lines and has exactly one job — keep it that way when adding contracts.
- **The `z.unknown()` for `layout`/`shell` is the right call.** Those payloads are the json-render spec, whose
  model belongs to `@json-render/core` (the client imports `Spec` from it,
  [`use-app-page-loader.ts:1`](../../../packages/client/src/platform/use-app-page-loader.ts:1)); typing them here
  would copy the renderer model into the transport package and create a third authority. The envelope is
  transport's business; the payload is not.
- **The server re-exports rather than redefines** ([`edge/ports.ts:1-13`](../../../packages/server/src/domains/edge/ports.ts:1)),
  so there is exactly one import path for the domain's public surface.
- **The package is dependency-light and runtime-neutral** (zod only) — it can be imported by the client bundle,
  the server and a worker without Node built-ins.
- **`edge.test.ts` already rejects enum drift and a missing field** — the test needs extending, not replacing.
- **Two branches are covered:** visitor and preview responses, including `previewMode: "preview"`
  ([`edge.test.ts:22-31`](../../../packages/contracts/src/edge.test.ts:22)).

## 5. Enforcement (make it stay fixed)

1. **No local copies, mechanically.** `scripts/check-contracts.mjs` (CI, before typecheck): fail if any file
   outside `packages/contracts/` matches `type|interface\s+EdgeSchemaResponse`, or
   `type\s+LayoutRenderAs\s*=\s*"`. Both rules are 3-line greps and each currently fails (`CON-02`, `CON-05`).
2. **Ratchet, not a big bang.** The same script records `interface .*(Response|Request|Payload)` count (17) and
   client `/api/` literal count (158); a PR may not increase either. This makes `CON-03` converge without a
   migration freeze.
3. **Producer-side contract test.** In `packages/server/src/domains/edge/service.test.ts`, replace
   `safeParse(result)` with `safeParse(JSON.parse(JSON.stringify(result)))` and add an exact key-set assertion;
   add a `.strict()` variant used only there (`CON-06`).
4. **Parse at the boundary.** `packages/client/src/lib/api.test.ts`: `apiFetchData(url, schema)` must reject a
   response missing a required field, and `unwrapData` must throw an error naming the contract (`CON-01`,
   `CON-04`).
5. **New-route checklist in CI.** A test in `packages/contracts/src/index.test.ts` asserting that every domain
   listed in a `CONTRACTED_DOMAINS` constant has a file under `src/`; adding a route to an uncontracted domain is
   allowed but must be added to a `TODO_UNCONTRACTED` list with the count from §1 — visible, not blocking.

## 6. Not verified

- **The brief's "509 route registrations"** is not reproducible with the method in §1: I measure **297** non-test
  registrations under `packages/server/src/domains` (336 including tests; 303 under `packages/server/src`
  non-test). Either the figure counts a different pattern (e.g. every `.get(`/`.post(` call, which yields 627
  including non-route calls) or another tree state. The finding does not depend on the exact number — 297 is
  already two orders of magnitude above the package's coverage.
- **Whether the client ever exercises the preview branch against a live server** — not exercised; the schema's
  preview path is covered only by fixtures. One-step check: hit `/api/edge/schema/<site>?previewAudience=…` with
  the dev stack and parse the response.
- **Catalog's 189 `z.object(`** are component prop schemas, not HTTP bodies; `admin-actions.ts:447` uses
  `z.enum(COMMS_PROVIDERS)` for an action parameter that *does* cross HTTP. Whether the rest reach the wire
  through action calls was not traced end to end.
- **Runtime cost of validating the full edge response** on the client (the schema walks `layout`/`shell` records
  with `z.unknown()` leaves) was not measured; if `CON-01` is adopted, measure p95 parse time for the largest
  spec before enabling it for every load.
