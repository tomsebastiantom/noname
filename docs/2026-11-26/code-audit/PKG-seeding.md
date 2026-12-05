> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# `@noname/seeding` — audit

> **Scope:** 7 non-test modules + 3 colocated tests, 2,409 tracked lines. **Date:** 2026-11-26.
> **Status:** analysis only; no code changed.
> Read with: [rubric](01-SEVERITY-RUBRIC-AND-TAXONOMY.md) · [root causes](02-SYSTEMIC-ROOT-CAUSES.md)

## 1. Contract — what this package is for

The demo/tenant bootstrap: create the `yogastore` demo org's content types, content, layouts, routing, form,
notification templates, auth providers, users, Keto scope, cart machines and order evidence.

| Module | Lines | Responsibility |
|---|---|---|
| [index.ts](../../../packages/seeding/src/index.ts:1) | 98 | `SeedContext`, `SeedStep`, `runSeedProfile` (dependency-ordered runner), logger |
| [cli.ts](../../../packages/seeding/src/cli.ts:1) | 41 | Entry point: `platform` \| `commerce` \| `full` |
| [profiles/platform/index.ts](../../../packages/seeding/src/profiles/platform/index.ts:1) | 727 | Platform profile: 11 `ensure*`/helper steps + `runPlatformSeed` |
| [profiles/platform/](../../../packages/seeding/src/profiles/platform/demo-content-types.ts:1) `demo-content-types.ts` / `demo-users.ts` / `keto-tuples.ts` | 137 / 215 / 320 | 4 content-type field literals · 7 demo staff users + ZITADEL roles · Keto relation tuples written straight to the Keto admin API |
| [profiles/commerce/index.ts](../../../packages/seeding/src/profiles/commerce/index.ts:1) | 853 | Commerce profile: 4 layouts, product type + entry, routing, machines, order evidence |

- **Entry modes:** `seed:demo` (platform), `seed:demo:commerce` (commerce), `seed:demo:full` (platform → commerce);
  `package.json:7-12` also exports `./cli` and both profile modules, so the steps are callable from tests.
- **Must never:** write to a datastore behind a domain service's back; rotate a credential; leave a tenant in a state
  the API could not have produced.
- **Who imports it: nothing** — `grep -r "@noname/seeding" packages/*/package.json` → only its own manifest. It is
  invoked as a script (`seed:demo*` → `tsx packages/seeding/src/cli.ts <profile>`), so its only real API is
  `process.argv[2]`.

## 2. Findings

| ID | Sev | Class | Smell | Evidence | Root cause |
|---|---|---|---|---|---|
| `SEED-01` | S2 | SEC | Context boundary violated by direct table/HTTP knowledge | [commerce/index.ts:698-708](../../../packages/seeding/src/profiles/commerce/index.ts:698) | RSS-1 |
| `SEED-02` | S2 | OPS | Hidden temporal coupling — a re-run is not a no-op | [platform/index.ts:531-532](../../../packages/seeding/src/profiles/platform/index.ts:531) | RSS-2 |
| `SEED-03` | S2 | OPS | Boolean-blindness — `dryRun` is a field, not a behaviour | [index.ts:13](../../../packages/seeding/src/index.ts:13) | RSS-3 |
| `SEED-04` | S3 | DX | Duplicated code — bespoke drift predicates, one type unguarded | [platform/index.ts:364-366](../../../packages/seeding/src/profiles/platform/index.ts:364) | RSS-4 |
| `SEED-05` | S3 | SM | Duplicated code — 11 hand-rolled find-or-create functions | [platform/index.ts:195-208](../../../packages/seeding/src/profiles/platform/index.ts:195) | RSS-5 |
| `SEED-06` | S3 | AX | Configuration sprawl — demo identity re-derived per module | [cli.ts:8](../../../packages/seeding/src/cli.ts:8) | RSS-6 |

**Severity counts:** S1 × 0, S2 × 3, S3 × 3, S4 × 0. Root causes RSS-1…RSS-6 are stated at first use below.

## 3. Findings in detail

### `SEED-01` — Two write paths skip the domain layer, so auth, audit and events are not applied
- **Symptom:** seeded order evidence and Keto grants exist in their stores but were never authorized, produced no
  audit/`document_ops` row and emitted no event. A seeded tuple that violates the relation model is accepted, and a
  grant made by the API is not reproducible from the seed's log.
- **Evidence:** the commerce profile imports a storage adapter and the pool factory by **relative path** —
  `import { createDatabase } from "../../../../server/src/drizzle"`
  ([commerce/index.ts:12](../../../packages/seeding/src/profiles/commerce/index.ts:12)) — then
  `const db = createDatabase(databaseUrl); await seedDemoOrderEvidenceThroughPort(createEvidencePostgresService(db), DEMO_ORG_ID)`
  ([commerce/index.ts:698-708](../../../packages/seeding/src/profiles/commerce/index.ts:698)); it is the only step that
  needs `DATABASE_URL`, and it throws without it (line 701). Separately every Keto grant is a raw admin call,
  `fetch(\`${ketoBase(KETO_WRITE)}/admin/relation-tuples\`, { method: "PUT" })`
  ([keto-tuples.ts:32-41](../../../packages/seeding/src/profiles/platform/keto-tuples.ts:32)), with **no** authorization
  header — that API is open — while a first-party adapter already does the same thing at
  [auth/adapters/keto/authorization.ts:176](../../../packages/server/src/domains/auth/adapters/keto/authorization.ts:176).
  Count: **2** bypass clients against **38** `api(...)` call sites that do go through the API (26 platform + 12
  commerce; `Select-String -Pattern 'await api\('`).
- **Root cause:** RSS-1 — the demo needs state no first-party API exposes (a historical order with evidence; a relation
  tuple), so the script builds the store's client itself; nothing states "a seed step may only call an API".- **Impact now / at 10×:** those rows are invisible to audit and analytics and their invariants are whatever the adapter
  happens to enforce; `DATABASE_URL` is an unadvertised second prerequisite of `seed:demo:commerce`. At 10× every future
  fixture (billing, inventory, agents) copies the shortcut and "reproduce a tenant from the seed" stays false.- **Fix:** make "seed steps speak only HTTP" structural, with one explicit exception. (1) Add
  `POST /api/evidence/demo-order` (platform-admin, idempotent by `demo-order-1001`) so the commerce profile drops
  `createDatabase` and the `DATABASE_URL` prerequisite. (2) Route Keto writes through the existing `AuthorizationPort`
  by exposing one `POST /api/auth/relations` (or exporting the port's grant from the server package). Invariant: *a
  seeded resource is created by the same call path a product action uses*, so auth, audit and events are guaranteed
  structurally. **OSS precedent:** Django's `loaddata` writes through `Model.save()`, which is why fixture data fires
  signals; Discourse's seed tasks and Odoo's demo loader likewise go through the service layer. **Effort / risk:**
  M / med; **Depends on:** `SEED-03`. **Do not:** add a "skip authorization" flag to the evidence route — that keeps the
  bypass and makes it look sanctioned.

### `SEED-02` — A re-run is not a no-op: two side effects are unbounded and a failed run cannot resume
- **Symptom:** every `seed:demo` run uploads three new SVG assets (the asset list grows by three each time) and every
  `seed:demo:commerce` run **rotates the store's publishable key**, invalidating the key a running storefront or worker
  is using. If `full` fails inside commerce, re-running re-executes all platform steps.
- **Evidence:** `for (const builtin of builtins) { const icon = await uploadIdpIcon(builtin.file); … }` runs
  unconditionally ([platform/index.ts:531-532](../../../packages/seeding/src/profiles/platform/index.ts:531)) and
  `uploadIdpIcon` posts a fresh `FormData` with no existence check
  ([platform/index.ts:494-517](../../../packages/seeding/src/profiles/platform/index.ts:494)) → **3 asset rows per run**.
  The commerce profile calls `POST /api/tenants/${DEMO_STORE_SLUG}/publishable-key/rotate`
  ([commerce/index.ts:730-734](../../../packages/seeding/src/profiles/commerce/index.ts:730)), and that route has no
  "return existing" branch — it always generates a key and upserts
  ([tenant/routes/publishable-key.ts:21-26](../../../packages/server/src/domains/tenant/routes/publishable-key.ts:21)).
  Resumability: `runSeedProfile` keeps `completed` in memory and returns `SeedStepResult[]`
  ([index.ts:67-94](../../../packages/seeding/src/index.ts:67)), discarded by `cli.ts:27-37`; `runId` is
  `${profile}-${Date.now()}` ([cli.ts:32](../../../packages/seeding/src/cli.ts:32)); the one helper that could key a run,
  `deterministicSeedId` ([index.ts:96-98](../../../packages/seeding/src/index.ts:96)), has **0 callers**.
- **Root cause:** RSS-2 — a seeded resource has no deterministic identity. Each step finds its row by a heuristic ("is a
  published entry present?", "does some entry's `data.template_key` match?"), which works for content and cannot work
  for an uploaded binary or a rotated secret; and with no record of what a step did, a failed run has no checkpoint.- **Impact now / at 10×:** the docs claim the seed is idempotent (`docs/2026-07-31/LOCAL-SMOKE-TEST.md:16` — "`pnpm
  seed:demo` # idempotent"), which is true of the content steps and false of these two; rotating the key during a demo
  refresh silently breaks anonymous storefront access until the new key propagates. At 10× every re-seed in a shared
  environment multiplies asset rows and forces a key rollover, so "reset the demo" has side effects on whoever is using
  it.
- **Fix:** give each seeded resource an identity the script controls, and persist the run. (1) `GET
  /api/documents/asset?key=idp:google` → upload only if absent, keyed by `deterministicSeedId("asset", "idp:google")`
  (which also uses the dead helper). (2) Key rotation becomes `ensurePublishableKey`: reuse the existing key unless
  `--rotate-key` is passed. (3) Persist `seed_runs`/`seed_steps` keyed by `(profile, targetOrgId, stepId, inputHash)` so
  `runSeedProfile` skips unchanged steps and resumes after failure. Invariant: *running the seed twice produces the
  same state as running it once*, expressible only if each step declares its identity.
- **OSS precedent:** Rails' `find_or_create_by` gives every seeded row a natural key; Terraform state is the
  resumability pattern (skip a step when its input hash matches). **Effort / risk:** M / med; **Depends on:** `SEED-05`.
  **Do not:** wrap the profile in one transaction — the steps call HTTP, so rollback across the API is unavailable.

### `SEED-03` — `dryRun` is declared and never read, and nothing distinguishes a demo target from production
- **Symptom:** `dryRun: false` is hard-coded, so no way exists to see what a seed would change. Any invocation targets
  whatever `DATABASE_URL`/`ZITADEL_DEMO_ORG_ID` the ambient `.env` names, and the platform profile immediately `PUT`s
  `tenant_settings` — overwriting a real tenant's slug, locales, branding and auth config.
- **Evidence:** `SeedContext` declares `dryRun: boolean` ([index.ts:13](../../../packages/seeding/src/index.ts:13)); the
  identifier occurs in this package exactly **twice** — that declaration and the hard-coded `dryRun: false`
  ([cli.ts:33](../../../packages/seeding/src/cli.ts:33)) — i.e. **0** steps read it. The only argument is the profile,
  with a default: `const profile = process.argv[2] ?? "platform"`
  ([cli.ts:6](../../../packages/seeding/src/cli.ts:6)); no `--dry-run`, no `--target`, no confirmation. The destructive
  writes are ordinary steps: `PUT /api/documents/tenant_settings/default` with `slug`/`locales`/`defaultLocale`
  ([platform/index.ts:258-262](../../../packages/seeding/src/profiles/platform/index.ts:258)), then again with
  `branding`/`auth` ([platform/index.ts:277-285](../../../packages/seeding/src/profiles/platform/index.ts:277)). The
  closest sibling tool does better: `scripts/layouts.ts` parses `--dry-run` ([scripts/layouts.ts:20](../../../scripts/layouts.ts:20)).
- **Root cause:** RSS-3 — `dryRun` is a field on a context object rather than a seam in the step signature. Every step
  body is a sequence of unconditional `api(...)` calls, so "plan" cannot be a mode; nothing forces a new step author to
  consult the flag, and nothing failed when none did.
- **Impact now / at 10×:** the safest way to learn what the seed does is to read 1,900 lines of it. On any environment
  whose `.env` is not the demo's, `pnpm seed:demo` is a destructive operation with a misleading name. At 10× every new
  environment (staging, per-branch preview, customer sandbox) must skip seeding or accept the demo's branding in it.
- **Fix:** make the plan the primary artifact. Each step exposes a pure `plan(context)` returning intents
  (`{ op: "upsert", path, body } | { op: "skip", reason }`); one executor applies them, and `dryRun` prints them. Add a
  target guard: refuse unless `SEED_ALLOW=1` *and* the resolved org's settings carry `demo: true` (or `--target <orgId>`
  matches). Invariant: *the seed cannot write without an explicit, resolvable target, and can describe every write it
  would make.*
- **OSS precedent:** Terraform's plan/apply split and Ghost's `--dry-run` migrations — the plan is data, printing it is
  the default, applying needs consent. **Effort / risk:** L / high (touches every step); **Depends on:** `SEED-05`.
  **Do not:** thread `if (ctx.dryRun) return;` through each step by hand — 38 hand-placed early returns are the same
  mechanism with more places to forget.

### `SEED-04` — Content-type drift is detected by hand-written predicates, and one type has none
- **Symptom:** `notification_email`, `editor_prefs` and `auth_provider` each carry a bespoke `needsSync` test that must
  be extended by hand whenever a field changes; `page` has none, so a field added to `pageContentType` never reaches a
  tenant that already has the type — the seed logs "already exists" and moves on.
- **Evidence:** three inline predicates — `const needsSync = !fieldKeys.has("spec") || fieldKeys.has("html_body")`
  ([platform/index.ts:364-366](../../../packages/seeding/src/profiles/platform/index.ts:364)), the `hasIcon`/
  `oauthOptional` composite ([platform/index.ts:460-471](../../../packages/seeding/src/profiles/platform/index.ts:460)),
  and three `!fieldKeys.has(...)` checks ([platform/index.ts:581-585](../../../packages/seeding/src/profiles/platform/index.ts:581))
  — versus `ensurePageContentType`, which just returns if the type exists
  ([platform/index.ts:604-615](../../../packages/seeding/src/profiles/platform/index.ts:604)). Count: **3 of 4** seeded
  content types have a drift detector, **1** has none, **0** derive it from the schema.
- **Root cause:** RSS-4 — a content-type schema carries no version (`DOC-01`), so "has the schema changed?" has no
  answer the code can compute; each author substitutes whichever field they happened to remember.
- **Impact now / at 10×:** adding a field to `page` is silently a no-op for existing environments — the exact failure
  the other three predicates exist to prevent, missing on the type the demo actually edits (it holds the "Welcome"
  entry). At 10× every schema change needs a human to remember which of N predicates to extend, and forgetting leaves a
  tenant whose schema and code disagree with no error anywhere.
- **Fix:** delete the predicates once `DOC-01` versions the schema: each `ensure*` step sends `{ schemaVersion }` and the
  API decides whether to migrate (`POST /content-types/:name/versions`). Until then one helper —
  `ensureContentType(name, schema)` comparing `JSON.stringify(existing.schema)` with the literal — replaces all four
  call sites, so drift is detected structurally and equally for every type.
- **OSS precedent:** Directus and Strapi snapshot the content-type schema and diff it on boot rather than testing
  individual fields. **Effort / risk:** S until `DOC-01`, then M; **Depends on:** `DOC-01`. **Do not:** add a
  `needsSync` predicate for `page` — that is the fourth copy of the same workaround.

### `SEED-05` — Eleven hand-rolled find-or-create functions built on two incompatible helper shapes
- **Symptom:** the platform profile is a 727-line module of near-identical procedures and the commerce profile grows a
  twelfth. Each re-implements "list, match, update or create, publish" and each matches on something different (a name,
  a key, `data.template_key`, the first row with a status), so identical-looking steps have different idempotence.
- **Evidence:** 11 `^async function ensure` definitions in one file, at lines **74, 195, 352, 384, 447, 519, 569, 604,
  617, 641, 668** (`ensureDemoAdminRole`, `ensureDemoFlag`, the three content-type steps, `ensureBuiltinAuthProviders`,
  `ensureNotificationEmailTemplates`, `ensureDemoPageEntry`, `ensurePageRouting`, `ensureDemoForm`) — all in
  [platform/index.ts](../../../packages/seeding/src/profiles/platform/index.ts:74) — plus **two** helper shapes: a
  parameterised `upsertLayout(..., { skipIfExists })`
  ([platform/index.ts:149-193](../../../packages/seeding/src/profiles/platform/index.ts:149)) and inline GET-then-PUT/POST
  everywhere else; the commerce profile re-derives the first as `publishCommerceLayout`
  ([commerce/index.ts:613-646](../../../packages/seeding/src/profiles/commerce/index.ts:613)) and re-declares `specProps`
  locally ([commerce/index.ts:77-82](../../../packages/seeding/src/profiles/commerce/index.ts:77)) although
  `@noname/documents` exports it (`DOC-06`).
- **Root cause:** RSS-5 — there is no `ensure(resource)` primitive with a declared identity, comparer and publish policy,
  so every step restates the pattern and picks its own match predicate.
- **Impact now / at 10×:** idempotence is per-step tribal knowledge (`SEED-02`), and `ensureDemoPageEntry` already
  matches "the first published page" — so if an operator's own page was published first, the demo routes `/` to it. At
  10× each new profile copies ~60 lines of upsert instead of declaring ~6 lines of intent.
- **Fix:** one primitive in `index.ts` — `ensure<T>({ id, list, match, create, update, publish })` returning
  `{ created, updated, skipped }` — plus a `SeedStep` whose `id` *is* the resource identity. Rewrite the eleven steps as
  declarations over it (each shrinks to ~5 lines), delete `publishCommerceLayout` and the copied `specProps`. Invariant:
  *one definition of "already seeded", so idempotence belongs to the primitive and not to each author's memory.*
- **OSS precedent:** Rails' `find_or_create_by`/`find_or_initialize_by`; Medusa's seed scripts build on a small
  seed service that owns upsert-by-id. **Effort / risk:** M / med; **Depends on:** none (blocks `SEED-02`/`SEED-03`).
  **Do not:** extract a generic API client — the duplication is the missing *identity*, not the missing HTTP call.

### `SEED-06` — The demo's identity is re-derived in every module, and the seed context is inert
- **Symptom:** changing the demo store slug, org, form slug or catalog version means editing four to eight files with
  no compiler help, and the values disagree in kind: a slug string, a fabricated catalog hash, a hard-coded form slug.
  The `SeedContext` that exists to carry exactly these values is never read.
- **Evidence:** `const storeSlug = "yogastore"` ([cli.ts:8](../../../packages/seeding/src/cli.ts:8)), `const DEMO_STORE_SLUG = "yogastore"`
  ([platform/index.ts:42](../../../packages/seeding/src/profiles/platform/index.ts:42)), a third literal inside a request
  body ([platform/index.ts:259](../../../packages/seeding/src/profiles/platform/index.ts:259)), a fourth
  ([commerce/index.ts:18](../../../packages/seeding/src/profiles/commerce/index.ts:18)); `API_BASE` is re-declared at
  [cli.ts:7](../../../packages/seeding/src/cli.ts:7), [platform/index.ts:44](../../../packages/seeding/src/profiles/platform/index.ts:44),
  [commerce/index.ts:20](../../../packages/seeding/src/profiles/commerce/index.ts:20) and
  [keto-tuples.ts:9](../../../packages/seeding/src/profiles/platform/keto-tuples.ts:9) — **4 declarations**; the catalog
  is seeded with fabricated hashes, `{ version: "1", hash: "demo" }`
  ([platform/index.ts:266-269](../../../packages/seeding/src/profiles/platform/index.ts:266)) and `hash: "commerce-demo"`
  ([commerce/index.ts:724-727](../../../packages/seeding/src/profiles/commerce/index.ts:724)). The context is inert
  because no step can receive it: `async function runPlatformSeed()`
  ([platform/index.ts:228](../../../packages/seeding/src/profiles/platform/index.ts:228)) and
  `async function runCommerceSeed()` ([commerce/index.ts:710](../../../packages/seeding/src/profiles/commerce/index.ts:710))
  take **zero parameters**, so `SeedContext.orgId`/`storeSlug`/`apiBase` ([index.ts:7-17](../../../packages/seeding/src/index.ts:7))
  are populated only to be dropped.
- **Root cause:** RSS-6 — there is no profile config object; the runner passes a context the steps cannot accept, so
  each module re-derives the demo's identity from `process.env` and module-level constants.
- **Impact now / at 10×:** a second demo tenant is a copy-paste fork of the profile, and the target guard `SEED-03`
  needs has nothing to target. At 10× the seed cannot be parameterised per environment — exactly what staging and
  per-branch previews require.
- **Fix:** one `SeedProfileConfig` built in `cli.ts` from flags/env with defaults, threaded through `SeedContext` and
  read by every step (`ctx.storeSlug`, `ctx.formSlug`, `ctx.catalogVersion`); change the step signature to
  `run(context)`. Delete the module-level constants, and make a fabricated catalog `hash` impossible by typing it (a
  `buildId` that must come from the API, not a literal).
- **OSS precedent:** Odoo demo loaders take the database/company as parameters; Terraform modules take inputs rather
  than reading globals. **Effort / risk:** S / low; **Depends on:** none (prerequisite for `SEED-03`). **Do not:** move
  the constants into `.env` — that trades a literal for an untyped string and still leaves four readers.
## 4. What is already right (protect it)

- **The step runner is sound**: `runSeedProfile` resolves `dependsOn` with a cycle detector
  ([index.ts:75-90](../../../packages/seeding/src/index.ts:75)), so `full`'s platform→commerce order is enforced rather
  than documented.
- **Read-back verification exists and is the model to copy**: `verifyStoredMachineDefinition` re-reads what the API
  stored and throws on state or transition drift
  ([commerce/index.ts:501-540](../../../packages/seeding/src/profiles/commerce/index.ts:501)), and the commerce profile
  also asserts the resolved edge schema contains the seeded product title and price
  ([commerce/index.ts:789-819](../../../packages/seeding/src/profiles/commerce/index.ts:789)). `SEEDED_MACHINE_FILES` +
  `seeded-machines.test.ts` likewise keep "a machine file exists but was never seeded" from recurring
  ([commerce/index.ts:484](../../../packages/seeding/src/profiles/commerce/index.ts:484)). Every `ensure*` should end
  this way.
- **38 of 40 write paths go through HTTP**, so domain validation, auth and events apply by default; the two exceptions
  in `SEED-01` are the whole problem.

## 5. Enforcement (make it stay fixed)

1. **`packages/seeding/src/no-datastore.test.ts`** (new): read every `.ts` under `src/`, fail on `createDatabase`,
   `postgres`, `drizzle-orm`, `DATABASE_URL`, `relation-tuples`, or any `../../../../` relative import. Holds `SEED-01`
   closed.
2. **`packages/seeding/src/idempotence.test.ts`** (new): run the platform profile twice against a recording HTTP stub
   and assert the second run's write set is empty. Fails today on the three asset uploads — that failure is the
   acceptance criterion for `SEED-02`.
3. **`packages/seeding/src/plan.test.ts`** (new): assert each step's `plan()` performs 0 `fetch` calls and returns ≥1
   intent — the mechanical form of `SEED-03`, and the reason the plan/apply split is a test and not a convention.
4. **`packages/seeding/src/context.test.ts`** (new): assert no module under `src/profiles/**` contains the literal
   `"yogastore"`, `"http://localhost"`, or a module-level `const API_BASE`, and that every registered step declares a
   parameter of type `SeedContext`. Fails on `SEED-06` returning. **Root `package.json`**: `seed:demo` becomes
   `tsx packages/seeding/src/cli.ts platform --target "$SEED_TARGET"` with no default, and CI runs the `--dry-run` plan
   on every PR so it cannot rot.

## 6. Not verified

- **Whether these writes have damaged a non-demo environment.** The mechanism is proven from code; no incident record
  exists. One-step check: count `publishable-key/rotate` calls in the operator's deploy logs, or diff `documents` rows
  of type `asset` with key `idp:%` against the number of `seed:demo` runs in CI history.
- **How many duplicate asset rows exist today.** The unguarded upload is proven by reading; the count needs the DB:
  `SELECT count(*) FROM documents WHERE type='asset' AND data->>'fileName' IN ('google.svg','github.svg','apple.svg')`.
  **Not measured.**
- **Whether the `notification_email` `category` enum field is editable.** `SEED-04`/`DOC-03` imply not; no UI was driven.
  One-step check: open `/admin/content/notification_email` and look for the Category input. **Likewise unproven: that
  `full` ordering holds in practice** — read from `cli.ts:16-19`, not executed (static-only).
