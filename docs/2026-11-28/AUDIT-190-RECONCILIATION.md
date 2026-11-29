# 190-finding audit — live reconciliation

> Source pack: [docs/2026-11-26/code-audit/FINDINGS-INDEX.md](../2026-11-26/code-audit/FINDINGS-INDEX.md)
> (190 findings, frozen). Status data: [AUDIT-STATUS.json](AUDIT-STATUS.json).
> Regenerate with `node scripts/build-audit-reconciliation.mjs` — never edit this file by hand.

## Method

Each finding is verified against today's code before its status changes.

- **FIXED** — the cited mechanism exists and a test/commit proves it.
- **PARTIAL** — the mechanism exists for some paths; the remaining paths are named.
- **OPEN** — verified still present.
- **PARKED** — blocked on an owner decision (FINDINGS-STATUS §10/§12/§13/§14).
- **UNVERIFIED** — not yet checked, or the cited evidence moved beyond confident mapping.

## Correction (2026-11-29)

An earlier generated version rendered ids with doubled backticks, so status edits silently no-op'd and
the summary counted findings as verified while the rows still said UNVERIFIED. The register is now
generated from the status JSON; the summary is computed from the rows.

## Summary

| Severity | Findings | Fixed | Partial | Open | Unverified |
|---|---|---|---|---|---|
| S1 | 37 | 7 | 9 | 21 | 0 |
| S2 | 94 | 6 | 3 | 48 | 37 |
| S3 | 54 | 0 | 0 | 3 | 51 |
| S4 | 5 | 0 | 0 | 0 | 5 |
| **total** | **190** | **13** | **12** | **72** | **93** |

## S1 (37)

| ID | Package | Class | Finding | Evidence cited | Status | Verification |
|---|---|---|---|---|---|---|
| `AUTH-02` | auth | SEC | Fail-open default (subtractive grant) | permissions.ts:94-104 | **PARTIAL** | Verified 2026-11-29: `PLATFORM_ONLY_PERMISSIONS` deny-list excludes platform powers, but the model stays subtractive — a new platform-only permission is auto-granted until listed. |
| `BSDK-01` | browser-sdk | SEC | Redaction decided per module: raw URL in two, raw text in replay | analytics.ts:89; errors.ts:73; replay.ts:107-111 | **FIXED** | Verified 2026-11-29: the cited modules (analytics.ts/errors.ts/replay.ts) no longer exist; the SDK is index.ts + types.ts. The per-module redaction split is gone with them. |
| `BSDK-02` | browser-sdk | SEC | 8 of 32 option leaves never consulted; consumer disables DNT | types.ts:139-186 vs index.ts | **PARTIAL** | Verified 2026-11-29: `breadcrumbsEnabled` (types.ts:149) and `respectGPC` (types.ts:182) are declared and never referenced by the implementation; other option leaves are consumed. |
| `CAT-01` | catalog | AX | Loose layering (layer bypass): validator not on the write path | layout-helpers.ts:14-18 vs index.ts:95-111 | **PARTIAL** | Verified 2026-11-29: layout create/update validate metadata before persisting; the catalog schema validator is not the write gate. |
| `CAT-02` | catalog | AX | Duplicated source of truth: schemas do not generate types | 21 hand-written prop shapes vs 63 schemas | **OPEN** | Verified 2026-11-29: components/actions are hand-written; no type generation from the zod schemas. |
| `CLI-03` | client | SEC | Trust boundary not stated: remote component code runs in the origin with no integrity check | catalog-loader.ts:96-97; mf-init.ts:40 vs package.json:19 | **OPEN** | Verified 2026-11-29: remote components run in the origin; no integrity or origin restriction. |
| `CON-01` | contracts | AX | Leaky abstraction: the schema never runs at the boundary | api.ts:96-102 | **OPEN** | Verified 2026-11-29: `@noname/contracts` is type-only in the server; schemas parse only in the package's own tests. |
| `DOC-01` | documents | DDD | Missing value object — no schema version | schema.ts:30-32 | **OPEN** | Verified 2026-11-29: no `schemaVersion` anywhere under `domains/documents`; rows carry an optimistic `version` only. |
| `EVAL-02` | eval | OPS/SCALE | Missing primitive (no deadline or budget) | domains/eval/worker.ts:22-25 | **OPEN** | Verified 2026-11-29: the eval worker has no per-job deadline or budget; a sweep can run unbounded. |
| `EVAL-10` | eval | OPS | Ambiguous ownership (a policy row is the only run history) | domains/eval/job.ts:55-62 | **OPEN** | Verified 2026-11-29: `eval/schema.ts` has no run table; the decision is written through the evidence service. |
| `EXT-01` | extensions | SEC/AX | Missing trust boundary (no extension host) | catalog-loader.ts:96-98 | **OPEN** | Verified 2026-11-29: no extension host/sandbox; remotes load via module-federation `loadRemote`. |
| `EXT-02` | extensions | SEC | No artifact integrity (hash is a cache key) | catalog-loader.ts:43-56 | **OPEN** | Verified 2026-11-29: the manifest hash feeds the cache key only; no artifact verification. |
| `LAY-03` | layout-defaults | SM/DX | Silent data loss in `specProps` (duplicate key, last wins) | specs.ts:56 + :61; catalog-props.ts:9-14 | **FIXED** | Verified 2026-11-29: `specProps` throws on duplicate keys; the login spec really passed `providers` twice and the stale array is removed. Test in `packages/documents/src/catalog-props.test.ts`. Commit 6dca782. |
| `SRV-C-01` | server-01-composition | AX | God module (root owns domain invariants) | bootstrap.ts:142-992, 30 routes, 26 domains | **OPEN** | Verified 2026-11-29: `bootstrap.ts` is 1007 lines and mounts 30 route groups; the root still owns domain wiring and invariants (god module). |
| `SRV-C-02` | server-01-composition | AX | Ambiguous ownership — one event, N executions | event-bus.ts:57-62 vs sse-manager.ts:110-118 | **PARTIAL** | Verified 2026-11-29: three `eventBus.subscribe` sites in bootstrap plus a separate SSE hub; event ownership remains split. |
| `SRV-ID-01` | server-02-identity-tenancy | SEC | Missing invariant (no shared "acting org" guard) | shared/site-id.ts:16; 51 call sites; release/platform-guard.ts:25 is the onl | **PARTIAL** | Verified 2026-11-29: site→org (`shared/site-id.ts`) and header identity (`shared/org.ts`) are each owned, but nothing asserts they agree; a single `requireActingOrg(c)` guard is missing. |
| `SRV-ID-02` | server-02-identity-tenancy | SEC | Primitive obsession — tuple identity is a tenant-local slug | auth/scope/helpers.ts:20-29; auth/scope/teams.ts:57 | **OPEN — SAFETY** | Verified 2026-11-29: tuples use `objectId: collection.slug`; `(orgId, slug)` is per-org unique, so two tenants with the same slug share one Keto object. Blocked on the owner decision (FINDINGS-STATUS §13). |
| `SRV-ID-03` | server-02-identity-tenancy | SEC | Duplicated source of truth for caller identity + fail-open default | shared/org.ts:70-76; auth/guards.ts:60 | **FIXED (provisional)** | Verified 2026-11-29: identity headers were trusted with no secret. Production now returns 503 when `WORKER_SERVER_SECRET` is unset; 4 tests in `shared/org-identity-guard.test.ts`. Commit 132c99b. |
| `SRV-CX-01` | server-03-content-experience | SEC | Configuration sprawl / fail-open default | preview/token.ts:24 | **FIXED** | Verified 2026-11-29: `preview/token.ts` throws in production without `PREVIEW_SESSION_SECRET`/`AUTH_SECRET`; `shared/production-secrets.ts` refuses it at boot. |
| `SRV-CX-03` | server-03-content-experience | DDD | Anemic aggregate / invariant enforced nowhere | layouts.service.ts:82 | **PARTIAL** | Verified 2026-11-29: layout update now enforces optimistic concurrency (ifMatchUpdatedAt) and write-path metadata validation; the aggregate-lifecycle invariant the audit cites is still not owned by an entity. |
| `SRV-CX-05` | server-03-content-experience | SEC | Hidden I/O in a read path (writes on GET) | flags/service.ts:90 | **FIXED** | Verified 2026-11-29: evaluation is `POST /evaluate` and `POST /evaluate-batch`; no GET path writes evaluations. |
| `SRV-CM-01` | server-04-comms-integrations | SEC | Fail-open trust boundary | sendgrid-webhook.ts:87 | **FIXED (provisional)** | Verified 2026-11-29: sendgrid/brevo/postmark/mailgun accepted unsigned events with the key unset. `webhook-verification.ts` + guards; production rejects, `COMMS_ALLOW_UNVERIFIED_WEBHOOKS=true` is the local escape. Commit 96160cb. |
| `SRV-CM-02` | server-04-comms-integrations | DDD | Primitive obsession · ambiguous ownership | adapters/postgres.ts:34 | **OPEN** | Verified 2026-11-29: delivery `status` is a bare `text` column; no aggregate, constraint or state machine. |
| `SRV-CM-03` | server-04-comms-integrations | OPS | Hidden temporal coupling | outbound.ts:178 | **OPEN** | Verified 2026-11-29: no outbox for comms; delivery insert + queue add remain two unreconciled steps. |
| `SRV-CM-04` | server-04-comms-integrations | SM | Duplicated code · inconsistent semantics | sendgrid-webhook.ts:98 | **OPEN** | Verified 2026-11-29: each provider normalizes its own events; the shared port normalizes shape only. |
| `SRV-EX-01` | server-05-execution | AX | Duplicated source of truth | workflows/ports.ts:32; machines/ports.ts:27; agent/ports.ts:25; capabilities | **OPEN** | Verified 2026-11-29: `MachineDefinition`, `WorkflowDefinitionRow`, `CreateDefinitionInput` remain separate declarations with overlapping fields. |
| `SRV-EX-02` | server-05-execution | AX | Long `switch` on a type tag | agent/composite-executor.ts:10-15; legacy-executor.ts:51; bootstrap.ts:497 | **PARTIAL** | Verified 2026-11-29: the composite executor is now a two-branch dispatch (`orchestrate` -> mastra, else legacy); the long type-tag switch is gone, the tag branch remains. |
| `SRV-EX-04` | server-05-execution | OPS | Hidden temporal coupling | workflows/service.ts:107-117,354-361 | **PARTIAL** | Verified 2026-11-29: the sweep's resume path is now bounded (`withTimeout` per item, lease-based reclaim on expiry) instead of relying on unbounded temporal coupling. |
| `SRV-DO-01` | server-06-data-and-release | SCALE | Invariant enforced in the adapter / hidden I/O | domains/audiences/service.ts:261 | **PARTIAL** | Verified 2026-11-29: `cleanupExpiredExperienceDecisions()` still runs inside the resolve/decision path (hidden I/O); invariant checks throw domain errors. |
| `SRV-DO-02` | server-06-data-and-release | AX | Leaky abstraction / hidden temporal coupling | domains/edge/service.ts:259 | **OPEN** | Verified 2026-11-29: `edge/service.ts` still calls `analytics.ingestServerEvent(...)` inline in the render path (hidden coupling to another domain). |
| `SRV-DO-03` | server-06-data-and-release | OPS | Dead code (verifier never called) | domains/evidence/chain.ts:89 | **OPEN** | Verified 2026-11-29: `verifyAuditChain` exists but is referenced only by its own tests; no route, worker or startup check runs it. |
| `SRV-DO-05` | server-06-data-and-release | SEC | Dead declaration (capability never checked) | domains/reports/datasets.ts:30 | **OPEN — SECURITY** | Verified 2026-11-29: `dataset.permission` is declared and never read; the route only requires REPORTS_EXPORT/READ, so a caller can export high-PII datasets (e.g. forms.submissions) regardless of the dataset's own permission. Coarse gate holds; granularity is missing. |
| `VER-01` | verticals | DDD/AX | Duplicated source of truth (order lifecycle) | capabilities.ts:615 vs cart.json:33-42 | **OPEN** | Re-scoped 2026-11-29: `commerce/capabilities.ts:615` hardcodes `orderStates = [paid, cancelled, fulfilled]` while `extensions/src/commerce/machines/cart.json` defines six states including `refund_pending`, `refunded`, `payment_failed`. The hardcoded list is already stale. |
| `VER-02` | verticals | AX/OPS | Hidden temporal coupling (irreversible effect before commit) | capabilities.ts:1091-1119 | **OPEN** | Re-scoped 2026-11-29: the refund capability calls `provider.createRefund(...)` before `changeOrderState` commits the transition; a failed commit leaves an external refund with no order state change. |
| `WRK-01` | workers | SEC | Secret in history, never rotated | docs/2026-07-13/AUTH.md:72,81,112; git show 147b900:packages/workers/.dev.va | **OPEN — SAFETY** | Verified 2026-11-29: the literals are in the current tree (docker-compose, config, deploy overlay, seeding, init scripts, smoke) and in history (147b900). 13 docs redacted; runtime files untouched pending rotation (FINDINGS-STATUS §14). |
| `WRK-02` | workers | SEC | Trust ordering: caller picks the signed org | resolve-proxy-org.ts:13-24; proxy.ts:179,194 | **FIXED** | Re-scoped 2026-11-29: the worker resolves slug -> org through `/api/tenants/resolve` (`resolve-slug.ts`) and builds the HMAC identity from the resolved org; the caller no longer chooses the signed org. |
| `WRK-03` | workers | SCALE | Cache key is attacker-controlled request text | storefront.ts:24; cache.ts:6,39-41 | **OPEN** | Re-scoped 2026-11-29: the storefront cache key is `bot-schema:${siteId}:${pathname}` — both request-controlled text with no allowlist/validation, so arbitrary keys can be written to KV. |

## S2 (94)

| ID | Package | Class | Finding | Evidence cited | Status | Verification |
|---|---|---|---|---|---|---|
| `AUTH-01` | auth | AX | Duplicated source of truth (6 declarations) | role/permission lists in 2 code + 4 doc homes | **FIXED** | Verified 2026-11-29: role/permission vocabulary has one code owner (`packages/auth/src/permissions.ts`); the remaining copies are frozen dated docs, not live sources. |
| `AUTH-03` | auth | OPS | Inconsistent error taxonomy / error swallowing | verify.ts:145-154, userinfo.ts:45-50 | **OPEN** | Re-scoped 2026-11-29: `packages/workers/src/auth.ts` catch blocks return null (lines ~24, ~70), so a JWKS/verify failure is indistinguishable from 'no token'; the cited verify.ts/userinfo.ts no longer exist. |
| `AUTH-04` | auth | SEC | Contract violation: throws instead of failing closed | edge-assertion.ts:134-139 | **FIXED** | Re-scoped 2026-11-29: no `throw` remains in the edge-assertion modules; invalid or missing configuration returns null and the middleware answers 401 (fail closed). |
| `BSDK-03` | browser-sdk | AX | Opt-out is modelled as an exception | index.ts:25,31,35 | **OPEN** | Re-scoped 2026-11-29: `init()` still throws on DNT/GPC (`index.ts` privacy check), so opt-out is modelled as an exception. |
| `BSDK-04` | browser-sdk | SCALE | Two unbounded client buffers, no fetch timeout | transport.ts:36,84; errors.ts:94 | **OPEN** | Re-scoped 2026-11-29: `core/transport.ts` buffers without a cap and fetches without an AbortController timeout. |
| `BSDK-05` | browser-sdk | DDD | Session identity is a mutable field read two ways | index.ts:129; replay.ts:12 | **OPEN** | Re-scoped 2026-11-29: `currentUser`/`userIdentified`/`analyticsContext` are mutable module-closure fields read both directly and through getters. |
| `BSDK-06` | browser-sdk | AX | The replay sampler owns the id the render path needs | replay.ts:21-23,164-173; proxy.ts:82-87 | **FIXED** | Re-scoped 2026-11-29: the replay module receives `sessionId` from `index.ts`; the id is no longer owned by the sampler. |
| `BSDK-07` | browser-sdk | SEC | Flag failure is indistinguishable from "no flags" | flags.ts:46,60,174-177 | **OPEN** | Re-scoped 2026-11-29: `modules/flags.ts` catches and returns empty results, so a flag failure is indistinguishable from 'no flags'. |
| `BSDK-08` | browser-sdk | AX | Module-scope state, un-restored `fetch` patch, empty `destroy()` | trace.ts:5-9,116-167 | **OPEN** | Re-scoped 2026-11-29: `modules/trace.ts` uses module-scope `let` state and patches `window.fetch` with no restore/`destroy` anywhere. |
| `CAT-03` | catalog | AX | Ambiguous ownership of the vocabulary (two truths) | 36 shadcn types rendered, unknown to the catalog | **UNVERIFIED** | — |
| `CAT-04` | catalog | AX | No registration/versioning contract | manifest-store.ts:44-63; worker.ts:58-63 | **UNVERIFIED** | — |
| `CAT-05` | catalog | SEC | Fail-open projection + convention-typed action props | filter-spec.ts:69-84; 0 overlap between two permission tables | **UNVERIFIED** | — |
| `CLI-01` | client | AX | Duplicated source of truth — the route table is the real composition root | platform-routes.ts:35 (29 entries), layout-catalogue.test.ts:6 | **UNVERIFIED** | — |
| `CLI-02` | client | AX | Ambiguous ownership of authorization metadata (route vs component) | 29 routes × 1 boolean; 21 components × 22 useAdminRouteAccess sites | **UNVERIFIED** | — |
| `CLI-04` | client | AX | Cyclic dependency `core ⇄ admin`; no data-access layer | 106 admin→core import lines (36 files) vs 12 core→admin (8 files) | **UNVERIFIED** | — |
| `CLI-05` | client | AX | Loose layering: `platform/` is both bottom layer and top; storefront ships admin | platform/registry.ts:3,10; rspack.config.mjs:117-120 | **UNVERIFIED** | — |
| `CLI-06` | client | AX | Ambiguous ownership: 7 state mechanisms, 6 truths with two writers | 19 module lets; browser-observability.ts:12 vs catalog-ui-shell.tsx:79 | **UNVERIFIED** | — |
| `CLI-07` | client | DX | The test gate cannot see this package | vitest.config.ts:7,18; 0 tests in core/, auth/, platform/ | **UNVERIFIED** | — |
| `CLI-08` | client | AX | Error containment implemented once, for one surface | 1 boundary in 291 files (editor-gate.tsx:12) | **UNVERIFIED** | — |
| `CLI-09` | client | DX | Duplicated source of truth: 170 fetch sites re-declare server payloads | 1 imported contract vs 31 hand-declared payload types; 7 of 14 sampled exist | **UNVERIFIED** | — |
| `CON-02` | contracts | AX | Duplicated source of truth survives the fix that claimed it | admin-panel-prefetch.ts:9-12 | **OPEN** | Re-scoped 2026-11-29: `packages/client/src/platform/admin-panel-prefetch.ts:9-12` declares a local `EdgeSchemaResponse` ({layout, renderAs}) that duplicates the shared contract shape. |
| `CON-03` | contracts | AX | Ambiguous ownership: routes and paths have no contract home | 2 importers vs 297 routes | **UNVERIFIED** | — |
| `DOC-02` | documents | AX | Duplicated source of truth | manifest.ts:8-14 | **FIXED** | Verified 2026-11-29: `CatalogManifestRemote` has exactly one declaration (`packages/documents/src/manifest.ts:8`); the tenant re-export was deleted in an earlier pass. |
| `DOC-03` | documents | AX | Duplicated source of truth (union re-enumerated) | schema.ts:2-14 | **FIXED** | Verified 2026-11-29: `domains/documents/schema.ts` no longer re-enumerates a document-type union; the type is text with a documented comment, and `DocumentType` lives once in `ports/common.ts`. |
| `DOC-04` | documents | SM | Duplicated code, diverged; dead code | richtext.ts:10-36 | **FIXED** | Verified 2026-11-29: `documents/richtext.ts` no longer exists (deleted as dead code in B5). |
| `EVAL-01` | eval | DDD | Boolean-blindness (a verdict is one boolean) | index.ts:159 | **PARTIAL** | Verified 2026-11-29: the gate verdict is still a single `passed: boolean`, but `@noname/eval` derives it from `CheckResult[]`, so the evidence exists behind the boolean. |
| `EVAL-03` | eval | AX | Leaky abstraction (no Observation seam) | checks/browser.ts:37 | **OPEN** | Verified 2026-11-29: no `Observation` seam in `@noname/eval`; checks call live ports (7 visits + 14 getJson) and the browser observer still `waitForTimeout(2500)`. |
| `EVAL-04` | eval | AX | Duplicated source of truth (cache identity ≠ assertion) | index.ts:49-59 | **OPEN** | Verified 2026-11-29: `checksVersionOf` hashes only `{id, defaultLevel, emits}` + config, so an edited assertion body or threshold leaves the cache key identical. |
| `EVAL-05` | eval | SCALE | Hidden cap (coverage never asserted) | checks/routes.ts:97 | **OPEN** | Verified 2026-11-29: routes are truncated by `.slice(0, maxRoutes)` with no expected-vs-measured assertion. |
| `EVAL-06` | eval | OPS | Inconsistent error taxonomy | checks/routes.ts:230-237 | **OPEN** | Verified 2026-11-29: a non-OK response maps to `fail/error` with no error kind, and a thrown fetch collapses to `status: 0`. |
| `EVAL-07` | eval | DX | Duplicated source of truth (run envelope ×4) | domains/eval/gate.ts:25 | **UNVERIFIED** | — |
| `EVAL-08` | eval | AX | God module (identity inside a measurement package) | domains/tenant-registry/provisioning/adapters/zitadel.ts:1 | **UNVERIFIED** | — |
| `EVAL-09` | eval | SEC | Convention over enforcement (cache trusts its writers) | domains/eval/api.ts:212-228 | **UNVERIFIED** | — |
| `EXT-03` | extensions | SEC/AX | Declarations without enforcement (no grant) | extensions/src/index.ts:15-21 | **OPEN** | Verified 2026-11-29: `ExtensionModule` has no permissions/grant/hostApiVersion; the capability gate is still a boolean `isExtensionInstalled`. |
| `EXT-04` | extensions | AX/DDD | Ambiguous ownership — two writers, one blob | redis-manifest-store.ts:19-29 | **OPEN** | Verified 2026-11-29: install state is one mutable JSON document written read-modify-write by two writers (documents adapter and tenant worker) with no revision/CAS. |
| `EXT-05` | extensions | AX/OPS | Lifecycle is a flag flip; no teardown | catalog-loader.ts:105-117 | **OPEN** | Verified 2026-11-29: extension lifecycle is a module-scope `wiredLifecycle` set plus a `window.addEventListener`; listeners are never removed and there is no teardown. |
| `EXT-06` | extensions | SCALE/SEC | Tenant source compiled in-process; timeout does not cancel | bundler.ts:214-228 | **OPEN** | Verified 2026-11-29: `withBuildTimeout` rejects on a timer without closing the compiler; rspack runs in-process at concurrency 2 by default. |
| `EXT-07` | extensions | SCALE/SM | Cart read-modify-write + broadcast amplification | cart.ts:209-214 | **OPEN** | Verified 2026-11-29: `saveCartItems` posts the whole client-computed array derived from a prior read with no revision; the update event has 5 dispatch sites and 2 listeners. |
| `EXT-08` | extensions | AX/SM | Three hand-rolled HTTP clients; no timeout | cart.ts:9-21 | **OPEN** | Verified 2026-11-29: cart/extension clients use raw `fetch` with no `AbortSignal`; no timeout handling exists in `packages/extensions/src`. |
| `FIX-01` | fixtures | AX | Ambiguous ownership — one payload, two manifests, two lifecycles | package.json:16-18 | **UNVERIFIED** | — |
| `LAY-01` | layout-defaults | DX/AX | No validation of defaults against the catalogue props | index.ts:50; layout-helpers.ts:14-18; manifest.ts:128 | **UNVERIFIED** | — |
| `LAY-02` | layout-defaults | DDD | Product spec carries tenant identity (brand data in a shared default) | specs.ts:43-64 vs RFC :773 | **UNVERIFIED** | — |
| `LAY-04` | layout-defaults | OPS | No update path: a published default is never re-synced | layout-defaults.ts:77-85; index.ts:57 | **UNVERIFIED** | — |
| `SEED-01` | seeding | SEC | Context boundary violated by direct table/HTTP knowledge | commerce/index.ts:698-708 | **PARTIAL** | Re-scoped 2026-11-29: seeding now writes evidence through the evidence service port, but still opens its own database connection (`createDatabase(DATABASE_URL)` in the commerce profile). |
| `SEED-02` | seeding | OPS | Hidden temporal coupling — a re-run is not a no-op | platform/index.ts:531-532 | **UNVERIFIED** | — |
| `SEED-03` | seeding | OPS | Boolean-blindness — `dryRun` is a field, not a behaviour | index.ts:13 | **OPEN** | Verified 2026-11-29: `dryRun` is a required option field that no seeding code reads (only the type, the CLI's `false`, and tests); it is a field, not a behaviour. |
| `SRV-C-03` | server-01-composition | DDD | Event as notification; no outbox | redis-fanout.ts:23-26; 17/34 void publishes | **OPEN** | Verified 2026-11-29: no outbox; 18 of 45 `eventBus.publish` calls are fire-and-forget `void`, so an event can be lost with the mutation that caused it. |
| `SRV-C-04` | server-01-composition | AX | Inappropriate intimacy (table + adapter) | 11 files: 6 adapter, 5 schema | **UNVERIFIED** | — |
| `SRV-C-05` | server-01-composition | SM | Inconsistent error taxonomy + swallowing | 123 plain Error; 160/176 silent catches | **OPEN** | Verified 2026-11-29: 197 `throw new Error(` in server src (up from 123) and 106 `catch {` blocks; the error taxonomy is still inconsistent. |
| `SRV-C-06` | server-01-composition | AX | Static global state / temporal coupling | 14 module-scope let, 9 setters | **OPEN** | Verified 2026-11-29: 44 module-scope `let` declarations in server src (up from 14); static global state has grown. |
| `SRV-ID-04` | server-02-identity-tenancy | SEC | Inappropriate intimacy — identity credential inside a content aggregate | documents/content-types/auth-provider/content.ts:73; documents/routes/conten | **OPEN** | Verified 2026-11-29: `GET /:type` gates on CONTENT_DRAFT_WRITE and returns `findByType` raw; `clientSecret` is a required document field and no redaction/secretRef exists. |
| `SRV-ID-05` | server-02-identity-tenancy | AX/DDD | Ambiguous ownership — auth is a utility library *and* adapter hub | 5 files / 11 imports; 53 importers | **OPEN** | Verified 2026-11-29: the auth barrel still re-exports the ZITADEL adapter (`auth/index.ts:58`) while importing domain ports; no identity/authorization split exists. |
| `SRV-ID-06` | server-02-identity-tenancy | DDD | Two writers for tenant lifecycle; `ready` is the default | tenant-registry/adapters/postgres.ts:53; bootstrap.ts:886-889 | **OPEN** | Verified 2026-11-29: `provisioningState: input.provisioningState ?? "ready"` and the column default are still `ready`; two routers still share one prefix. |
| `SRV-ID-07` | server-02-identity-tenancy | OPS | Purge removes the control plane and leaves the data plane serving | bootstrap.ts:566-596 vs tenant/routes/resolve.ts:21-23 | **OPEN** | Verified 2026-11-29: `purgeTenant` deletes only ZITADEL + provisioning/directory rows; documents and the Redis manifest survive and `/resolve/:slug` keeps serving the slug. |
| `SRV-ID-08` | server-02-identity-tenancy | OPS | Transaction script with no compensation envelope for an external aggregate | provisioning/service.ts:255-273; provisioning/adapters/zitadel.ts:77-84 | **OPEN** | Verified 2026-11-29: `ensureOrg` still lists up to 100 orgs and matches by name with no stored external org id, so retries re-create; retry classification is regex over error text. |
| `SRV-ID-09` | server-02-identity-tenancy | SM/SEC | Upstream IdP error text becomes the client-facing error | adapters/zitadel/client.ts:97,123; shared/error-handler.ts:8 | **OPEN** | Verified 2026-11-29: the ZITADEL client maps failures to `UnauthorizedError(body.message)` and `error-handler` renders `err.message` verbatim; no error mapping module exists. |
| `SRV-CX-02` | server-03-content-experience | AX | God module / ambiguous ownership | documents/ports.ts:355 | **PARTIAL** | Verified 2026-11-29: `documents/ports.ts` is split into per-aggregate files with a barrel (B4 slice), but `DocumentStorage` remains a 30-method repository (parked on decision for type-scoped repositories). |
| `SRV-CX-04` | server-03-content-experience | SCALE | Unbounded fan-out on a hot read path, no cache | edge/service.ts:113 | **UNVERIFIED** | — |
| `SRV-CX-06` | server-03-content-experience | SCALE | Unbounded DELETE in request handling | audiences/adapters/postgres.ts:494 | **OPEN** | Verified 2026-11-29: `cleanupExpiredExperienceDecisions` issues an unbounded `DELETE` and is called from the ledger read/write path (`audiences/service.ts:261`). |
| `SRV-CX-07` | server-03-content-experience | SCALE | N+1 (loop of awaits on the DB) | refs/resolve.ts:45 | **OPEN** | Verified 2026-11-29: `documents/refs/resolve.ts` awaits `storage.findDocumentById` per referenced id in a loop (N+1). |
| `SRV-CX-08` | server-03-content-experience | AX | Two readers for one row, one cached | shared/locale.ts:13 | **OPEN** | Verified 2026-11-29: four callers still read `storage.getTenantSettings` directly (`locale.ts:13`, `richtext-field-resolve.ts:26`, `pages.service.ts:25`, `service.ts:42`); only the fifth uses the cached service. |
| `SRV-CX-09` | server-03-content-experience | DDD | Derived state stored, not recomputable | activity receipts cleared | **OPEN** | Verified 2026-11-29: activity receipts are destroyed on completion (status processed, subject nulled, facts emptied) and no recompute/backfill path exists. |
| `SRV-CX-10` | server-03-content-experience | OPS | Durability by debounce, silent no-op | richtext-yjs-room.ts:149 | **OPEN** | Verified 2026-11-29: the richtext room silently returns when the row is missing/not-draft (`richtext-yjs-room.ts:149`); the only durable write is the 5s timer. |
| `SRV-CX-11` | server-03-content-experience | SEC | Authorization evaluated once per socket | collab/routes.ts:173 | **OPEN** | Verified 2026-11-29: the collab ticket is verified once at open with no heartbeat/expiry check and no sweep; rooms are removed only on close. |
| `SRV-CM-05` | server-04-comms-integrations | AX | God module · transaction script | service.ts:224 | **UNVERIFIED** | — |
| `SRV-CM-06` | server-04-comms-integrations | SCALE | Hidden I/O · magic default | adapters/email/resend.ts:23 | **OPEN** | Verified 2026-11-29: the Resend adapter calls `fetch` directly with no timeout/abort and derives a default sender from credentials. |
| `SRV-CM-07` | server-04-comms-integrations | SEC | Layer bypass | service.ts:596 | **OPEN** | Verified 2026-11-29: retry updates the delivery row to `queued` and then adds the queue job as two unreconciled steps (no outbox). |
| `SRV-CM-08` | server-04-comms-integrations | AX | Shared kernel by accident | service.ts:922 | **UNVERIFIED** | — |
| `SRV-CM-09` | server-04-comms-integrations | OPS | Hidden temporal coupling | schedules/service.ts:191 | **UNVERIFIED** | — |
| `SRV-EX-03` | server-05-execution | OPS | Ambiguous ownership | workflows/service.ts:179; runner.ts:595,469 | **OPEN** | Verified 2026-11-29: `runSubWorkflow` creates a run unconditionally with no (parentRunId,parentStepId) lookup, and no step-effects ledger table exists. |
| `SRV-EX-05` | server-05-execution | OPS | Event after the fact | workflows/service.ts:408-431; store.ts:147-155 | **OPEN** | Verified 2026-11-29: `cancelRun` reads without a claim and writes `cancelled`; the lease-token CAS can silently drop the write; no per-step status/abort check. |
| `SRV-EX-06` | server-05-execution | SM | Duplicated code | agent/service.ts:43 + 10 queue files; runner.ts:201,699 | **OPEN** | Verified 2026-11-29: retry is a hand-rolled loop with no delay/jitter, and BullMQ retry literals remain; no shared RetryPolicy. |
| `SRV-EX-07` | server-05-execution | SCALE | Magic number in a caller | bootstrap.ts:872; service.ts:336; schedules/worker.ts:56 | **OPEN** | Verified 2026-11-29: sweep callers pass the literal 50 while `SWEEP_BATCH = 100`; the service caps by the caller's limit, so 100 is never reached. |
| `SRV-EX-08` | server-05-execution | SEC | Leaky abstraction | mastra/tools/nango-trigger.ts:17; mastra/guards.ts:34 | **OPEN** | Verified 2026-11-29: the nango trigger tool is built without a subject and the guard reads only `denied`; the five human_approval labels gate nothing. |
| `SRV-EX-09` | server-05-execution | SCALE | Missing value object | mastra/executor.ts:122-123; routes/tasks.ts:69-101 | **OPEN** | Verified 2026-11-29: `body.prompt` reaches the service with no length bound and no per-org token/cost ceiling; the accumulator records but never enforces. |
| `SRV-EX-10` | server-05-execution | SM | Comments as deodorant | machines/engine.ts:415-477 vs ports.ts:9-20 | **OPEN** | Verified 2026-11-29: the machine actor builder emits only `{type,on}`; entry/exit and transition actions are declared and normalized but never executed or rejected. |
| `SRV-DO-04` | server-06-data-and-release | SEC | Convention over enforcement | domains/evidence/schema.ts:29 | **OPEN** | Verified 2026-11-29: `integrityHash` is declared (ports + column) and never computed; no GRANT/REVOKE roles exist, so immutability is convention-only. |
| `SRV-DO-06` | server-06-data-and-release | OPS | Configuration sprawl (three schema lists) | packages/server/drizzle.config.ts:22 | **OPEN** | Verified 2026-11-29: `drizzle.config.ts` lists 21 schema files while `src/drizzle.ts` imports 13 — two divergent lists, the third in the migration scripts. |
| `SRV-DO-07` | server-06-data-and-release | OPS | Ambiguous ownership (one journal, 18 owners) | packages/server/drizzle/0009_outstanding_jasper_sitwell.sql:1 | **OPEN** | Verified 2026-11-29: migrations still add NOT NULL columns without backfill and rebuild indexes non-concurrently; `classify` files ADD COLUMN as expand and is not in `verify`. |
| `SRV-DO-08` | server-06-data-and-release | OPS | Duplicated source of truth (DDL in app code) | domains/analytics/adapters/clickhouse.ts:73 | **OPEN** | Verified 2026-11-29: ClickHouse schema is created/altered by app code (eight idempotent ALTERs) with no SQL ledger. |
| `SRV-DO-09` | server-06-data-and-release | SCALE | Missing primitive (retention is opt-in) | shared/retention.ts:55 | **OPEN** | Verified 2026-11-29: six schedule definitions and three retention gates are hardcoded; comms_deliveries/schedule_runs/document_ops have no delete path. |
| `SRV-DO-10` | server-06-data-and-release | SCALE | Index designed per column, not per query | domains/schedules/schema.ts:50 | **OPEN** | Verified 2026-11-29: `schedule_runs` has no schedule_id index though the store filters it; several other hot indexes are missing/partial as cited. |
| `SHD-01` | shared | DDD | Shared kernel by accident: another context's vocabulary | comms-providers.ts:1-26 | **UNVERIFIED** | — |
| `SHD-02` | shared | AX | Duplicated code: the copies the helper was created to delete survive | forms-api.ts:21 | **UNVERIFIED** | — |
| `SIG-01` | signing | AX | Leaky abstraction: the package owns the signature, not the bytes | index.ts:1-27 | **UNVERIFIED** | — |
| `VER-03` | verticals | AX | Loose layering (boundary is a package, not a domain) | 6 core files; instances.ts:25 | **UNVERIFIED** | — |
| `VER-04` | verticals | AX | No composition contract (object literal + string joins) | capabilities.ts:243-311; bootstrap.ts:906 | **UNVERIFIED** | — |
| `VER-05` | verticals | DX/AX | Leaky abstraction (ports declared by the consumer) | capabilities.ts:329-345 vs provider-events.ts:35-49 | **UNVERIFIED** | — |
| `VER-06` | verticals | SM | Duplicated code already diverged (3 validators, 3 DTO copies) | capabilities.ts:561,656; order-projection.ts:257 | **UNVERIFIED** | — |
| `VER-07` | verticals | DDD | Primitive obsession (money as two bare scalars) | order-projection.ts:158; capabilities.ts:524 | **UNVERIFIED** | — |
| `WRK-04` | workers | SEC | Identity envelope has two versions, neither required | hmac.ts:27-33; assertion.ts:27-35 | **UNVERIFIED** | — |
| `WRK-05` | workers | AX | Four copies of "what this path is" | public-routes.ts:8-49 + 3 more | **UNVERIFIED** | — |
| `WRK-06` | workers | DX | Edge schema re-declared, `@noname/contracts` not imported | storefront.ts:14-17; package.json:14-22 | **UNVERIFIED** | — |
| `WRK-07` | workers | OPS | No origin-unavailable strategy; each route invents a fallback | proxy.ts:309-313; storefront.ts:104-107 | **UNVERIFIED** | — |

## S3 (54)

| ID | Package | Class | Finding | Evidence cited | Status | Verification |
|---|---|---|---|---|---|---|
| `AUTH-05` | auth | AX | Loose layering: network runtime in the policy package | fetch-with-timeout.ts:1-19 | **UNVERIFIED** | — |
| `AUTH-06` | auth | SM | Dead code / test-only seam | resolve-auth-context.ts:82-91 | **UNVERIFIED** | — |
| `AUTH-07` | auth | SEC | Ambiguous trust input (three transports, no policy) | request-token.ts:6-27 | **UNVERIFIED** | — |
| `AUTH-08` | auth | DX | Primitive obsession: consumers cannot use the vocabulary type | action-contracts.ts:13-58 | **UNVERIFIED** | — |
| `BSDK-09` | browser-sdk | AX | No version pin or embed contract | package.json:3-4; rspack.config.mjs:98 | **UNVERIFIED** | — |
| `BSDK-10` | browser-sdk | DX | 20 catch handlers, 1 test file for 15 sources | counted; analytics.test.ts only | **UNVERIFIED** | — |
| `CAT-06` | catalog | SM | Duplicated defaults (three writers, one reader) | commerce.ts:31-88 vs editor-overrides.ts:16-17 | **UNVERIFIED** | — |
| `CAT-07` | catalog | SM | Long `if` chain on a type tag (names tested outside the catalogue) | 13 branch sites in 8 files | **UNVERIFIED** | — |
| `CAT-08` | catalog | DX | Missing structural tests (the RFC's own acceptance row is absent) | layout-catalogue.test.ts:6-40; LAYOUT-CATALOGUE-RFC.md:766 | **UNVERIFIED** | — |
| `CAT-09` | catalog | AX | Dead code still claiming canonical status | client/src/catalog.ts + component-schemas.ts, 0 importers | **UNVERIFIED** | — |
| `CLI2-01` | cli | SM | Dead code / two argument parsers in one package | index.ts:76-94 | **UNVERIFIED** | — |
| `CLI2-02` | cli | AX | Inconsistent error taxonomy — seven `fetch` sites, three failure policies | eval.ts:201-217 | **UNVERIFIED** | — |
| `CLI-10` | client | AX | One admin screen mounts two independent json-render stores | admin-platform-view.tsx:71 + :43-48; admin-layout.ts:49-61 | **UNVERIFIED** | — |
| `CON-04` | contracts | AX | The shared envelope is a convention, not a contract | respond.ts:4-18 | **OPEN** | Verified 2026-11-29: the envelope is hard-coded in `shared/respond.ts`; the client re-declares `ApiErrorBody` and throws a bare `Error` on missing data; `@noname/contracts` exports no envelope schema. |
| `CON-05` | contracts | AX | `LayoutRenderAs` declared four times | edge.ts:22 vs 3 hand copies | **OPEN** | Verified 2026-11-29: the canonical edge type is hand-copied three times (client `use-app-page-loader`, `layout-defaults`, `documents/ports/layout.ts`). |
| `CON-06` | contracts | DX | Drift test asserts the schema, never the producer | service.test.ts:310 | **OPEN** | Verified 2026-11-29: edge tests parse the in-memory object directly; no JSON round-trip or strict key-set assertion exists. |
| `DOC-05` | documents | DDD | Ubiquitous-language drift (two fallback rules) | locale.ts:13-15 | **UNVERIFIED** | — |
| `EVAL-11` | eval | SM/DX | Duplicated code (CLI re-runs the worker's orchestration) | commands/eval.ts:181-232 | **UNVERIFIED** | — |
| `EXT-09` | extensions | AX/DDD | Server assets in a client package, read by path | eval/job.ts:51-53 | **UNVERIFIED** | — |
| `EXT-10` | extensions | SM | Last-writer-wins merge; silent handler override | catalog-loader.ts:60-83 | **UNVERIFIED** | — |
| `EXT-11` | extensions | SCALE/SM | Extension state has no owner or eviction | actions.ts:33-47 | **UNVERIFIED** | — |
| `EXT-12` | extensions | DX | 2,175 lines of TSX, zero tests | orders-admin.tsx:1-841 | **UNVERIFIED** | — |
| `FIX-02` | fixtures | SM | Comments as deodorant — doc comments contradict the seeded keys | email-specs.ts:52-55 | **UNVERIFIED** | — |
| `FIX-03` | fixtures | DX | Dead code — the `.` entry point exports nothing and no test covers the specs | index.ts:7 | **UNVERIFIED** | — |
| `LAY-05` | layout-defaults | AX | Package scope creep: catalogue + labels + demo fixture in one module | specs.ts:69-109; package.json:16-20 | **UNVERIFIED** | — |
| `LAY-06` | layout-defaults | SM | Duplicated layouts and duplicate label homes | 3 home specs; 88 vs 390 label keys | **UNVERIFIED** | — |
| `SEED-04` | seeding | DX | Duplicated code — bespoke drift predicates, one type unguarded | platform/index.ts:364-366 | **UNVERIFIED** | — |
| `SEED-05` | seeding | SM | Duplicated code — 11 hand-rolled find-or-create functions | platform/index.ts:195-208 | **UNVERIFIED** | — |
| `SEED-06` | seeding | AX | Configuration sprawl — demo identity re-derived per module | cli.ts:8 | **UNVERIFIED** | — |
| `SRV-C-07` | server-01-composition | AX | Cyclic dependency (shared → domains) | 7 of 42 shared/ files | **UNVERIFIED** | — |
| `SRV-C-08` | server-01-composition | AX | Shared kernel by accident | documents/ports 54 importers / 12 domains | **UNVERIFIED** | — |
| `SRV-C-09` | server-01-composition | OPS | Observability assembled per call site | 2 of 13 queues carry a trace carrier | **UNVERIFIED** | — |
| `SRV-C-10` | server-01-composition | OPS | Lifecycle split root vs. factories | 11 in-domain gates + 1 in root | **UNVERIFIED** | — |
| `SRV-C-11` | server-01-composition | SM | Late-bound seams | 2 nullable seams, 4 forward references | **UNVERIFIED** | — |
| `SRV-ID-10` | server-02-identity-tenancy | SCALE | Identity resolution has no cache; several reads are capped truncations | guards.ts:196-210; adapters/zitadel/users.ts:125; auth/service.ts:303 | **UNVERIFIED** | — |
| `SRV-ID-11` | server-02-identity-tenancy | SCALE/AX | Key-set + credential plumbing duplicated per adapter, with unequal safety | adapters/zitadel/jwks.ts:118-126 vs edge-assertion.ts:164; 3 secrets / 4 loa | **UNVERIFIED** | — |
| `SRV-CX-12` | server-03-content-experience | DX | Optional bounds → silent truncation / layer bypass | content.ts:45 | **UNVERIFIED** | — |
| `SRV-CM-10` | server-04-comms-integrations | SCALE | Duplicated source of truth (cache) | secrets/service.ts:185 | **UNVERIFIED** | — |
| `SRV-CM-11` | server-04-comms-integrations | SM | Duplicated code · long switch | adapters/email/index.ts:18 | **UNVERIFIED** | — |
| `SRV-CM-12` | server-04-comms-integrations | DDD | Context boundary violated | integrations/service.ts:367 | **UNVERIFIED** | — |
| `SRV-EX-11` | server-05-execution | SM | Divergent change | document.ts:24-36,249-275,288-330; runner.ts:383-541 | **UNVERIFIED** | — |
| `SRV-EX-12` | server-05-execution | OPS | Unbounded fan-out | workflows/api.ts:169-193; bootstrap.ts:533 | **UNVERIFIED** | — |
| `SRV-DO-11` | server-06-data-and-release | DX | Primitive obsession (unvalidated query params) | domains/analytics/query-filters.ts:7 | **UNVERIFIED** | — |
| `SRV-DO-12` | server-06-data-and-release | AX | Hidden temporal coupling (process role from env) | domains/eval/index.ts:26 | **UNVERIFIED** | — |
| `SHD-03` | shared | SM | Dead code in the public surface (2 of 12 exports unused) | store-slug.ts:42 | **UNVERIFIED** | — |
| `SHD-04` | shared | AX | Ambiguous ownership: two "shared" concepts, one name | 6 files vs 66 files | **UNVERIFIED** | — |
| `SHD-05` | shared | SM | Two functions over one concern that do not compose | store-slug.ts:48-55 | **UNVERIFIED** | — |
| `SIG-02` | signing | SEC | One lenient codec serves both key paste and signature verification | base64.ts:21-34 | **UNVERIFIED** | — |
| `SIG-03` | signing | SM | Speculative generality: 4 of 5 key-lifecycle exports have no consumer | keys.ts:12-62 | **UNVERIFIED** | — |
| `VER-08` | verticals | OPS | Event modelled as a notification after the fact | capabilities.ts:387,459; order-projection.ts:104 | **UNVERIFIED** | — |
| `VER-09` | verticals | DX | Test-only seams prove the doubles, not the machine | checkout-flow.test.ts:29-36; vitest.config.ts:18 | **UNVERIFIED** | — |
| `WRK-08` | workers | SCALE | Process-lifetime state built per request; no coalescing | auth.ts:56; jwks-cache.ts:71; proxy.ts:40-53 | **UNVERIFIED** | — |
| `WRK-09` | workers | SM | Vestigial surface after deletions | renderer.ts:1-3; public-routes.ts:55-60 | **UNVERIFIED** | — |
| `WRK-10` | workers | OPS | No request context to log against | 8 console.* sites, 0 request ids | **UNVERIFIED** | — |

## S4 (5)

| ID | Package | Class | Finding | Evidence cited | Status | Verification |
|---|---|---|---|---|---|---|
| `CLI2-03` | cli | DX | Comments as deodorant; a command that only prints | eval.ts:104-111 | **UNVERIFIED** | — |
| `DOC-06` | documents | DX | Speculative generality — a shared helper nobody shares | catalog-props.ts:5-14 | **UNVERIFIED** | — |
| `FIX-04` | fixtures | SM | Duplicated code — four copies of the same 5-element email frame | email-specs.ts:2-21 | **UNVERIFIED** | — |
| `SRV-C-12` | server-01-composition | DX | Encoding corruption | 245 of 542 files | **UNVERIFIED** | — |
| `SIG-04` | signing | DDD | Ubiquitous-language drift: three spellings of the algorithm name | "ed25519" vs "Ed25519" | **UNVERIFIED** | — |

