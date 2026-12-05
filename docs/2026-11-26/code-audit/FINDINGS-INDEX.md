> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# Findings index — all 190 findings, for tracking

> Generated from the package documents on 2026-11-26. **Analysis only; no code changed.**
> One row per finding. `Root cause` is the code used in that package document: `RC-n` points at
> [02-SYSTEMIC-ROOT-CAUSES.md](02-SYSTEMIC-ROOT-CAUSES.md); any other code (e.g. `LRC-1`, `RCX-3`,
> `RC-E2`) is defined in the package document itself, and its fix is described there.
> `Evidence` is shortened to the file:line that the document cites in full. Tick the last column as
> work lands; phase mapping is in [06 §11](06-REMEDIATION-PLAN.md).

| Sev | ID | Class | Package | Finding | Evidence | Root cause | Doc | Done |
|---|---|---|---|---|---|---|---|---|
| S1 | `AUTH-02` | SEC | auth | Fail-open default (subtractive grant) | permissions.ts:94-104 | LRC-B | [PKG-auth.md](PKG-auth.md) | [ ] |
| S1 | `BSDK-01` | SEC | browser-sdk | Redaction decided per module: raw URL in two, raw text in replay | analytics.ts:89; errors.ts:73; replay.ts:107-111 | LRC-1 | [PKG-browser-sdk.md](PKG-browser-sdk.md) | [ ] |
| S1 | `BSDK-02` | SEC | browser-sdk | 8 of 32 option leaves never consulted; consumer disables DNT | types.ts:139-186 vs index.ts | LRC-2 | [PKG-browser-sdk.md](PKG-browser-sdk.md) | [ ] |
| S1 | `CAT-01` | AX | catalog | Loose layering (layer bypass): validator not on the write path | layout-helpers.ts:14-18 vs index.ts:95-111 | LRC-2 | [PKG-catalog.md](PKG-catalog.md) | [ ] |
| S1 | `CAT-02` | AX | catalog | Duplicated source of truth: schemas do not generate types | 21 hand-written prop shapes vs 63 schemas | LRC-1 | [PKG-catalog.md](PKG-catalog.md) | [ ] |
| S1 | `CLI-03` | SEC | client | Trust boundary not stated: remote component code runs in the origin with no integrity check | catalog-loader.ts:96-97; mf-init.ts:40 vs package.json:19 | LRC-CLI-5 | [PKG-client.md](PKG-client.md) | [ ] |
| S1 | `CON-01` | AX | contracts | Leaky abstraction: the schema never runs at the boundary | api.ts:96-102 | LRC-C1 | [PKG-contracts.md](PKG-contracts.md) | [ ] |
| S1 | `DOC-01` | DDD | documents | Missing value object — no schema version | schema.ts:30-32 | RCD-1 | [PKG-documents.md](PKG-documents.md) | [ ] |
| S1 | `EVAL-02` | OPS/SCALE | eval | Missing primitive (no deadline or budget) | domains/eval/worker.ts:22-25 | RC-E2 | [PKG-eval.md](PKG-eval.md) | [ ] |
| S1 | `EVAL-10` | OPS | eval | Ambiguous ownership (a policy row is the only run history) | domains/eval/job.ts:55-62 | RC-E10 | [PKG-eval.md](PKG-eval.md) | [ ] |
| S1 | `EXT-01` | SEC/AX | extensions | Missing trust boundary (no extension host) | catalog-loader.ts:96-98 | RC-1 | [PKG-extensions.md](PKG-extensions.md) | [ ] |
| S1 | `EXT-02` | SEC | extensions | No artifact integrity (hash is a cache key) | catalog-loader.ts:43-56 | RC-1 | [PKG-extensions.md](PKG-extensions.md) | [ ] |
| S1 | `LAY-03` | SM/DX | layout-defaults | Silent data loss in `specProps` (duplicate key, last wins) | specs.ts:56 + :61; catalog-props.ts:9-14 | LRC-1 | [PKG-layout-defaults.md](PKG-layout-defaults.md) | [ ] |
| S1 | `SRV-C-01` | AX | server-01-composition | God module (root owns domain invariants) | bootstrap.ts:142-992, 30 routes, 26 domains | LRC-1 | [PKG-server-01-composition.md](PKG-server-01-composition.md) | [ ] |
| S1 | `SRV-C-02` | AX | server-01-composition | Ambiguous ownership — one event, N executions | event-bus.ts:57-62 vs sse-manager.ts:110-118 | LRC-2 | [PKG-server-01-composition.md](PKG-server-01-composition.md) | [ ] |
| S1 | `SRV-ID-01` | SEC | server-02-identity-tenancy | Missing invariant (no shared "acting org" guard) | shared/site-id.ts:16; 51 call sites; release/platform-guard.ts:25 is the onl | RC-ID-1 | [PKG-server-02-identity-tenancy.md](PKG-server-02-identity-tenancy.md) | [ ] |
| S1 | `SRV-ID-02` | SEC | server-02-identity-tenancy | Primitive obsession — tuple identity is a tenant-local slug | auth/scope/helpers.ts:20-29; auth/scope/teams.ts:57 | RC-ID-2 | [PKG-server-02-identity-tenancy.md](PKG-server-02-identity-tenancy.md) | [ ] |
| S1 | `SRV-ID-03` | SEC | server-02-identity-tenancy | Duplicated source of truth for caller identity + fail-open default | shared/org.ts:70-76; auth/guards.ts:60 | RC-ID-3 | [PKG-server-02-identity-tenancy.md](PKG-server-02-identity-tenancy.md) | [ ] |
| S1 | `SRV-CX-01` | SEC | server-03-content-experience | Configuration sprawl / fail-open default | preview/token.ts:24 | RCX-2 | [PKG-server-03-content-experience.md](PKG-server-03-content-experience.md) | [ ] |
| S1 | `SRV-CX-03` | DDD | server-03-content-experience | Anemic aggregate / invariant enforced nowhere | layouts.service.ts:82 | RCX-1 | [PKG-server-03-content-experience.md](PKG-server-03-content-experience.md) | [ ] |
| S1 | `SRV-CX-05` | SEC | server-03-content-experience | Hidden I/O in a read path (writes on GET) | flags/service.ts:90 | RCX-3 | [PKG-server-03-content-experience.md](PKG-server-03-content-experience.md) | [ ] |
| S1 | `SRV-CM-01` | SEC | server-04-comms-integrations | Fail-open trust boundary | sendgrid-webhook.ts:87 | No "verifier is mandatory" property on the webhook port | [PKG-server-04-comms-integrations.md](PKG-server-04-comms-integrations.md) | [ ] |
| S1 | `SRV-CM-02` | DDD | server-04-comms-integrations | Primitive obsession · ambiguous ownership | adapters/postgres.ts:34 | No Delivery aggregate; status is a bare text column with 10 free-form writers | [PKG-server-04-comms-integrations.md](PKG-server-04-comms-integrations.md) | [ ] |
| S1 | `SRV-CM-03` | OPS | server-04-comms-integrations | Hidden temporal coupling | outbound.ts:178 | Row insert + queue.add as two unreconciled steps (no outbox/relay) | [PKG-server-04-comms-integrations.md](PKG-server-04-comms-integrations.md) | [ ] |
| S1 | `SRV-CM-04` | SM | server-04-comms-integrations | Duplicated code · inconsistent semantics | sendgrid-webhook.ts:98 | The shared webhook port normalizes *shape* but not *delivery semantics* | [PKG-server-04-comms-integrations.md](PKG-server-04-comms-integrations.md) | [ ] |
| S1 | `SRV-EX-01` | AX | server-05-execution | Duplicated source of truth | workflows/ports.ts:32; machines/ports.ts:27; agent/ports.ts:25; capabilities | RC-EX-1 | [PKG-server-05-execution.md](PKG-server-05-execution.md) | [ ] |
| S1 | `SRV-EX-02` | AX | server-05-execution | Long `switch` on a type tag | agent/composite-executor.ts:10-15; legacy-executor.ts:51; bootstrap.ts:497 | RC-EX-1 | [PKG-server-05-execution.md](PKG-server-05-execution.md) | [ ] |
| S1 | `SRV-EX-04` | OPS | server-05-execution | Hidden temporal coupling | workflows/service.ts:107-117,354-361 | RC-EX-2 | [PKG-server-05-execution.md](PKG-server-05-execution.md) | [ ] |
| S1 | `SRV-DO-01` | SCALE | server-06-data-and-release | Invariant enforced in the adapter / hidden I/O | domains/audiences/service.ts:261 | RC-D1 | [PKG-server-06-data-and-release.md](PKG-server-06-data-and-release.md) | [ ] |
| S1 | `SRV-DO-02` | AX | server-06-data-and-release | Leaky abstraction / hidden temporal coupling | domains/edge/service.ts:259 | RC-D2 | [PKG-server-06-data-and-release.md](PKG-server-06-data-and-release.md) | [ ] |
| S1 | `SRV-DO-03` | OPS | server-06-data-and-release | Dead code (verifier never called) | domains/evidence/chain.ts:89 | RC-D3 | [PKG-server-06-data-and-release.md](PKG-server-06-data-and-release.md) | [ ] |
| S1 | `SRV-DO-05` | SEC | server-06-data-and-release | Dead declaration (capability never checked) | domains/reports/datasets.ts:30 | RC-D4 | [PKG-server-06-data-and-release.md](PKG-server-06-data-and-release.md) | [ ] |
| S1 | `VER-01` | DDD/AX | verticals | Duplicated source of truth (order lifecycle) | capabilities.ts:615 vs cart.json:33-42 | LRC-1 | [PKG-verticals.md](PKG-verticals.md) | [ ] |
| S1 | `VER-02` | AX/OPS | verticals | Hidden temporal coupling (irreversible effect before commit) | capabilities.ts:1091-1119 | LRC-2 | [PKG-verticals.md](PKG-verticals.md) | [ ] |
| S1 | `WRK-01` | SEC | workers | Secret in history, never rotated | docs/2026-07-13/AUTH.md:72,81,112; git show 147b900:packages/workers/.dev.va | LRC-1 | [PKG-workers.md](PKG-workers.md) | [ ] |
| S1 | `WRK-02` | SEC | workers | Trust ordering: caller picks the signed org | resolve-proxy-org.ts:13-24; proxy.ts:179,194 | LRC-2 | [PKG-workers.md](PKG-workers.md) | [ ] |
| S1 | `WRK-03` | SCALE | workers | Cache key is attacker-controlled request text | storefront.ts:24; cache.ts:6,39-41 | LRC-3 | [PKG-workers.md](PKG-workers.md) | [ ] |
| S2 | `AUTH-01` | AX | auth | Duplicated source of truth (6 declarations) | role/permission lists in 2 code + 4 doc homes | LRC-A | [PKG-auth.md](PKG-auth.md) | [ ] |
| S2 | `AUTH-03` | OPS | auth | Inconsistent error taxonomy / error swallowing | verify.ts:145-154, userinfo.ts:45-50 | LRC-C | [PKG-auth.md](PKG-auth.md) | [ ] |
| S2 | `AUTH-04` | SEC | auth | Contract violation: throws instead of failing closed | edge-assertion.ts:134-139 | LRC-D | [PKG-auth.md](PKG-auth.md) | [ ] |
| S2 | `BSDK-03` | AX | browser-sdk | Opt-out is modelled as an exception | index.ts:25,31,35 | LRC-3 | [PKG-browser-sdk.md](PKG-browser-sdk.md) | [ ] |
| S2 | `BSDK-04` | SCALE | browser-sdk | Two unbounded client buffers, no fetch timeout | transport.ts:36,84; errors.ts:94 | LRC-4 | [PKG-browser-sdk.md](PKG-browser-sdk.md) | [ ] |
| S2 | `BSDK-05` | DDD | browser-sdk | Session identity is a mutable field read two ways | index.ts:129; replay.ts:12 | LRC-5 | [PKG-browser-sdk.md](PKG-browser-sdk.md) | [ ] |
| S2 | `BSDK-06` | AX | browser-sdk | The replay sampler owns the id the render path needs | replay.ts:21-23,164-173; proxy.ts:82-87 | LRC-6 | [PKG-browser-sdk.md](PKG-browser-sdk.md) | [ ] |
| S2 | `BSDK-07` | SEC | browser-sdk | Flag failure is indistinguishable from "no flags" | flags.ts:46,60,174-177 | LRC-7 | [PKG-browser-sdk.md](PKG-browser-sdk.md) | [ ] |
| S2 | `BSDK-08` | AX | browser-sdk | Module-scope state, un-restored `fetch` patch, empty `destroy()` | trace.ts:5-9,116-167 | LRC-8 | [PKG-browser-sdk.md](PKG-browser-sdk.md) | [ ] |
| S2 | `CAT-03` | AX | catalog | Ambiguous ownership of the vocabulary (two truths) | 36 shadcn types rendered, unknown to the catalog | LRC-3 | [PKG-catalog.md](PKG-catalog.md) | [ ] |
| S2 | `CAT-04` | AX | catalog | No registration/versioning contract | manifest-store.ts:44-63; worker.ts:58-63 | LRC-4 | [PKG-catalog.md](PKG-catalog.md) | [ ] |
| S2 | `CAT-05` | SEC | catalog | Fail-open projection + convention-typed action props | filter-spec.ts:69-84; 0 overlap between two permission tables | LRC-5 | [PKG-catalog.md](PKG-catalog.md) | [ ] |
| S2 | `CLI-01` | AX | client | Duplicated source of truth — the route table is the real composition root | platform-routes.ts:35 (29 entries), layout-catalogue.test.ts:6 | LRC-CLI-1 | [PKG-client.md](PKG-client.md) | [ ] |
| S2 | `CLI-02` | AX | client | Ambiguous ownership of authorization metadata (route vs component) | 29 routes × 1 boolean; 21 components × 22 useAdminRouteAccess sites | LRC-CLI-1 | [PKG-client.md](PKG-client.md) | [ ] |
| S2 | `CLI-04` | AX | client | Cyclic dependency `core ⇄ admin`; no data-access layer | 106 admin→core import lines (36 files) vs 12 core→admin (8 files) | LRC-CLI-2 | [PKG-client.md](PKG-client.md) | [ ] |
| S2 | `CLI-05` | AX | client | Loose layering: `platform/` is both bottom layer and top; storefront ships admin | platform/registry.ts:3,10; rspack.config.mjs:117-120 | LRC-CLI-3 | [PKG-client.md](PKG-client.md) | [ ] |
| S2 | `CLI-06` | AX | client | Ambiguous ownership: 7 state mechanisms, 6 truths with two writers | 19 module lets; browser-observability.ts:12 vs catalog-ui-shell.tsx:79 | LRC-CLI-4 | [PKG-client.md](PKG-client.md) | [ ] |
| S2 | `CLI-07` | DX | client | The test gate cannot see this package | vitest.config.ts:7,18; 0 tests in core/, auth/, platform/ | LRC-CLI-3 | [PKG-client.md](PKG-client.md) | [ ] |
| S2 | `CLI-08` | AX | client | Error containment implemented once, for one surface | 1 boundary in 291 files (editor-gate.tsx:12) | LRC-CLI-6 | [PKG-client.md](PKG-client.md) | [ ] |
| S2 | `CLI-09` | DX | client | Duplicated source of truth: 170 fetch sites re-declare server payloads | 1 imported contract vs 31 hand-declared payload types; 7 of 14 sampled exist | LRC-CLI-2 | [PKG-client.md](PKG-client.md) | [ ] |
| S2 | `CON-02` | AX | contracts | Duplicated source of truth survives the fix that claimed it | admin-panel-prefetch.ts:9-12 | LRC-C2 | [PKG-contracts.md](PKG-contracts.md) | [ ] |
| S2 | `CON-03` | AX | contracts | Ambiguous ownership: routes and paths have no contract home | 2 importers vs 297 routes | LRC-C3 | [PKG-contracts.md](PKG-contracts.md) | [ ] |
| S2 | `DOC-02` | AX | documents | Duplicated source of truth | manifest.ts:8-14 | RCD-2 | [PKG-documents.md](PKG-documents.md) | [ ] |
| S2 | `DOC-03` | AX | documents | Duplicated source of truth (union re-enumerated) | schema.ts:2-14 | RCD-3 | [PKG-documents.md](PKG-documents.md) | [ ] |
| S2 | `DOC-04` | SM | documents | Duplicated code, diverged; dead code | richtext.ts:10-36 | RCD-4 | [PKG-documents.md](PKG-documents.md) | [ ] |
| S2 | `EVAL-01` | DDD | eval | Boolean-blindness (a verdict is one boolean) | index.ts:159 | RC-E1 | [PKG-eval.md](PKG-eval.md) | [ ] |
| S2 | `EVAL-03` | AX | eval | Leaky abstraction (no Observation seam) | checks/browser.ts:37 | RC-E3 | [PKG-eval.md](PKG-eval.md) | [ ] |
| S2 | `EVAL-04` | AX | eval | Duplicated source of truth (cache identity ≠ assertion) | index.ts:49-59 | RC-E4 | [PKG-eval.md](PKG-eval.md) | [ ] |
| S2 | `EVAL-05` | SCALE | eval | Hidden cap (coverage never asserted) | checks/routes.ts:97 | RC-E5 | [PKG-eval.md](PKG-eval.md) | [ ] |
| S2 | `EVAL-06` | OPS | eval | Inconsistent error taxonomy | checks/routes.ts:230-237 | RC-E6 | [PKG-eval.md](PKG-eval.md) | [ ] |
| S2 | `EVAL-07` | DX | eval | Duplicated source of truth (run envelope ×4) | domains/eval/gate.ts:25 | RC-E7 | [PKG-eval.md](PKG-eval.md) | [ ] |
| S2 | `EVAL-08` | AX | eval | God module (identity inside a measurement package) | domains/tenant-registry/provisioning/adapters/zitadel.ts:1 | RC-E8 | [PKG-eval.md](PKG-eval.md) | [ ] |
| S2 | `EVAL-09` | SEC | eval | Convention over enforcement (cache trusts its writers) | domains/eval/api.ts:212-228 | RC-E9 | [PKG-eval.md](PKG-eval.md) | [ ] |
| S2 | `EXT-03` | SEC/AX | extensions | Declarations without enforcement (no grant) | extensions/src/index.ts:15-21 | RC-1 | [PKG-extensions.md](PKG-extensions.md) | [ ] |
| S2 | `EXT-04` | AX/DDD | extensions | Ambiguous ownership — two writers, one blob | redis-manifest-store.ts:19-29 | RC-4 | [PKG-extensions.md](PKG-extensions.md) | [ ] |
| S2 | `EXT-05` | AX/OPS | extensions | Lifecycle is a flag flip; no teardown | catalog-loader.ts:105-117 | RC-4 | [PKG-extensions.md](PKG-extensions.md) | [ ] |
| S2 | `EXT-06` | SCALE/SEC | extensions | Tenant source compiled in-process; timeout does not cancel | bundler.ts:214-228 | RC-7 | [PKG-extensions.md](PKG-extensions.md) | [ ] |
| S2 | `EXT-07` | SCALE/SM | extensions | Cart read-modify-write + broadcast amplification | cart.ts:209-214 | RC-6 | [PKG-extensions.md](PKG-extensions.md) | [ ] |
| S2 | `EXT-08` | AX/SM | extensions | Three hand-rolled HTTP clients; no timeout | cart.ts:9-21 | RC-5 | [PKG-extensions.md](PKG-extensions.md) | [ ] |
| S2 | `FIX-01` | AX | fixtures | Ambiguous ownership — one payload, two manifests, two lifecycles | package.json:16-18 | RCF-1 | [PKG-fixtures.md](PKG-fixtures.md) | [ ] |
| S2 | `LAY-01` | DX/AX | layout-defaults | No validation of defaults against the catalogue props | index.ts:50; layout-helpers.ts:14-18; manifest.ts:128 | LRC-1 | [PKG-layout-defaults.md](PKG-layout-defaults.md) | [ ] |
| S2 | `LAY-02` | DDD | layout-defaults | Product spec carries tenant identity (brand data in a shared default) | specs.ts:43-64 vs RFC :773 | LRC-2 | [PKG-layout-defaults.md](PKG-layout-defaults.md) | [ ] |
| S2 | `LAY-04` | OPS | layout-defaults | No update path: a published default is never re-synced | layout-defaults.ts:77-85; index.ts:57 | LRC-3 | [PKG-layout-defaults.md](PKG-layout-defaults.md) | [ ] |
| S2 | `SEED-01` | SEC | seeding | Context boundary violated by direct table/HTTP knowledge | commerce/index.ts:698-708 | RSS-1 | [PKG-seeding.md](PKG-seeding.md) | [ ] |
| S2 | `SEED-02` | OPS | seeding | Hidden temporal coupling — a re-run is not a no-op | platform/index.ts:531-532 | RSS-2 | [PKG-seeding.md](PKG-seeding.md) | [ ] |
| S2 | `SEED-03` | OPS | seeding | Boolean-blindness — `dryRun` is a field, not a behaviour | index.ts:13 | RSS-3 | [PKG-seeding.md](PKG-seeding.md) | [ ] |
| S2 | `SRV-C-03` | DDD | server-01-composition | Event as notification; no outbox | redis-fanout.ts:23-26; 17/34 void publishes | LRC-3 | [PKG-server-01-composition.md](PKG-server-01-composition.md) | [ ] |
| S2 | `SRV-C-04` | AX | server-01-composition | Inappropriate intimacy (table + adapter) | 11 files: 6 adapter, 5 schema | LRC-4 | [PKG-server-01-composition.md](PKG-server-01-composition.md) | [ ] |
| S2 | `SRV-C-05` | SM | server-01-composition | Inconsistent error taxonomy + swallowing | 123 plain Error; 160/176 silent catches | LRC-5 | [PKG-server-01-composition.md](PKG-server-01-composition.md) | [ ] |
| S2 | `SRV-C-06` | AX | server-01-composition | Static global state / temporal coupling | 14 module-scope let, 9 setters | LRC-6 | [PKG-server-01-composition.md](PKG-server-01-composition.md) | [ ] |
| S2 | `SRV-ID-04` | SEC | server-02-identity-tenancy | Inappropriate intimacy — identity credential inside a content aggregate | documents/content-types/auth-provider/content.ts:73; documents/routes/conten | RC-ID-4 | [PKG-server-02-identity-tenancy.md](PKG-server-02-identity-tenancy.md) | [ ] |
| S2 | `SRV-ID-05` | AX/DDD | server-02-identity-tenancy | Ambiguous ownership — auth is a utility library *and* adapter hub | 5 files / 11 imports; 53 importers | RC-ID-5 | [PKG-server-02-identity-tenancy.md](PKG-server-02-identity-tenancy.md) | [ ] |
| S2 | `SRV-ID-06` | DDD | server-02-identity-tenancy | Two writers for tenant lifecycle; `ready` is the default | tenant-registry/adapters/postgres.ts:53; bootstrap.ts:886-889 | RC-ID-6 | [PKG-server-02-identity-tenancy.md](PKG-server-02-identity-tenancy.md) | [ ] |
| S2 | `SRV-ID-07` | OPS | server-02-identity-tenancy | Purge removes the control plane and leaves the data plane serving | bootstrap.ts:566-596 vs tenant/routes/resolve.ts:21-23 | RC-ID-7 | [PKG-server-02-identity-tenancy.md](PKG-server-02-identity-tenancy.md) | [ ] |
| S2 | `SRV-ID-08` | OPS | server-02-identity-tenancy | Transaction script with no compensation envelope for an external aggregate | provisioning/service.ts:255-273; provisioning/adapters/zitadel.ts:77-84 | RC-ID-8 | [PKG-server-02-identity-tenancy.md](PKG-server-02-identity-tenancy.md) | [ ] |
| S2 | `SRV-ID-09` | SM/SEC | server-02-identity-tenancy | Upstream IdP error text becomes the client-facing error | adapters/zitadel/client.ts:97,123; shared/error-handler.ts:8 | RC-ID-9 | [PKG-server-02-identity-tenancy.md](PKG-server-02-identity-tenancy.md) | [ ] |
| S2 | `SRV-CX-02` | AX | server-03-content-experience | God module / ambiguous ownership | documents/ports.ts:355 | RCX-1 | [PKG-server-03-content-experience.md](PKG-server-03-content-experience.md) | [ ] |
| S2 | `SRV-CX-04` | SCALE | server-03-content-experience | Unbounded fan-out on a hot read path, no cache | edge/service.ts:113 | RCX-3 | [PKG-server-03-content-experience.md](PKG-server-03-content-experience.md) | [ ] |
| S2 | `SRV-CX-06` | SCALE | server-03-content-experience | Unbounded DELETE in request handling | audiences/adapters/postgres.ts:494 | RCX-6 | [PKG-server-03-content-experience.md](PKG-server-03-content-experience.md) | [ ] |
| S2 | `SRV-CX-07` | SCALE | server-03-content-experience | N+1 (loop of awaits on the DB) | refs/resolve.ts:45 | RCX-4 | [PKG-server-03-content-experience.md](PKG-server-03-content-experience.md) | [ ] |
| S2 | `SRV-CX-08` | AX | server-03-content-experience | Two readers for one row, one cached | shared/locale.ts:13 | RCX-5 | [PKG-server-03-content-experience.md](PKG-server-03-content-experience.md) | [ ] |
| S2 | `SRV-CX-09` | DDD | server-03-content-experience | Derived state stored, not recomputable | activity receipts cleared | RCX-6 | [PKG-server-03-content-experience.md](PKG-server-03-content-experience.md) | [ ] |
| S2 | `SRV-CX-10` | OPS | server-03-content-experience | Durability by debounce, silent no-op | richtext-yjs-room.ts:149 | RCX-6 | [PKG-server-03-content-experience.md](PKG-server-03-content-experience.md) | [ ] |
| S2 | `SRV-CX-11` | SEC | server-03-content-experience | Authorization evaluated once per socket | collab/routes.ts:173 | RCX-7 | [PKG-server-03-content-experience.md](PKG-server-03-content-experience.md) | [ ] |
| S2 | `SRV-CM-05` | AX | server-04-comms-integrations | God module · transaction script | service.ts:224 | No Message/Delivery/Consent/Template aggregate split; one 27-method service | [PKG-server-04-comms-integrations.md](PKG-server-04-comms-integrations.md) | [ ] |
| S2 | `SRV-CM-06` | SCALE | server-04-comms-integrations | Hidden I/O · magic default | adapters/email/resend.ts:23 | Provider calls have no timeout and no idempotency key, under a 30 s job lock | [PKG-server-04-comms-integrations.md](PKG-server-04-comms-integrations.md) | [ ] |
| S2 | `SRV-CM-07` | SEC | server-04-comms-integrations | Layer bypass | service.ts:596 | Consent is evaluated at *enqueue* time, never at *send* time | [PKG-server-04-comms-integrations.md](PKG-server-04-comms-integrations.md) | [ ] |
| S2 | `SRV-CM-08` | AX | server-04-comms-integrations | Shared kernel by accident | service.ts:922 | One narrow config writer, N ad-hoc cast readers | [PKG-server-04-comms-integrations.md](PKG-server-04-comms-integrations.md) | [ ] |
| S2 | `SRV-CM-09` | OPS | server-04-comms-integrations | Hidden temporal coupling | schedules/service.ts:191 | No run lease/overlap guard; dry-run default silently parks comms | [PKG-server-04-comms-integrations.md](PKG-server-04-comms-integrations.md) | [ ] |
| S2 | `SRV-EX-03` | OPS | server-05-execution | Ambiguous ownership | workflows/service.ts:179; runner.ts:595,469 | RC-EX-2 | [PKG-server-05-execution.md](PKG-server-05-execution.md) | [ ] |
| S2 | `SRV-EX-05` | OPS | server-05-execution | Event after the fact | workflows/service.ts:408-431; store.ts:147-155 | RC-EX-2 | [PKG-server-05-execution.md](PKG-server-05-execution.md) | [ ] |
| S2 | `SRV-EX-06` | SM | server-05-execution | Duplicated code | agent/service.ts:43 + 10 queue files; runner.ts:201,699 | RC-EX-3 | [PKG-server-05-execution.md](PKG-server-05-execution.md) | [ ] |
| S2 | `SRV-EX-07` | SCALE | server-05-execution | Magic number in a caller | bootstrap.ts:872; service.ts:336; schedules/worker.ts:56 | RC-EX-3 | [PKG-server-05-execution.md](PKG-server-05-execution.md) | [ ] |
| S2 | `SRV-EX-08` | SEC | server-05-execution | Leaky abstraction | mastra/tools/nango-trigger.ts:17; mastra/guards.ts:34 | RC-EX-4 | [PKG-server-05-execution.md](PKG-server-05-execution.md) | [ ] |
| S2 | `SRV-EX-09` | SCALE | server-05-execution | Missing value object | mastra/executor.ts:122-123; routes/tasks.ts:69-101 | RC-EX-4 | [PKG-server-05-execution.md](PKG-server-05-execution.md) | [ ] |
| S2 | `SRV-EX-10` | SM | server-05-execution | Comments as deodorant | machines/engine.ts:415-477 vs ports.ts:9-20 | RC-EX-5 | [PKG-server-05-execution.md](PKG-server-05-execution.md) | [ ] |
| S2 | `SRV-DO-04` | SEC | server-06-data-and-release | Convention over enforcement | domains/evidence/schema.ts:29 | RC-D3 | [PKG-server-06-data-and-release.md](PKG-server-06-data-and-release.md) | [ ] |
| S2 | `SRV-DO-06` | OPS | server-06-data-and-release | Configuration sprawl (three schema lists) | packages/server/drizzle.config.ts:22 | RC-D5 | [PKG-server-06-data-and-release.md](PKG-server-06-data-and-release.md) | [ ] |
| S2 | `SRV-DO-07` | OPS | server-06-data-and-release | Ambiguous ownership (one journal, 18 owners) | packages/server/drizzle/0009_outstanding_jasper_sitwell.sql:1 | RC-D5 | [PKG-server-06-data-and-release.md](PKG-server-06-data-and-release.md) | [ ] |
| S2 | `SRV-DO-08` | OPS | server-06-data-and-release | Duplicated source of truth (DDL in app code) | domains/analytics/adapters/clickhouse.ts:73 | RC-D6 | [PKG-server-06-data-and-release.md](PKG-server-06-data-and-release.md) | [ ] |
| S2 | `SRV-DO-09` | SCALE | server-06-data-and-release | Missing primitive (retention is opt-in) | shared/retention.ts:55 | RC-D1 | [PKG-server-06-data-and-release.md](PKG-server-06-data-and-release.md) | [ ] |
| S2 | `SRV-DO-10` | SCALE | server-06-data-and-release | Index designed per column, not per query | domains/schedules/schema.ts:50 | RC-D5 | [PKG-server-06-data-and-release.md](PKG-server-06-data-and-release.md) | [ ] |
| S2 | `SHD-01` | DDD | shared | Shared kernel by accident: another context's vocabulary | comms-providers.ts:1-26 | LRC-S1 | [PKG-shared.md](PKG-shared.md) | [ ] |
| S2 | `SHD-02` | AX | shared | Duplicated code: the copies the helper was created to delete survive | forms-api.ts:21 | LRC-S2 | [PKG-shared.md](PKG-shared.md) | [ ] |
| S2 | `SIG-01` | AX | signing | Leaky abstraction: the package owns the signature, not the bytes | index.ts:1-27 | LRC-G1 | [PKG-signing.md](PKG-signing.md) | [ ] |
| S2 | `VER-03` | AX | verticals | Loose layering (boundary is a package, not a domain) | 6 core files; instances.ts:25 | LRC-3 | [PKG-verticals.md](PKG-verticals.md) | [ ] |
| S2 | `VER-04` | AX | verticals | No composition contract (object literal + string joins) | capabilities.ts:243-311; bootstrap.ts:906 | LRC-3 | [PKG-verticals.md](PKG-verticals.md) | [ ] |
| S2 | `VER-05` | DX/AX | verticals | Leaky abstraction (ports declared by the consumer) | capabilities.ts:329-345 vs provider-events.ts:35-49 | LRC-4 | [PKG-verticals.md](PKG-verticals.md) | [ ] |
| S2 | `VER-06` | SM | verticals | Duplicated code already diverged (3 validators, 3 DTO copies) | capabilities.ts:561,656; order-projection.ts:257 | LRC-4 | [PKG-verticals.md](PKG-verticals.md) | [ ] |
| S2 | `VER-07` | DDD | verticals | Primitive obsession (money as two bare scalars) | order-projection.ts:158; capabilities.ts:524 | LRC-5 | [PKG-verticals.md](PKG-verticals.md) | [ ] |
| S2 | `WRK-04` | SEC | workers | Identity envelope has two versions, neither required | hmac.ts:27-33; assertion.ts:27-35 | LRC-4 | [PKG-workers.md](PKG-workers.md) | [ ] |
| S2 | `WRK-05` | AX | workers | Four copies of "what this path is" | public-routes.ts:8-49 + 3 more | LRC-5 | [PKG-workers.md](PKG-workers.md) | [ ] |
| S2 | `WRK-06` | DX | workers | Edge schema re-declared, `@noname/contracts` not imported | storefront.ts:14-17; package.json:14-22 | LRC-6 | [PKG-workers.md](PKG-workers.md) | [ ] |
| S2 | `WRK-07` | OPS | workers | No origin-unavailable strategy; each route invents a fallback | proxy.ts:309-313; storefront.ts:104-107 | LRC-7 | [PKG-workers.md](PKG-workers.md) | [ ] |
| S3 | `AUTH-05` | AX | auth | Loose layering: network runtime in the policy package | fetch-with-timeout.ts:1-19 | LRC-E | [PKG-auth.md](PKG-auth.md) | [ ] |
| S3 | `AUTH-06` | SM | auth | Dead code / test-only seam | resolve-auth-context.ts:82-91 | LRC-F | [PKG-auth.md](PKG-auth.md) | [ ] |
| S3 | `AUTH-07` | SEC | auth | Ambiguous trust input (three transports, no policy) | request-token.ts:6-27 | LRC-G | [PKG-auth.md](PKG-auth.md) | [ ] |
| S3 | `AUTH-08` | DX | auth | Primitive obsession: consumers cannot use the vocabulary type | action-contracts.ts:13-58 | LRC-H | [PKG-auth.md](PKG-auth.md) | [ ] |
| S3 | `BSDK-09` | AX | browser-sdk | No version pin or embed contract | package.json:3-4; rspack.config.mjs:98 | LRC-9 | [PKG-browser-sdk.md](PKG-browser-sdk.md) | [ ] |
| S3 | `BSDK-10` | DX | browser-sdk | 20 catch handlers, 1 test file for 15 sources | counted; analytics.test.ts only | LRC-10 | [PKG-browser-sdk.md](PKG-browser-sdk.md) | [ ] |
| S3 | `CAT-06` | SM | catalog | Duplicated defaults (three writers, one reader) | commerce.ts:31-88 vs editor-overrides.ts:16-17 | LRC-1 | [PKG-catalog.md](PKG-catalog.md) | [ ] |
| S3 | `CAT-07` | SM | catalog | Long `if` chain on a type tag (names tested outside the catalogue) | 13 branch sites in 8 files | LRC-5 | [PKG-catalog.md](PKG-catalog.md) | [ ] |
| S3 | `CAT-08` | DX | catalog | Missing structural tests (the RFC's own acceptance row is absent) | layout-catalogue.test.ts:6-40; LAYOUT-CATALOGUE-RFC.md:766 | LRC-2 | [PKG-catalog.md](PKG-catalog.md) | [ ] |
| S3 | `CAT-09` | AX | catalog | Dead code still claiming canonical status | client/src/catalog.ts + component-schemas.ts, 0 importers | LRC-4 | [PKG-catalog.md](PKG-catalog.md) | [ ] |
| S3 | `CLI2-01` | SM | cli | Dead code / two argument parsers in one package | index.ts:76-94 | RCC-1 | [PKG-cli.md](PKG-cli.md) | [ ] |
| S3 | `CLI2-02` | AX | cli | Inconsistent error taxonomy — seven `fetch` sites, three failure policies | eval.ts:201-217 | RCC-2 | [PKG-cli.md](PKG-cli.md) | [ ] |
| S3 | `CLI-10` | AX | client | One admin screen mounts two independent json-render stores | admin-platform-view.tsx:71 + :43-48; admin-layout.ts:49-61 | LRC-CLI-6 | [PKG-client.md](PKG-client.md) | [ ] |
| S3 | `CON-04` | AX | contracts | The shared envelope is a convention, not a contract | respond.ts:4-18 | LRC-C4 | [PKG-contracts.md](PKG-contracts.md) | [ ] |
| S3 | `CON-05` | AX | contracts | `LayoutRenderAs` declared four times | edge.ts:22 vs 3 hand copies | LRC-C5 | [PKG-contracts.md](PKG-contracts.md) | [ ] |
| S3 | `CON-06` | DX | contracts | Drift test asserts the schema, never the producer | service.test.ts:310 | LRC-C6 | [PKG-contracts.md](PKG-contracts.md) | [ ] |
| S3 | `DOC-05` | DDD | documents | Ubiquitous-language drift (two fallback rules) | locale.ts:13-15 | RCD-5 | [PKG-documents.md](PKG-documents.md) | [ ] |
| S3 | `EVAL-11` | SM/DX | eval | Duplicated code (CLI re-runs the worker's orchestration) | commands/eval.ts:181-232 | RC-E11 | [PKG-eval.md](PKG-eval.md) | [ ] |
| S3 | `EXT-09` | AX/DDD | extensions | Server assets in a client package, read by path | eval/job.ts:51-53 | RC-8 | [PKG-extensions.md](PKG-extensions.md) | [ ] |
| S3 | `EXT-10` | SM | extensions | Last-writer-wins merge; silent handler override | catalog-loader.ts:60-83 | RC-9 | [PKG-extensions.md](PKG-extensions.md) | [ ] |
| S3 | `EXT-11` | SCALE/SM | extensions | Extension state has no owner or eviction | actions.ts:33-47 | RC-6 | [PKG-extensions.md](PKG-extensions.md) | [ ] |
| S3 | `EXT-12` | DX | extensions | 2,175 lines of TSX, zero tests | orders-admin.tsx:1-841 | RC-10 | [PKG-extensions.md](PKG-extensions.md) | [ ] |
| S3 | `FIX-02` | SM | fixtures | Comments as deodorant — doc comments contradict the seeded keys | email-specs.ts:52-55 | RCF-2 | [PKG-fixtures.md](PKG-fixtures.md) | [ ] |
| S3 | `FIX-03` | DX | fixtures | Dead code — the `.` entry point exports nothing and no test covers the specs | index.ts:7 | RCF-3 | [PKG-fixtures.md](PKG-fixtures.md) | [ ] |
| S3 | `LAY-05` | AX | layout-defaults | Package scope creep: catalogue + labels + demo fixture in one module | specs.ts:69-109; package.json:16-20 | LRC-4 | [PKG-layout-defaults.md](PKG-layout-defaults.md) | [ ] |
| S3 | `LAY-06` | SM | layout-defaults | Duplicated layouts and duplicate label homes | 3 home specs; 88 vs 390 label keys | LRC-4 | [PKG-layout-defaults.md](PKG-layout-defaults.md) | [ ] |
| S3 | `SEED-04` | DX | seeding | Duplicated code — bespoke drift predicates, one type unguarded | platform/index.ts:364-366 | RSS-4 | [PKG-seeding.md](PKG-seeding.md) | [ ] |
| S3 | `SEED-05` | SM | seeding | Duplicated code — 11 hand-rolled find-or-create functions | platform/index.ts:195-208 | RSS-5 | [PKG-seeding.md](PKG-seeding.md) | [ ] |
| S3 | `SEED-06` | AX | seeding | Configuration sprawl — demo identity re-derived per module | cli.ts:8 | RSS-6 | [PKG-seeding.md](PKG-seeding.md) | [ ] |
| S3 | `SRV-C-07` | AX | server-01-composition | Cyclic dependency (shared → domains) | 7 of 42 shared/ files | LRC-1 | [PKG-server-01-composition.md](PKG-server-01-composition.md) | [ ] |
| S3 | `SRV-C-08` | AX | server-01-composition | Shared kernel by accident | documents/ports 54 importers / 12 domains | LRC-1 | [PKG-server-01-composition.md](PKG-server-01-composition.md) | [ ] |
| S3 | `SRV-C-09` | OPS | server-01-composition | Observability assembled per call site | 2 of 13 queues carry a trace carrier | LRC-6 | [PKG-server-01-composition.md](PKG-server-01-composition.md) | [ ] |
| S3 | `SRV-C-10` | OPS | server-01-composition | Lifecycle split root vs. factories | 11 in-domain gates + 1 in root | LRC-1 | [PKG-server-01-composition.md](PKG-server-01-composition.md) | [ ] |
| S3 | `SRV-C-11` | SM | server-01-composition | Late-bound seams | 2 nullable seams, 4 forward references | LRC-1 | [PKG-server-01-composition.md](PKG-server-01-composition.md) | [ ] |
| S3 | `SRV-ID-10` | SCALE | server-02-identity-tenancy | Identity resolution has no cache; several reads are capped truncations | guards.ts:196-210; adapters/zitadel/users.ts:125; auth/service.ts:303 | RC-ID-10 | [PKG-server-02-identity-tenancy.md](PKG-server-02-identity-tenancy.md) | [ ] |
| S3 | `SRV-ID-11` | SCALE/AX | server-02-identity-tenancy | Key-set + credential plumbing duplicated per adapter, with unequal safety | adapters/zitadel/jwks.ts:118-126 vs edge-assertion.ts:164; 3 secrets / 4 loa | RC-ID-11 | [PKG-server-02-identity-tenancy.md](PKG-server-02-identity-tenancy.md) | [ ] |
| S3 | `SRV-CX-12` | DX | server-03-content-experience | Optional bounds → silent truncation / layer bypass | content.ts:45 | RCX-4 | [PKG-server-03-content-experience.md](PKG-server-03-content-experience.md) | [ ] |
| S3 | `SRV-CM-10` | SCALE | server-04-comms-integrations | Duplicated source of truth (cache) | secrets/service.ts:185 | Credential resolution is uncached per send; cache is process-local | [PKG-server-04-comms-integrations.md](PKG-server-04-comms-integrations.md) | [ ] |
| S3 | `SRV-CM-11` | SM | server-04-comms-integrations | Duplicated code · long switch | adapters/email/index.ts:18 | No provider descriptor; three parallel registries, 30 adapter files | [PKG-server-04-comms-integrations.md](PKG-server-04-comms-integrations.md) | [ ] |
| S3 | `SRV-CM-12` | DDD | server-04-comms-integrations | Context boundary violated | integrations/service.ts:367 | The written boundary record is not the code; proxyProvider has no allowlist | [PKG-server-04-comms-integrations.md](PKG-server-04-comms-integrations.md) | [ ] |
| S3 | `SRV-EX-11` | SM | server-05-execution | Divergent change | document.ts:24-36,249-275,288-330; runner.ts:383-541 | RC-EX-5 | [PKG-server-05-execution.md](PKG-server-05-execution.md) | [ ] |
| S3 | `SRV-EX-12` | OPS | server-05-execution | Unbounded fan-out | workflows/api.ts:169-193; bootstrap.ts:533 | RC-EX-1 | [PKG-server-05-execution.md](PKG-server-05-execution.md) | [ ] |
| S3 | `SRV-DO-11` | DX | server-06-data-and-release | Primitive obsession (unvalidated query params) | domains/analytics/query-filters.ts:7 | RC-D4 | [PKG-server-06-data-and-release.md](PKG-server-06-data-and-release.md) | [ ] |
| S3 | `SRV-DO-12` | AX | server-06-data-and-release | Hidden temporal coupling (process role from env) | domains/eval/index.ts:26 | RC-D2 | [PKG-server-06-data-and-release.md](PKG-server-06-data-and-release.md) | [ ] |
| S3 | `SHD-03` | SM | shared | Dead code in the public surface (2 of 12 exports unused) | store-slug.ts:42 | LRC-S3 | [PKG-shared.md](PKG-shared.md) | [ ] |
| S3 | `SHD-04` | AX | shared | Ambiguous ownership: two "shared" concepts, one name | 6 files vs 66 files | LRC-S4 | [PKG-shared.md](PKG-shared.md) | [ ] |
| S3 | `SHD-05` | SM | shared | Two functions over one concern that do not compose | store-slug.ts:48-55 | LRC-S5 | [PKG-shared.md](PKG-shared.md) | [ ] |
| S3 | `SIG-02` | SEC | signing | One lenient codec serves both key paste and signature verification | base64.ts:21-34 | LRC-G2 | [PKG-signing.md](PKG-signing.md) | [ ] |
| S3 | `SIG-03` | SM | signing | Speculative generality: 4 of 5 key-lifecycle exports have no consumer | keys.ts:12-62 | LRC-G3 | [PKG-signing.md](PKG-signing.md) | [ ] |
| S3 | `VER-08` | OPS | verticals | Event modelled as a notification after the fact | capabilities.ts:387,459; order-projection.ts:104 | LRC-5 | [PKG-verticals.md](PKG-verticals.md) | [ ] |
| S3 | `VER-09` | DX | verticals | Test-only seams prove the doubles, not the machine | checkout-flow.test.ts:29-36; vitest.config.ts:18 | LRC-1 | [PKG-verticals.md](PKG-verticals.md) | [ ] |
| S3 | `WRK-08` | SCALE | workers | Process-lifetime state built per request; no coalescing | auth.ts:56; jwks-cache.ts:71; proxy.ts:40-53 | LRC-8 | [PKG-workers.md](PKG-workers.md) | [ ] |
| S3 | `WRK-09` | SM | workers | Vestigial surface after deletions | renderer.ts:1-3; public-routes.ts:55-60 | LRC-9 | [PKG-workers.md](PKG-workers.md) | [ ] |
| S3 | `WRK-10` | OPS | workers | No request context to log against | 8 console.* sites, 0 request ids | LRC-10 | [PKG-workers.md](PKG-workers.md) | [ ] |
| S4 | `CLI2-03` | DX | cli | Comments as deodorant; a command that only prints | eval.ts:104-111 | RCC-3 | [PKG-cli.md](PKG-cli.md) | [ ] |
| S4 | `DOC-06` | DX | documents | Speculative generality — a shared helper nobody shares | catalog-props.ts:5-14 | RCD-6 | [PKG-documents.md](PKG-documents.md) | [ ] |
| S4 | `FIX-04` | SM | fixtures | Duplicated code — four copies of the same 5-element email frame | email-specs.ts:2-21 | RCF-4 | [PKG-fixtures.md](PKG-fixtures.md) | [ ] |
| S4 | `SRV-C-12` | DX | server-01-composition | Encoding corruption | 245 of 542 files | LRC-7 | [PKG-server-01-composition.md](PKG-server-01-composition.md) | [ ] |
| S4 | `SIG-04` | DDD | signing | Ubiquitous-language drift: three spellings of the algorithm name | "ed25519" vs "Ed25519" | LRC-G4 | [PKG-signing.md](PKG-signing.md) | [ ] |

---

Total **190** — S1 **37** · S2 **94** · S3 **54** · S4 **5**.
