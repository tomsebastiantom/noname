> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# 05 — SDK and extensibility: is there a second door?

**Verdict: No.** There is no installable, versioned SDK for platform features. All 16 packages are `private: true` at `0.0.1`; nothing is publishable today.

**Date:** 2026-11-25 · **Scope:** `packages/{browser-sdk,extensions,catalog,cli,verticals}`, server extension points, module federation · **Mode:** read-only source review

---

## Verdict, in full

**No.** There is no installable, versioned SDK for platform features. All 16 packages are `private: true` at `0.0.1`; nothing is publishable today.

What exists is two separate, real things: an **observability SDK** (`@noname/browser-sdk`) that is genuinely usable but covers only analytics/flags/replay/errors/trace, and an **in-repo pack architecture** (catalog + extensions + verticals + module federation) that is roughly 60% of what an SDK needs — the missing 40% is the part developers actually touch: a published package, a credential, and a typed contract.

The platform's public "API" is a set of HTTP routes with `unknown`-typed inputs and zero schema publication.

---

## Public surface inventory

| Surface | Installable | Typed | Versioned | Auth model | Exposes |
|---|---|---|---|---|---|
| `@noname/browser-sdk` | ❌ private | ✅ own types | ❌ 0.0.1 | none; `getHeaders()` callback, org via edge Host | analytics, errors, trace, performance, flags, replay |
| `@noname/catalog` | ❌ private | ✅ Zod | ❌ 0.0.1 | n/a | component/action prop schemas, `validateCatalogElement` |
| `@noname/extensions` | ❌ private, exports raw `.ts` | ✅ | ❌ | n/a | `{registry, handlers, componentSchemas, lifecycle.onLogin}` |
| `@noname/verticals` | ❌ private | ⚠️ duplicated | ❌ | n/a | 9 commerce capabilities, provider-event mappings, machine guards |
| `@noname/cli` | ❌ private | n/a | ❌ | service/user token for `eval` | `init`, `dev`, `status`, `eval` |
| `POST /api/capabilities/:name` | HTTP only | ❌ `input: unknown` | ❌ no contract version | user JWT + permission **or** publishable key; `Idempotency-Key` required for commands | 11 capabilities |
| `/api/machines/*` | HTTP only | ❌ | ❌ | JWT; `cart` lane also publishable key | start, transition, read instances |
| `/api/forms/*` + `forms.render/submit` | HTTP only | ❌ (Zod is handler-private) | ❌ | permission; public submit via publishable key | form CRUD, publish, submissions, CSV |
| `/api/tenants/:id/{catalog,components}` | HTTP only | ⚠️ manifest type hand-copied | ⚠️ `version` field only | `tenant:manage` | enable extensions, publish MF pack |
| `/api/analytics/*`, `/api/flags/*` | HTTP only | ❌ | ❌ | public ingest; Host → org | ingest + evaluation |
| `POST /api/integrations/nango/incoming` | HTTP only | ❌ | ❌ | Nango HMAC | provider events |
| Extension backend delivery | outbound HTTP | ⚠️ `{orgId,extension,event,payload}` | ❌ | HMAC `t=`/`v1=` | signed POST to backend |
| `GET /api/eval/context` | HTTP only | ⚠️ descriptor list | ❌ | `machines:read` | capability names, permissions, extension, publicAccess |
| MF remote (`./catalog` → `{registry}`) | URL in manifest | ❌ | ⚠️ hash (unverified) | none | React components + actions in host page |

Sources: `packages/browser-sdk/src/index.ts:198-203`; `packages/catalog/src/index.ts:31-46`; `packages/extensions/src/index.ts:15-27`; `packages/cli/src/index.ts:14-99`; `packages/server/src/domains/capabilities/routes.ts:26-68`; `packages/server/src/domains/machines/routes/instances.ts:157-194`; `packages/server/src/domains/tenant/routes/catalog.ts`; `packages/server/src/domains/eval/api.ts:84-114`; `packages/client/src/catalog-loader.ts:94-107`.

### The one genuinely deep module

`packages/browser-sdk/src/index.ts:23` is a small interface over a large implementation: one `init(options)` returns six namespaced modules sharing a session, a trace context, a batcher and an unload path. It authenticates **not at all** — `getHeaders` (`types.ts:179-180`) is a caller-supplied escape hatch, and the ingest routes are public. That is correct for telemetry and useless for anything privileged.

What it does **not** cover: content, catalog, orders, auth, forms, comms, machines. A developer who wants to read a published layout or list orders gets nothing from it.

Two defects matter for embedding: `destroy()` is a no-op (`index.ts:189-192`) although `BROWSER_SDK.md:653-663` promises it restores monkeypatched globals, and both `console.error` (`modules/errors.ts:149`) and `window.fetch` (`modules/trace.ts:118`) are patched globally and never restored.

---

## What a developer can build today

**1. Instrument a storefront (works, if you can get the code).** `init()` wires analytics, error capture, Web Vitals, flags and sampled replay against public edge routes; the client itself uses it exactly this way (`packages/client/src/platform/browser-observability.ts`). The developer must vendor the package into a monorepo checkout — there is no `npm install @noname/browser-sdk`. Honest verdict: **real, useful, undistributable.**

**2. Ship a private catalog pack.** `POST /api/tenants/:id/components` accepts `{name, source}`, enqueues a BullMQ build, compiles a module-federation remote through Rspack and stores it in R2 (`packages/server/src/domains/tenant/routes/components.ts:11-24`; `adapters/bundler.ts:106-204`). The client loads it after built-ins (`catalog-loader.ts:184-188`). But the source contract is implicit: the generated entry expects **globals** `userCatalog`, `userComponents`, `userActions` (`bundler.ts:63-77`) — not exports, not a typed factory — and no props schema travels with the pack. Honest verdict: **works, undocumented, untyped, and fragile.**

**3. Call commerce primitives server-side.** `POST /api/capabilities/commerce.orders.get` with a user JWT, `commerce:orders_view`, and an `Idempotency-Key` returns a projected order with evidence records. Semantics are good: idempotency is durable (`capabilities/routes.ts:100-114`), extension install is checked per call (`routes.ts:70-81`), and resource-level `authorize` hooks run before dispatch (`routes.ts:90-98`). But the request body is `{input: unknown}` (`capabilities/routes.ts:13`) — the only typed description of `input` is a Zod object private to a 1,186-line vertical file (`verticals/src/commerce/capabilities.ts:616-646`). Honest verdict: **a real API with no client, no reference, and no schema.**

What nobody can build: a content/orders/auth client without reading server source; an event subscriber (backends are env-configured, platform-operator only — `integrations/extension-dispatcher.ts:51-62`); a new component type without write access to this repo.

---

## Blockers

1. **Nothing is installable.** 16/16 packages `private: true` at `0.0.1`; no `publishConfig`, no `.changeset`, no `.npmrc`. `@noname/extensions` and `@noname/catalog` don't even build — they export `./src/*.ts`.
2. **No auth model for third-party code.** The only credentials are Zitadel user JWTs, edge assertions, and a tenant publishable key for anonymous reads (`documents/ports.ts:163-168`). No API keys, no client-credentials, no scopes granted to an *app*. Every external integration must borrow a human's token.
3. **No typed contract at the boundary.** Capability inputs are `unknown`; per-capability schemas are private to handlers (`forms/capabilities.ts:21-46`); the action→capability→permission mapping is a hand-maintained table (`catalog/src/action-contracts.ts:24-60`) kept honest by eval checks, not by generation.
4. **Nothing is generated from a schema.** Grep for `openapi|swagger` across 713 server files returns only Keto's own endpoint (`auth/adapters/keto/authorization.ts:158`). The docs "API reference" is three prose stubs with no endpoints (`apps/docs/docs/reference/api/capabilities.md`).
5. **The extension model is in-repo only.** `extensionLoaders` is a hardcoded record with one entry (`extensions/src/index.ts:22-27`); the server half lives in `@noname/verticals` and is wired by hand in `bootstrap.ts:1-11`. Adding a vertical is a PR, not an install. `EXPANDABILITY.md:9-20` already says this about domains.
6. **No sandbox, quota, or contract for tenant code.** `bundler.ts:9-31` enforces 100 KB and five regexes; there is no import allowlist, so the effective allowlist is whatever resolves from the server's `node_modules`. `TENANT-MF-SECURITY.md:152-162` lists this as P0 before merchant self-serve. The manifest `hash` is used only as a cache key (`catalog-loader.ts:47-60`), never verified.
7. **Types are hand-duplicated.** `CatalogManifest` exists twice, near-verbatim (`client/src/catalog-loader.ts:12-28` vs `server/src/domains/tenant/ports.ts:1-16`); `CapabilityContext` likewise (`server/src/domains/capabilities/registry.ts:4-16` vs `verticals/src/commerce/types.ts:3-19`, and the vertical copy is already missing `clientAddress`). `@noname/verticals` declares a dependency on `@noname/server` (`package.json`) while its own source says it "must not depend on the server package" (`capabilities.ts:329-334`).
8. **Docs promise things the code doesn't do** — see the ledger below. A developer following them hits walls.

---

## Claim ledger, against code

| Claim | Verdict | Evidence |
|---|---|---|
| `BROWSER_SDK.md` — one `init()` wires six modules | **VERIFIED** | `browser-sdk/src/index.ts:23-196` |
| — IIFE + ESM build outputs | **VERIFIED** | `vite.config.ts:9-16` |
| — `trace.inject(headers)` public method | **FALSE** | absent from `types.ts:91-95` and `index.ts:150-154` |
| — `destroy()` restores monkeypatched `console.error` / `fetch` | **FALSE** | `index.ts:189-192` is a no-op; patches at `errors.ts:149`, `trace.ts:118` |
| — flags fetched with `GET /api/flags/evaluate` | **FALSE** | `modules/flags.ts:32-44` uses POST (server agrees: `flags/routes/evaluate.ts`) |
| `EXTENSIONS.md` — extensions enabled per org via manifest | **VERIFIED** | `catalog-loader.ts:150-168` |
| — "add extension" = register in `extensionLoaders` | **VERIFIED but in-repo only** | `extensions/src/index.ts:22-26` |
| `EXTENSION-LIFECYCLE.md` — extension = 7-part bundle, not JSON | **VERIFIED** | `extensions/src/commerce/*`, `catalog-schemas.ts:1` |
| — machine defs auto-registered on enable | **FALSE (target)** | doc admits seed-script POST at `EXTENSION-LIFECYCLE.md:148-149` |
| `EXTENSION-LIFECYCLE-HOOKS.md` — `onLogin` declared by domain, wired once by loader | **VERIFIED** | `extensions/src/index.ts:9-12`; `catalog-loader.ts:116-121` |
| — remotes export `{registry}` only, no lifecycle | **VERIFIED** | `catalog-loader.ts:101` |
| `EXTENSION-BACKENDS.md` — platform→backend signed POST via BullMQ, 5xx retried | **VERIFIED** | `extension-dispatcher.ts:123-156` |
| — backend→platform via derived app token | **FALSE** | no `appToken`/derived-token code anywhere in `packages/server/src` |
| — install state read from catalog manifest | **VERIFIED** | `extension-dispatcher.ts:110`; `bootstrap.ts:799-807` |
| `ADD-DOMAIN-VS-EXTENSION.md` — no `/api/commerce/*` routes | **VERIFIED** | route table in `bootstrap.ts:308-881` |
| — machines/actions reach platform via generic APIs | **VERIFIED** | `instances.ts:157-194` |
| — "add an extension" 8-step checklist | **VERIFIED, but steps 1–6 require repo write access** | `ADD-DOMAIN-VS-EXTENSION.md:49-62` |
| `EXPANDABILITY.md` — no domain registry / plugin mechanism | **VERIFIED** | manual wiring in `bootstrap.ts` |
| — MF is wired for remotes but built-in registries are static | **VERIFIED** | `mf-init.ts:10-13` (`remotes: []`); `catalog-loader.ts:100-101` |

---

## Recommended SDK v1 design

The point is not a new subsystem. Four of the five primitives already exist; the design is mostly **promotion and typing**.

### Modules (three packages, two credentials)

**`@noname/sdk`** — one deep client, isomorphic, ESM + `.d.ts`, semver. Interface stays tiny:

```
createClient({ baseUrl, org, credential }) → {
  content, catalog, orders, forms, analytics, flags, machines
}
```

Implementation hides: fetch/retry/backoff, `Idempotency-Key` generation, edge headers (`x-org-id`), pagination cursors, error mapping, and idempotent-replay semantics. This is the only module most developers import. It replaces nothing — it wraps `/api/capabilities/*`, `/api/documents`, `/api/forms`, `/api/flags` that already exist.

**`@noname/sdk/server`** — the half that makes `EXTENSION-BACKENDS` true: `verifyDispatch({headers, body, secret})` for inbound platform→backend calls, and a signed client for the backend→platform direction. This is where the documented-but-missing app token lands (`extension-dispatcher.ts:130-135` already emits the signature format).

**`@noname/catalog-kit`** — component/pack authoring. `defineNonameComponent({ type, props: z.object(...), render })` and `defineCatalogPack({ components, actions, machines })`. Build output is exactly the artifact `catalog-loader.ts:101` already expects (`./catalog` → `{registry}`), so **no runtime change is needed** — the kit hides the globals contract (`bundler.ts:63-77`) behind exports and emits a props/JSON-Schema sidecar the platform can validate without importing code.

Keep `@noname/browser-sdk` separate and rename it `@noname/observability` (or expose as a subpath). Folding telemetry into the platform client would recreate the cohesion problem the unified SDK was built to solve.

### Boundaries — what to hide

| Hide | Because |
|---|---|
| `{input: unknown, Idempotency-Key}` envelope | Every capability already parses its own Zod; the client should own the envelope, not make callers learn it |
| Publishable key vs JWT vs app token selection | Three credentials for one mental model is a support burden |
| MF share scope, `registerRemotes`, remote entry naming | `catalog-loader.ts:100` is platform plumbing; pack authors should never see it |
| `platform.hash` / manifest cache-key semantics | They are an internal cache, not a contract |

### Auth — exactly two third-party credentials

1. **Publishable key** `pk_*` — anonymous storefront reads and `forms.submit`. Already exists and is already public by design (`tenant/routes/catalog.ts:32-35`).
2. **App token** `nk_*` — a new, org-scoped, scope-limited bearer minted by an admin endpoint (`content:read`, `orders:read`, `orders:write`, `forms:submit`, `analytics:write`). Implement as one guard that resolves to a synthetic principal, and reuse `denyUnless` so capabilities need no changes. Never let third-party server code use Zitadel user tokens — that is the current, unstated requirement.

### Versioning — generated, not curated

Attach to `CapabilityDefinition` (`capabilities/registry.ts:21-34`): `input: z.ZodType`, `output?: z.ZodType`, `since: string`, `deprecated?: string`. Then promote the projection that already exists at `GET /api/eval/context` (`eval/api.ts:84-114`) into **`GET /api/capabilities`**, returning `{contractVersion, capabilities:[{name, kind, permission, extension, publicAccess, since, input: JSONSchema}]}`. Generate `@noname/sdk` types from it in CI and fail on diff — that retires the hand-maintained `action-contracts.ts` table as the drift detector. SDK major tracks `contractVersion`; additive-only within a major.

### Distribution

A `sdk/` workspace with changesets, `private` removed for the three packages only, Apache-2.0 (already the repo license, `CLA.md` already exists). Docs: a reference page generated from the capability manifest — not the current prose stubs.

### Migration path (mapped to code that exists)

1. **1 week** — attach `input`/`since` to capability descriptors; add `GET /api/capabilities` by moving `eval/api.ts:90-98`.
2. **2 weeks** — publish `@noname/sdk` covering the 11 registered capabilities (9 commerce at `verticals/src/commerce/capabilities.ts:244-311`, 2 forms at `forms/capabilities.ts:62-118`) plus content read and forms submit; add a contract test that walks the manifest.
3. **2 weeks** — `@noname/catalog-kit`; replace the implicit-globals entry with exported factories, and carry `propsSchema` in the pack so `catalog-loader` can validate a tenant pack before trusting it.
4. **1 week** — app-token credential, per-token rate limit, and the dispatch verifier; then let extension backends be declared per install instead of env.

**Explicit non-goals:** no server-side tenant code execution (consistent with `RFC-WORKFLOW-007` §9 D6 — `call` stays the escape hatch), no second renderer, no per-tenant npm.

---

## Evidence index

- `packages/browser-sdk/src/index.ts:23-203`, `types.ts:91-180`, `modules/flags.ts:32-44`, `modules/errors.ts:149`, `modules/trace.ts:118`, `vite.config.ts:9-16`
- `packages/extensions/src/index.ts:9-27`; `packages/catalog/src/index.ts:31-111`; `packages/catalog/src/action-contracts.ts:24-60`
- `packages/cli/src/index.ts:14-99`
- `packages/verticals/src/commerce/capabilities.ts:219-312, 616-646, 826-1186`; `types.ts:3-19`
- `packages/server/src/domains/capabilities/{registry.ts:4-89, routes.ts:13-134}`; `domains/forms/capabilities.ts:55-118`
- `packages/server/src/domains/machines/routes/instances.ts:25-30, 65-222`
- `packages/server/src/domains/integrations/extension-dispatcher.ts:11-156`
- `packages/server/src/domains/tenant/{routes/components.ts:11-24, routes/catalog.ts, adapters/bundler.ts:9-204}`
- `packages/server/src/domains/eval/api.ts:84-114`; `bootstrap.ts:1-11, 308-881`
- `packages/client/src/{catalog-loader.ts:12-197, mf-init.ts:1-55}`
- Docs: `2026-07-11/BROWSER_SDK.md`, `2026-07-25/{EXTENSIONS,EXTENSION-LIFECYCLE,TENANT-MF-SECURITY}.md`, `2026-08-07/EXPANDABILITY.md`, `2026-09-05/ADD-DOMAIN-VS-EXTENSION.md`, `2026-09-07/{EXTENSION-BACKENDS,EXTENSION-LIFECYCLE-HOOKS,EXTERNAL-PROVIDERS-VIA-NANGO}.md`, `2026-11-25/RFC-WORKFLOW-007-TENANT-CODE-SANDBOX.md`, `2026-11-25/eval/08-spec-sdk-composition.md`

---

## Open questions

1. **Who is the developer?** A merchant's agency (needs distribution, docs, support) versus the platform team (needs nothing new). This decides whether `@noname/catalog` must also be published — component authors need the same Zod schemas the platform validates with, or they will re-declare props and drift.
2. **Is `GET /api/capabilities` public?** Capability *names* describe business shape but no data; hiding it saves little and costs the whole codegen story.
3. **App tokens: Zitadel machine users or our own store?** Zitadel already provisions users and roles (`server/src/domains/auth/adapters/zitadel/`); a second credential store is a second revocation path.
4. **Does the marketplace get a review gate before `manifest.marketplace[]` becomes loadable?** Today the loader trusts the URL (`catalog-loader.ts:94-107`) and never checks `hash`.
5. **Is pack-sidecar props validation enough**, or does the platform need to execute packs server-side for validation? Executing tenant code in the API server is refused by `RFC-WORKFLOW-007`; the sidecar exists to avoid re-litigating that.
