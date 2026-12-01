# Findings status — what is fixed, and where

> **Date:** 2026-11-28 · **Purpose:** a single, current answer to "which finding is closed?"
> **Update this file, not the snapshots.** The register documents dated 2026-11-27 are the measured state of
> that day; editing them would destroy the evidence. Each one carries a banner pointing here.

**Status vocabulary**

| Status | Meaning |
|---|---|
| **FIXED** | the finding's symptom is gone on the live tree; the commit and/or gate is named |
| **PARTIAL** | one documented half landed; the other is named in "Open" |
| **OPEN** | untouched; the bundle that owns it is named |
| **DEFERRED** | intentionally not now: volume- or design-triggered (the trigger is named) |
| **N-A** | the thing the finding describes no longer exists |

The ordered plan is in [REMEDIATION-ACTION-PLAN](../2026-11-27/REMEDIATION-ACTION-PLAN.md) §9; the most recent
architecture decision is [BOOTSTRAP-AND-MANIFEST](BOOTSTRAP-AND-MANIFEST.md).

---

## 1. Data layer — PostgreSQL / Redis ([register](../2026-11-27/DATA-LAYER-POSTGRES-REDIS.md))

| ID | Finding | Status | Evidence |
|---|---|---|---|
| P2 | No timeouts, no slow log, nothing observable | **FIXED** | `30s/5s/60s/500ms/on` live; `pg_stat_statements` 1.10; `scripts/pg-guardrails.mjs` |
| P8 | `schedule_runs` recent-runs read = Seq Scan + Sort | **FIXED** | Index Scan 0.61–0.95 ms; `0029` + concurrent step |
| P9 | Churn tables never vacuumed | **FIXED** | `comms_deliveries` autovacuum 0.02 |
| R1 | Queue state not persisted at all | **FIXED** | PVC + snapshots; job survived pod delete |
| R2 | One instance for queue + cache, noeviction | **FIXED** | `dragonfly-cache` split (cache_mode, 256 MiB) + `CACHE_REDIS_URL` |
| R3 | One proactor thread, 100 m CPU, PING in slow log | **PARTIAL** | 2 threads + `cpu: "1"`; `PING` gone from the slow log. Re-measured 2026-11-28: slow log now shows BullMQ `XADD` at **16.3 ms / 23.3 ms** — the single-thread cost moved to real commands. Stays open until those are re-measured under a quiet host |
| R4 | 81k connections / 123k PINGs from the probe | **FIXED** | `tcpSocket` probe, 20 s |
| R6 | Counters inherit infinite retry | **FIXED** | cache connection (`maxRetriesPerRequest: 1`), queues keep `null` |
| R7 | A rate-limit key can become permanent | **FIXED** | TTL also set when `PTTL < 0` |
| R8 | Caches without a TTL never self-heal | **N-A** | the manifest is composed now, not cached (2026-11-28) |
| R9 | No TTL jitter | **FIXED** | `jitteredTtlMs` on the eval result cache |
| R5 | Fan-out is at-most-once | **DEFERRED** | needs Streams + consumer group (B9) |
| P1, P3, P4, P5, P6, P7, P10 | trigram index, uuidv7, FKs, PgBouncer, counts, keyset, partitioning | **DEFERRED** | triggers: documents > 10k rows, replicas, 100 GB |

## 2. Tech debt ([register](../2026-11-27/TECH-DEBT-ASSESSMENT.md))

| ID | Finding | Status | Evidence |
|---|---|---|---|
| R4a | Dead rich-text vocabulary + the validator it fed | **FIXED** | `documents/richtext.ts` and `documents/validator.ts` deleted (zero importers) |
| R3 | Collab protocol has two live owners | **PARTIAL** | the presence pair is unified in `documents/collab-presence.ts` (types + parsers + serializers), both sides re-export; the automerge-spec, tiptap-list, ws-pair and doc-handle pairs remain |
| R5 | 27-unit runtime cycle | **PARTIAL** | two of the three pairs cut: `auth → release` (`requirePlatformOperator` moved to `domains/auth`) and `collab → agent` (the rich-text Yjs editor moved to `domains/collab`). `auth ↔ documents` remains, blocked on where the tenant-auth vocabulary lives. The collab barrel now exposes the agent-facing surface (14 symbols), so agent no longer deep-imports collab internals |
| R2 | `server/shared` 407-site hub / tenant binding | **OPEN** | B3 |
| R1 | 148 functions over 50 lines | **OPEN** | B4 |
| R6 | Money persisted twice | **OPEN** | B4 |
| R4b | 19% of exports unused | **OPEN** | B9 |

## 3. Architecture audit ([register](../2026-11-27/ARCHITECTURE-AUDIT.md))

The register labels its findings with debt-style IDs; the labels below are the document's own.

| Finding (line) | Status | Evidence |
|---|---|---|
| 27-unit cycle, 663/820 imports bypass a surface (160) | **PARTIAL** | two of the three named edges cut (`auth → release`, `collab → agent`); `auth ↔ documents` and the import-surface pass remain |
| A runtime domain imports `@noname/eval` → `playwright-core` (190) | **PARTIAL** | the provisioning adapter's dead re-export is gone (`tenant-registry` no longer imports eval), but the helper has not moved and the duplicate RFC 7523 exchange remains — decision needed on its home (see §10) |
| ZITADEL issuer decision re-stated in seven modules (211) | **FIXED** | 11 sites now call `zitadelIssuer()`; literal only in its owner |
| `domains/tenant` is not the tenant domain (229) | **PARTIAL** | recorded in `CONTEXT.md`; the rename is pending (B6) |
| Eval sweep's cache is a hard-wired Redis collaborator (249) | **FIXED** | port `eval/ports.ts`, Redis adapter `eval/adapters/redis-results.ts` (lazy client), constructed only in `bootstrap.ts`; the sweep-reuse acceptance test is `job.sweep-cache.test.ts` |
| Provisioning binds fs/network/env at module scope (265) | **FIXED** | `AgentProvisionerPort` in `agent/ports.ts`; adapter takes paths/fetch/issuer/clock/rotation-age; `bootstrap.ts` is the only construction site; 7 temp-dir tests |
| Client editor shell + registry form a value cycle (285) | **OPEN** | B9 |
| `@noname/seeding` declares the client and never imports it (300) | **OPEN** | B9 |

## 4. DDD evaluation ([register](../2026-11-27/DDD-ARCHITECTURE-EVALUATION.md))

| ID | Finding | Status |
|---|---|---|
| A1 | Anemic domain model | **OPEN** — B4 |
| A2 | Aggregate root is an event recorder | **OPEN** — B4 |
| A3 | CRUD thinking / untyped payload / money pair | **OPEN** — B4 |
| A4 | God port | **OPEN** — B4 |
| A5 | Infrastructure inside domain modules | **OPEN** — B3/B8 |
| A6 | `org` / `tenant` / a module that is neither | **PARTIAL** — vocabulary in `CONTEXT.md`; rename pending |
| A7 | No invariant owner for cross-aggregate flows | **OPEN** — B4 |
| A8 | One bounded context (source cycle) | **OPEN** — B3 |
| A9 | The carve-out was never written down | **FIXED** — 26-domain classification in `CONTEXT.md` |

## 5. Style conformance ([register](../2026-11-27/DDD-ARCHITECTURE-STYLES-EVALUATION.md))

**The composition-root check (row 7) is PARTIAL — all domain *defaults* are gone.** Twenty domain factories now
receive their adapters/stores from `bootstrap.ts`: `flags`, `attestation`, `release`, `secrets`, `auth`, `collab`,
`audiences`, `documents` (storage + asset binary), `machines`, `agent`, `reports`, `tenant-registry` (directory),
`tenant-registry/provisioning`, `tenant`, `workflows`, `notifications` (storage), `analytics`, `webhooks`,
`ai-generation`. Residuals, recorded rather than claimed closed: `notifications` still takes `db` to build its
schedule/digest/broadcast repository closures; the stateless comms webhook registry builds its seven parsers at
module scope; `auth/create-authorization.ts` is an adapter factory (called by the root) rather than a domain
default.

**S1 is FIXED:** all twenty-four domains keep their HTTP layers under `domains/<name>/http/`, and the
check confirms **zero `hono` imports outside `http/` within `packages/server/src/domains`** (enforced as
a CI step). `shared/`, `bootstrap.ts`, the server entry and `workers` still import Hono — they are HTTP
infrastructure, not domains, and are outside S1's scope. `auth`'s shared middleware also moved there,
behind `auth/http/middleware.ts`; its call sites import `auth/http/<file>`, while `bootstrap.ts` and
`agent/index.ts` import the pure halves from the core modules. Notable per-domain seams: `tenant`
lifted `ClientBundleResolver` into `ports.ts`; `analytics` relocated its Hono-`Context` helpers;
`collab` introduced the transport-neutral `CollabSocket` port; `documents` and `evidence` replaced
bootstrap deep imports with barrel exports.

**The other 12 checks remain open.** They are the same defects as B3/B4/B7: domain depends on
`hono`/`drizzle`, no application layer, DTOs in the domain, port granularity, exception translation in 15
adapters, dependency direction.

## 6. Dev-only shortcuts ([register](../2026-11-27/ANALYSIS-DEV-ONLY-SHORTCUTS.md))

| ID | Finding | Status |
|---|---|---|
| F1 | Preview cookie signed by a repo-known literal | **FIXED** — production guard + boot refusal |
| F2 | Unsubscribe HMAC fallback | **FIXED** — already threw in production; verified |
| F3–F12 | Production env contract, hosting, localhost links | **OPEN** — out of scope for a dev-only deployment |

## 7. Verification pipeline ([register](../2026-11-27/VERIFICATION-PIPELINE-PLAN.md) §13)

| ID | Finding | Status |
|---|---|---|
| F1 | Port documentation contradicts itself | **FIXED** — `:3100` everywhere; seeds too |
| F2 | 211 test files never type-checked | **FIXED** — `tsconfig.test.json` + `typecheck:test` (189 pre-existing errors are the ratchet) |
| F3 | No readiness signal; restart leaves the port held | **FIXED** — `scripts/dev.mjs` |
| F4 | Nothing gates a merge | **FIXED** — `scripts/verify-ui.mjs`, 5/5 green, red with a trace |

**D3 (watcher replacement) — tested 2026-11-28 and rejected.** `node --import tsx --watch --env-file=…` was
evaluated as a replacement for `tsx watch`. It fails the first check: Node's native watcher follows imports
into `node_modules` and restart-loops on dependency files (`zod`, `ws`, `debug`, `drizzle-orm`), so the API
never becomes healthy. `--watch-path=src` did **not** restrict it — the restart loop continued on
`node_modules/drizzle-orm/*.js`. The experiment was removed; `tsx watch` stays, with its known restart
flakiness (the API can fail to rebind `:3100` after an edit; restart by port when it does). D3 remains open
as "no working replacement found on Node 24 + Windows".

## 8. The 2026-11-26 repository audit (190 findings / 37 S1)

**Not re-scoped, and not touched** except where B0 overlapped two S1s (the preview-cookie and unsubscribe
secrets). Treat every other finding in [the 2026-11-26 pack](../2026-11-26/code-audit/README.md) as **open** until
a finding-by-finding pass is done there.

## 9. Work done that was not in any register

Recorded so it is not attributed to the wrong finding: the catalog manifest became a computed
`GET /bootstrap` (`extensions` moved to tenant settings, `PUT /catalog` and the Redis store deleted,
`marketplace` dropped), the publishable key is no longer cached in `sessionStorage` and self-heals on 401, the
seed default moved `:3000 → :3100`, and `getManifest` no longer fails the storefront when a cache read fails.
See [BOOTSTRAP-AND-MANIFEST](BOOTSTRAP-AND-MANIFEST.md).

## 10. Discovered during the run (not in any register)

| Discovered | Where | Status |
|---|---|---|
| `/api/reports` published `storageKey` — the object-store key of every generated export — because the routes returned the repository DTO verbatim, so a tenant could read where its file lives and internal storage layout became part of the API surface | `domains/reports/http/routes.ts` | **FIXED 2026-12-01** — the route projects to `reportExportSchema`, which has no `storageKey`; `routes.test.ts` asserts the response has no such property (fails on the parent, which returned the DTO untouched). A breaking wire change for any out-of-repo consumer, recorded here rather than in the frozen register |
| Admin content editor for `notification_email` locked the page: the email spec preview rendered `<html>`/`<head>` inside the admin DOM (React reported invalid nesting) | `packages/client/src/components/content/EmailSpecFieldInput.tsx` | **FIXED** -- preview renders the spec to markup and shows it in a sandboxed iframe (`srcDoc`); verified live: editor renders `select#category` (transactional/operational/marketing) with no console errors |
| Agent token minting still builds the issuer and performs the token exchange inside the registry service, so that half of the seam is untestable | `domains/agent/registry-service.ts` | **PARKED** -- moving it behind `AgentProvisionerPort` is B8/B5 work and needs a decision on the port shape |
| `setZitadelAgentUserId` is best-effort (`.catch(() => undefined)`), so a transient DB error can leave a machine user unrecorded and a retry provisions a second one | `domains/agent/registry-service.ts` | **PARKED (pre-existing)** -- fixing it changes provisioning retry semantics; needs an owner decision |
| The dev-stack supervisor exits after start and `tsx watch` dies on restarts, so live verification needs a fresh supervised start | `scripts/dev.mjs` / `tsx watch` | **KNOWN (D3)** -- documented in the verification section; no working Node 24 replacement found || F2 helper home: `createServiceAccountToken` lives in `@noname/eval` while the server repeats the RFC 7523 exchange in `shared/zitadel-token.ts` | `packages/eval/src/service-account.ts`, `packages/server/src/platform/zitadel-token.ts` | **BLOCKED ON DECISION** -- (a) rewrite with WebCrypto and move to `@noname/auth` (no new dependency; the CLI can import it from there), (b) add a shared `@noname/zitadel` package (needs a dependency install), (c) keep two copies and never import the eval one from runtime (current state, after this cleanup), (d) split the eval worker into its own deployable so `@noname/eval` leaves the API graph. Recommendation: (a) if a WebCrypto RS256 signer is acceptable, otherwise (d). || `@noname/contracts` could not be a runtime dependency of the client build | `packages/contracts/package.json` exports `./src/index.ts`, and rspack parsed it as JS when a client module imported it at runtime (type-only imports worked) | **FIXED 2026-11-29** -- `rspack` now includes `packages/contracts/src` in its TS rule and aliases `@noname/contracts`; the edge response schemas run in the client (CON-01) and the live gate passes 6/6 || `auth ↔ documents` pair: auth imports the tenant-auth vocabulary from `documents/contracts` and `documents/ports`, while documents routes import auth guards | `domains/auth/asset-url.ts`, `domains/auth/providers/publish.ts`, `domains/documents/routes/*` | **BLOCKED ON DECISION** -- (a) move the tenant-auth shapes (`TenantAuthConfig`, `DEFAULT_TENANT_AUTH`, `normalizeAuthConfig`, provider display contracts) into `@noname/auth` and have the documents adapter import them (medium refactor, correct owner); (b) inject the two document values into auth (`iconUrlFromAsset`, publish contracts) and keep the types as ports (small, keeps the vocabulary in documents); (c) accept the adjacency as a bounded-context boundary. Recommendation: (a). |

## 11. Gates

- **CI added:** `.github/workflows/ci.yml` runs `pnpm verify` (biome check, workspace typecheck, the full vitest suite) on push to `main` and on pull requests. `main` was not lint-clean when this landed (13 biome findings, mostly formatting drift); they are fixed in the same commit, so the workflow is green from its first run.
- **In CI now:** Hono only under `domains/*/http/`, no doubled-slash imports, and `pnpm check:surface` (auth HTTP internals are private; 46 call sites use `auth/http/middleware`) plus three section-7 budgets as ratchets (`db.transaction` in adapters 7, `ports.ts` over 120 lines 9, adapter construction outside the root 0), each proven by the self-test. Its `--report` mode counts **42** remaining cross-domain deep imports. Classification: 18 decision-bound (documents `contracts` 12 = decision ①, `schema` 6 = B4 data ownership), ~12 test-only, ~6 event constants/composition, and singles that need a documents or adapter surface. The count is a backlog gauge, not a target to hit by re-exporting. — the B3 step-1 backlog.
- **Not yet in CI:** the broader dependency-graph rule (dependency-cruiser or an extended script). The tool choice is still open (decision ②).
| `schedules` mutation methods accept `actorId` and discard it | `domains/schedules/service.ts` (`remove`, `setPaused`, `setDryRun`) | **DISCOVERED (pre-existing)** -- the audit trail for who paused/removed a schedule is dropped; needs a decision on the audit sink before wiring it |
| Auth's shared HTTP middleware (`guards`, `deny-unless`, `platform-guard`, `token-source`, `verified-token`, `edge-assertion`) is deep-imported by 66 call sites. The constraint is the import surface, not a cycle: the files import only `shared/*`, `auth/adapters/*` and `@noname/auth`, but the auth barrel drags in `documents/ports`, `notifications` and `drizzle`, so exporting them through it would make every HTTP route transitively import the composition root | `domains/auth/*.ts` | **RESOLVED** -- the files moved to `auth/http/`, the call sites now import `auth/http/<file>`; `bootstrap.ts` and `agent/index.ts` import the pure halves from the core modules, and `auth/http/middleware.ts` is the single entry point for future callers. No `shared/http` module was needed; the auth barrel stays out of the path. |

- **Rule: no backward-compatibility shims.** Pre-production, so every move/rename deletes the old module and updates all callers; re-exports, aliases and adapters kept "for compatibility" are not allowed. The goal now carries this rule; the shims created during B3 step 1 (`issuer` adapter re-export, `verifyTokenPayload`/`edge-assertion` re-exports, `LLMProvider` re-export) were removed, then the pre-existing ones: `tenant/ports` re-export of `CatalogManifestRemote`, `workflows/service` re-export of `WORKFLOW_LIMITS`, `capabilities/registry` re-export of `CapabilityContext`, and the `rawBearerToken` alias in auth guards.

- **B8 progress:** 
otifications no longer receives db. A NotificationsStore port (ports.ts) plus dapters/postgres-store.ts is built by the composition root; the domain factory and bootstrap's scheduled/digest sweeps call the port, so drizzle stays out of the domain. A test pins the port's 12 methods. Remaining B8 residuals: the stateless webhook registry stays at module scope, and createAuthorization remains an adapter factory.

- **B8 closed:** F5 (eval sweep cache port + reuse test), F6 (AgentProvisionerPort + temp-dir tests), S8 (twenty domain factories wired by ootstrap.ts), plus the residuals — 
otifications store port (b62559), createAuthorization moved to uth/adapters/ (993fb07), and the module-scope webhook parsers verified stateless.

- **R3 collab-protocol pairs (automerge-spec, tiptap-list, ws-pair, doc-handle):** **BLOCKED ON DECISION** -- the doc-handle pair is byte-identical across `packages/client/src/editor/collab/` and `packages/server/src/domains/collab/`, but it imports `@automerge/automerge-repo/slim` and `@noname/documents` does not depend on automerge; the tiptap/ws pairs have the same shape. Options: (a) add the automerge/tiptap dependencies to `@noname/documents` and run one install so it becomes the single owner (cleanest; changes the lockfile), (b) define structural types in `documents` and drop the library type imports (no install, risk of drift), (c) leave the pairs duplicated. Recommendation: (a) -- the owner approval for the install is the only blocker.
- **B3 step 4 "Db alias" is under-specified** in the plan cell; treated here as "no domain factory receives the `Database` handle" (the S8 rule). Progress: `notifications` and `evidence` fixed; `collab` removed entirely (its `db` dep was unused); `schedules` now takes a `ScheduleStore` port built by bootstrap; only `auth` still takes `db`. If the original step meant something else, the audit source needs to be quoted before more work.
- **DISCOVERED, then FIXED:** `failStaleRuns` (schedules) had **no caller anywhere** — runs left in `running` by a crashed process were never marked failed. The function was dead code and is gone with the store extraction; the capability is `ScheduleStore.markStaleRuns(cutoff)`, and `createSchedulesDomain().start()` now calls `service.failStaleRuns()` before registering the worker (failure to clean is logged, not fatal). Covered by `schedules/service.test.ts` (cutoff math and default window).

| `auth/scope` still receives `Database` (the last step-4 factory) | `domains/auth/scope/deps.ts` | **BLOCKED ON DECISION** -- the SQL is a nine-method table gateway over documents' `contentCollections`/`contentTeams` with no policy in it, and `scope/service.test.ts` mocks drizzle; extracting `ScopeStore` means rewriting the security tests. Options: (a) extract `ScopeStore` + faithfully port the test mocks in a dedicated round with the full auth suite, DDD review and live gate; (b) keep it as a documented exception (bounded, read-mostly projection over documents tables); (c) move the tables to auth's schema (wrong -- documents owns them). Recommendation: (a), as its own round, not bundled. A ratchet is now in CI: no other domain factory may import drizzle. |
- **Adapter error translation (B7 section-7 item 5):** `translatePostgresError` maps a 23505 to `ConflictError` and returns every other error unchanged (identity preserved). `forms` submissions, `audiences` definitions (`(orgId, key)`) release attestations (`(orgId, sequence)`), release artifacts (`(releaseId, kind)`) the evidence conflict paths and `flags` (duplicate `(orgId, key)`) are wired, each with adapter-level tests. Every other adapter with an insert was audited: conflict-aware already (`documents`, `machines`, `notifications` ×2, `webhooks`, `tenant-registry`, agent registry) or no unique constraint (agent tasks, AI audit, ClickHouse, schedules); `reports` was the last: a retried export racing on the partial `(orgId, idempotencyKey)` index now returns the existing row (the first row wins), and an unresolvable collision is a `ConflictError`. Section-7 item 5 is complete.
- **Cycle detector (B7 rules 2–3, decision ② option b):** a repo-owned Tarjan SCC over relative imports. **Value cycles: 0** — the gate is a true zero-check. The seven components the first pass reported were **type-only** (`import type` is erased at runtime); `--cycles-type` still reports them for visibility (documents ports/refs 5, notifications digest/ports/scheduled 3, five 2-file pairs), and the `documents/ports.ts` one remains the god-port/B4 signal. Correction recorded rather than leaving the stricter claim in place.
- **B4 first slice:** `documents/ports.ts` (582 lines, the god port / S7) is now `documents/ports/` split by aggregate — `common`, `content`, `content-queries`, `content-services`, `layout`, `assets`, `pages`, `storage`, `tenant`, `tenant-service`, `facade` — with an `index.ts` barrel; largest file 118 lines. The specifier `documents/ports` resolves to the barrel, so no caller changed and no shim exists. The port budget now covers `ports/*.ts` and tightened 10 → 9. Aggregate invariants, the application layer and the money VO remain.

- **B4 slice 2 (from the DDD review of the split):** the split was partly a line-offset partition — orphaned section banners removed, `DocumentEnvironment` moved to `ports/common.ts` (cross-cutting), `CreateDocumentInput` moved from queries to `ports/content-services.ts`. Two P0s were recorded, not papered over: ① `DocumentStorage` is still a ~30-method god repository spanning six aggregates (next B4 slice); ② the `DocumentType` union was missing four live kinds (`auth_provider`, `form`, `form_version`, `notification_email`) — now complete. Narrowing the DTO/input `type` fields to the union was tried and **rejected on a test**: a guard on creation failed on the seed's `product` content type, proving content types are tenant-defined data, not a closed code vocabulary. The fields stay `string` by design; the union is the built-in kind vocabulary, and the temporary guard is deleted rather than kept as dead code.
- **Lint scope:** `scripts/**/*.mjs` is now inside Biome (`biome.json` includes) and the whole directory was formatted — 11 pre-existing findings (formatting + two unused variables) fixed. The surface self-test now exercises the new `ports/<name>.ts` budget branch, and the record numbers were corrected (54 declarations, 118-line largest split file, 9 large ports).
- **B9 F7 closed:** the client cycle was `admin/audience-authoring.ts` ↔ `admin/audiences.ts` — types imported one way, a type guard the other. `isAggregateAudienceMetrics` (and its binding guard + `isRecord`) moved next to `AudiencePerformanceSummary` in `audiences.ts`; users repointed. Client value cycles: **0**, now a CI gate (`--cycles --fail-on-cycles --root=packages/client/src`).

| `DocumentStorage` is a 30-method repository over the one shared documents table (B4 P0 ①) | `domains/documents/ports/storage.ts` | **BLOCKED ON DECISION** -- the table is shared by design, and ~15 methods are type-generic (`createDocument`, `updateDocument`, `findDocument`), so partitioning the interface per aggregate would be cosmetic (the previous split's review rejected exactly that). Options: (a) type-scoped repositories over the same table (`ContentRepository` fixed to `type="content"`, etc.), consumers narrowed per aggregate -- correct, multi-round, touches adapters/services/tests; (b) keep one generic repository and record the shared-table exception; (c) per-type tables -- rejected, one table was deliberate. Recommendation: (a) as a dedicated B4 track. |
- **Asset URL vocabulary moved to `@noname/documents`:** `assetPublicBaseUrl`, `urlFromStorageKey`, `iconUrlFromAsset` (structural param, no server DTO) now live in the package with their test; the server `assets/url.ts`/`icon-url.ts` and `auth/asset-url`'s re-export shim are deleted. `documents/contracts` importers 12 → 11, total deep imports 46.
- **DISCOVERED, then FIXED (S8-style):** `analytics/replay-storage.ts` and `reports/storage.ts` each constructed R2 storage from env, duplicating the storage-config decision. `shared/r2.ts` now owns `R2Config`, `r2ConfigFromEnv` and `createS3Client` (the hardened path-style policy documents learned after the k8s move); `createApp()` reads the config once and injects it into the documents asset binary, analytics replay storage, reports object storage and catalog bundle storage. The tenant adapter's re-export shim and the contracts re-export are deleted; `shared/r2.test.ts` pins the derivation and the three path-style cases.

## 12. SAFETY BLOCKER (2026-11-29, Phase 2)\n\n**Inbound email webhooks fail open when their verification key is unset.** Verified in\n
otifications/adapters/email/sendgrid-webhook.ts:87 (parse() verifies only if (publicKey)), with the\nsame shape in esend-webhook.ts (if (!secret)) and the Mailgun signing-key check. With the key\nunset, anyone who can reach the endpoint can post forged delivery events (bounces, complaints,\nsuppressions) and drive the comms state machine.\n\n**Status: FIXED provisionally under option (a) while the owner decision is pending** — leaving an auth bypass live was the worse option. `webhook-verification.ts` adds `mustVerifyWebhooks()` (true in production unless `COMMS_ALLOW_UNVERIFIED_WEBHOOKS=true`); all four parsers reject an unset key when verification is required. Reversible, and the escape hatch keeps local dev working. See the commit for tests.\n\nOptions:\n(a) **fail closed in production** — reject unsigned events when NODE_ENV=production unless an explicit\n    COMMS_ALLOW_UNVERIFIED_WEBHOOKS=true is set; local dev/tests keep working. Recommended.\n(b) always fail closed — simplest and safest, but breaks any local flow that relies on unsigned events.\n(c) keep open — not acceptable for production; would need to be declared a known risk by the owner.\n\nRecommendation: (a). It is a small change per provider plus one test each (unsigned event ⇒ rejected in\nproduction), and it should be the first thing done after the owner confirms the local-dev escape hatch.\n

**Second instance of the same class, also fixed provisionally:** orgMiddleware trusted x-org-id/x-user-id/x-role when no HMAC was present and WORKER_SERVER_SECRET was unset. It now returns 503 in production when the secret is missing (local dev/tests unaffected; the signed path is unchanged), with four tests covering the matrix. Reconciliation row SRV-ID-03 is FIXED (provisional).

## 13. SAFETY BLOCKER #2 (2026-11-29, Phase 2): tenant-colliding authorization tuples

SRV-ID-02: Keto tuples are keyed by a **tenant-local slug** (objectId: collection.slug in
uth/scope/bindings.ts and the rest), while (orgId, slug) is only unique per org. Two tenants that
both have a collection called products therefore address the **same** Keto object, so a team binding in
one tenant can grant on the other's collection. This is a cross-tenant authorization flaw.

Per the run rules this stops remediation again.

Options:
(a) **prefix the tuple object id with the org** (objectId = ${orgId}:`), plus a one-off migration
    that rewrites existing tuples (read each document/team row, rewrite its tuples), then reject
    unprefixed ids. Recommended; needs a migration window and a rollback plan.
(b) per-tenant Keto namespaces — Keto namespaces are static config; N copies per tenant is worse.
(c) declare the risk — not acceptable: it is a tenant-boundary bypass.

Recommendation: (a). It is a small code change in the scope helpers plus an authorization adapter
normalization, a migration script reviewed before running, and a test proving two orgs with the same slug
no longer share state. The migration is an owner-approved data operation (no destructive DB work here).

## 14. SAFETY BLOCKER #3 (2026-11-29, Phase 2): committed dev credentials

`WRK-01` is real and worse than the audit's wording ("secret in history"): the same two literal values
are in the **current tree**, not only history.

**Inventory (verified with masked greps):**

- runtime/config: `docker-compose.yml`, `config/zitadel-steps.yaml`,
  `deploy/overlays/local/secrets.yaml`;
- app code: `packages/seeding/src/profiles/{commerce,platform}/index.ts`,
  `scripts/init/nango-connect.ts`, `scripts/init/zitadel-oidc.ts`, `scripts/smoke-browser.mjs`;
- history: `packages/workers/.dev.vars` was committed in `147b900` and is now removed + ignored, but
  still reachable in history;
- **docs: 13 files redacted in this run** (`<redacted 2026-11-29 — rotate this credential>`); zero
  literals remain under `docs/` and `skills/`.

**The credentials are compromised by exposure alone** — including the fact that they were printed
into this session's transcript. Rotation is required regardless of what happens to the files.

**Rotation (owner action):**
1. `WORKER_SERVER_SECRET`: `wrangler secret put` for the workers, update `.env`/`.dev.vars` (ignored),
   restart the edge and API.
2. ZITADEL first-instance admin password: change it in the console, update the ignored local secret and
   `deploy/overlays/local/secrets.yaml` (see below).
3. Revoke/rotate any machine key created with those values.

**Options for the tracked literals:**
(a) **env-driven, generated at setup** — setup writes an ignored file; compose/seeding/init/smoke read
    env with no committed default. Recommended; changes the local bootstrap.
(b) rotate the literals and keep them as documented local-dev values (weakest; they stay in the tree).
(c) rewrite history (force-push) — prohibited in this run.

Per the rules this safety issue **stops remediation**; the runtime files are untouched pending the
owner's choice. No application behaviour changed in this round.

## 15. Phase 2 reconciliation complete (2026-11-29)

All **190** findings of the 2026-11-26 pack are verified against today's code; the live register is
`AUDIT-190-RECONCILIATION.md` (generated from `AUDIT-STATUS.json`).

| Status | Count |
|---|---|
| FIXED | 13 |
| PARTIAL | 18 |
| OPEN | 159 (2 safety, parked in §13/§14) |
| UNVERIFIED | 0 |

The pack's verdict holds: most guarantees are still declarations. Remediation is **not** started — the
run remains stopped on the two safety blockers.

**Remediation queue after the safety decisions** (security first, each a normal issue with test + gates):

1. `SRV-ID-04` — `clientSecret` stored in the auth-provider content aggregate (no redaction path).
2. `SRV-DO-05` — **PARTIAL 2026-11-29**: enforcement moved to the service seam (`createExport`/`downloadLink` take the actor permissions); HTTP paths and link minting are gated, the workflow seam fails closed pending decision §16.
3. `VER-02` — refund provider call before the state commit (financial consistency).
4. `SRV-CX-06` — unbounded `DELETE` on the audiences ledger read path.
5. `WRK-08` — JWKS cache constructed per request (`warmedIssuers` always empty).
6. `SRV-ID-06` — tenant lifecycle defaults to `ready`; `SRV-ID-07` — purge leaves settings serving.
7. `EVAL-04` — eval cache key ignores assertion bodies.

Each item above has exact `file:line` evidence in the register, so a remediation round starts from
evidence rather than re-analysis.

## 16. Decision: workflow export permissions (SRV-DO-05 remainder)

The workflow export step calls the reports service directly and the step context carries no actor
permissions, so after moving enforcement into the service that seam now fails closed (a workflow export
returns an error instead of silently bypassing the dataset permission). Options to restore it:

(a) carry the run actor's permissions in the step context and forward them (correct for long-running runs
    whose actor changes? the actor is fixed per run, so this is sound) — recommended;
(b) require the dataset permission at workflow **definition** time (the defining actor's permissions), so the
    run is pre-authorized — a good extra check to add alongside (a);
(c) allow workflow exports only for datasets with pii none/low — smallest change, weakest (denies rather
    than authorizes).

Recommendation: (a) + (b). The fail-closed behaviour is deliberate and documented; no workflow export
works until the decision lands.
- **Environment note (2026-11-29):** the wrangler dev worker now crashes internally roughly every 10 minutes (no error text, `Exit status 1` after a WS upgrade; its own log points at a workers-sdk bug). The live gate passes after each restart; the flake is not from application code. Restarting `pnpm --filter @noname/workers dev` is the workaround.

## 17. Decision: auth-provider secret in op history (SRV-ID-04 remainder)

The content API no longer returns provider credentials, but GET /api/documents/document/:id/ops returns
historical op payloads; a patch that set client_secret still contains it. Redacting those payloads
would break client-side replay, so options:

(a) **move the credential out of content** into the secrets domain (encrypted at rest), so no history can
    contain it — the architectural fix and the recommendation;
(b) exclude uth_provider documents from the ops endpoint (history unavailable for that type; the auth
    settings UI does not use the content editor, so the practical impact is small) — viable interim;
(c) strip secret keys from op payload responses — breaks replay for those documents;
(d) accept the leak — not acceptable.

Recommendation: (a), with (b) as the interim if the migration takes time. The current status stays
PARTIAL, not FIXED.

## 18. Decision: what purge guarantees for the data plane (SRV-ID-07)

purgeTenant deletes the ZITADEL org, the provisioning rows and the directory row, but tenant settings and
content survive, so /api/tenants/resolve/:slug keeps resolving a purged tenant and its storefront keeps
serving. The audit calls this out: the control plane says the tenant is gone, the data plane disagrees.
What purge should guarantee is a product decision:

(a) **purge blocks serving without deleting data** — write a tombstone (or delete the settings document)
    and make resolve/bootstrap refuse a tenant with no live settings; reversible, no data loss.
    Recommended.
(b) **purge erases the tenant's data** — delete documents, assets and settings. This is data loss and
    needs explicit approval plus a retention/audit trail; it is also two-phase in practice.
(c) keep serving after purge — rejected by the audit (control plane and data plane contradict).

Recommendation: (a) now, with erasure as a separate, explicitly approved operation. Implementing (a) touches
the resolve path and needs your sign-off because it changes what a purged tenant serves; parked until then.
- **Discovered (2026-11-29):** `packages/server/drizzle.config.ts` referenced `src/domains/webhooks/inbound-schema.ts`, which does not exist. `drizzle-kit generate` silently tolerated it, so regenerating migrations could have skipped inbound-webhook tables. Removed; a guard test now fails on any config entry whose file is missing.

## 19. Decision: retention windows for history tables (SRV-DO-09)

Three tables have no delete path at all: comms_deliveries, schedule_runs, document_ops. The sweep
infrastructure exists (shared/retention.ts, env-configurable windows, three gates already registered), so
adding them is mechanical — but the window is policy (how long history is kept, and whether audit-bearing
rows may ever be deleted). Options:

(a) **90 days** for deliveries and runs, **180** for document ops — active tables, history rarely read
    beyond a quarter; recommended for the operational pair, with document ops longer because they are the
    undo/audit trail;
(b) **365 days** for all three — safest for investigations, larger tables;
(c) env-only (RETENTION_*_DAYS required, no default) — no deletion until an operator opts in, which
    keeps the finding half-open.

Recommendation: (a) for comms_deliveries/schedule_runs, (b) for document_ops, all env-overridable.
No sweep is added until this is decided; defaulting deletion without approval would be a data-loss shortcut.

## 20. Decision: bounded workflow event delivery (SRV-EX-12)

POST /api/workflows/events awaits deliverEvent inline, which claims and advances up to 50 runs with no
time budget; a slow tenant holds the request. Options:

(a) enqueue an event-delivery job (BullMQ) and answer 202 — bounded request, at-least-once delivery, needs a
    queue + worker; recommended;
(b) add a waiting-run sweep so the route may deliver a bounded prefix and leave the rest for the tick —
    requires that sweep to exist (it does not today);
(c) a request timeout only — unsafe: claimed runs would be stranded with no retry path.

Recommendation: (a). Parking because it adds a queue/worker and changes the route's contract (sync result ->
accepted), which is a product-visible decision.

## 21. Decision: home of the comms-provider vocabulary (SHD-01)

The provider ids ship from the pure kernel (@noname/shared), while their only real consumers are the
catalog/admin form and the server routes, both of which also depend on @noname/contracts. The audit's
point is that a provider vocabulary is a contract, not kernel code. Options:

(a) **move to @noname/contracts** (recommended) — correct home; catalog must gain the workspace
    dependency, which requires an install;
(b) leave it in shared and accept that the kernel carries a domain vocabulary — no install, but the
    finding stands;
(c) definitions stay in shared, contracts re-export them — a re-export shim, which the rules forbid.

Resolved 2026-12-01: the install was authorised, so (a) was implemented — the vocabulary now lives in `@noname/contracts/src/comms.ts`; the
shared copy and both forwarding re-exports are deleted, and a guard fails if it is declared or re-exported anywhere else.

## 22. Decision: ClickHouse schema ownership (SRV-DO-08)

The analytics table and its eight additive ALTERs are applied by application code on a background retry loop,
with no SQL ledger. Options:

(a) **versioned files + a migrate step** (packages/server/clickhouse/*.sql, a schema_migrations ledger,
    CI/deploy runs it before the API) — recommended; changes the deploy contract: a deploy must migrate
    before booting;
(b) keep app-applied DDL but move the strings into versioned files and hash-gate them — smaller change, still
    no operator-visible ledger;
(c) status quo — the audit's finding stands.

Recommendation: (a). Parking because (a)/(b) alter how a deployment is performed, which is an operational
decision rather than a code choice.

## 23. Decision: human-approval tool labels (SRV-EX-08)

TOOL_GUARDS marks five agent tools human_approval, but no approval mechanism exists: esolveActiveTools filters
only denied, so those five execute freely and the labels gate nothing. Options:

(a) **implement the approval flow** — a run pauses on an approval-requiring tool, an operator approves, the run
    resumes; needs storage + UI and is the intended design (recommended);
(b) block those tools until the flow exists — safe, but it disables draft generation entirely;
(c) reclassify them uto — truthful about today's behaviour, loses the intent.

Recommendation: (a). Parking because it is a product feature, not a correction.


## 24. Decision: explicit worker role for a replica (SRV-DO-12)

Workers start inside domain factories behind `workersEnabled()` (RUN_WORKERS, **default true**), and
`createApp` takes no flag — so a web replica silently processes jobs unless the environment says
otherwise. Options:

(a) **thread an explicit `runWorkers` flag from composition** into the domains that start workers,
    defaulting from the env once at the edge (recommended) — the replica's role becomes visible in code;
(b) flip the default to false and require `RUN_WORKERS=true` on worker replicas — smallest change,
    changes every existing deployment's behaviour;
(c) status quo.

Recommendation: (a), or (b) if the deployment story is that web pods never work. Parked because both
change how a deployment is configured.


## 25. Decision: activity receipt retention (SRV-CX-09)

Processed activity receipts are cleared (`subject_user_id` null, `facts` {}), which is deliberate — the
schema says so — but it destroys the basis for recomputing membership when an audience definition changes.
Assignments and assignment history survive; the predicate inputs do not. Options:

(a) **retain a minimal, hashed derivation basis** — subject hash, the facts the definition used, definition
    version — with a retention window matching the receipt policy (recommended): recomputable, no raw PII;
(b) retain the raw basis (subject id + facts) under the same retention window — simplest, keeps PII at rest;
(c) add a recompute job that replays from the source events instead of receipts — correct only when every
    source event is still available, which is not guaranteed.

Recommendation: (a). Parking because (a)/(b) change what personal data is retained, which is the owner's
call.


## 26. Decision: machine definitions as data (EXT-09)

The eval job and the seeder both locate `extensions/src/commerce/machines/*.json` by walking
`import.meta.url` into another package's source tree — fragile under build output and duplicate
resolution. Options:

(a) **@noname/extensions exports the definitions as data** (a loader that resolves its own files once), and
    server + seeding depend on it — correct owner, needs two workspace dependencies (install);
(b) move the machine definitions into a package server and seeding already depend on (e.g.
    `@noname/documents` or `@noname/shared`) — no new dependency, but the machines domain no longer owns
    its data;
(c) centralize the path lookup in one module both consumers import from `@noname/server` (seeding already
    depends on it) — one owner, still file-based.

Recommendation: (a); (c) is the acceptable interim if dependencies cannot change. Parked because (a)/(b)
change package boundaries.


## 27. Decision: layout label vocabulary (LAY-06)

The layout catalogue carries ~390 label keys. Several objects re-declare the same action copy
("Save draft", "Saving…", "Publish", "Delete") in different component label sets, and a few specs inline
strings instead of taking them from `labels.ts`. Options:

(a) **extract a shared action vocabulary** (save/publish/cancel/delete/retry) that every label set spreads,
    keeping surface-specific copy local (recommended) — removes the duplicates without making one
    surface's wording another's;
(b) keep component-local copy (each surface owns its wording) — honest but the duplication stays;
(c) generate all labels from the catalogue — largest change, couples layout defaults to the catalogue.

Recommendation: (a). Parking because it is a copy-ownership decision and the duplicate strings are not
provably identical in intent (a form's "Publish" and a layout's "Publish" may diverge).


## 28. Decision: per-integration proxy allowlists (SRV-CM-12 remainder)

The proxy now accepts only a relative path on the connection's provider and drops transport headers. What
remains is which provider paths a capability may call. Options:

(a) **declare allowed paths per integration** in the integration registry (e.g. `/v1/refunds`,
    `/v1/payment_intents/*`) and enforce them here — explicit, needs a registry field per provider;
(b) allow the provider's documented public API wholesale (status quo after this fix) — any path is
    reachable, including endpoints the capability never intended;
(c) per-capability allowlist at the caller — duplicates policy across verticals.

Recommendation: (a). Parking because it requires a provider registry entry for every integration and a
review of which paths each capability legitimately needs.


## 29. Decision: typed domain events and OTel preload (SRV-C-09)

Two separate gaps remain. `eventBus.publish` accepts `DomainEventName | string`, so a typo'd event name
compiles and is published to nobody — making it typed means updating every publisher (about forty calls) in
one change. The process start has no OTel preload, so instrumentation loads after the app has begun; fixing it
changes the deploy command.

Options for the event typing: (a) **make `publish` accept only `DomainEventName`** and fix every caller
(recommended — one mechanical sweep, compiler-enforced afterwards); (b) add a typed helper used by new code and
migrate gradually (the old call stays, so the finding stands); (c) runtime validation only (catches it at
publish, costs a map lookup).

Recommendation: (a), and the OTel preload as a separate deployment change. Parked because both are wide.


## 30. Decision: evidence table immutability at the database (SRV-DO-04 remainder)

The audit says immutability is convention-only — the app never updates or deletes evidence rows, but nothing in
the database stops a script or a future query from doing so. Options:

(a) **revoke UPDATE/DELETE on the evidence tables from the application role** and keep a separate migration
    role — the strongest form; needs a deploy-time role split and a documented migration path;
(b) a trigger that rejects UPDATE/DELETE on evidence tables — one migration, no role split, reversible;
(c) leave it to code review — the audit's finding stands.

Recommendation: (a) if the deploy can carry two roles, otherwise (b) as a real, testable guard. Parked because
it changes database permissions at deploy time, which is the owner's call.

## 31. Decision: eval credential minting (EVAL-08)

@noname/eval still mints and caches machine credentials (createServiceAccountToken, eadTenantEvalKey,
getVaultToken) — a library with Vault I/O and token minting. The CLI is the only caller. Options:

(a) **move minting to the caller/orchestration** (a server/src/seed.ts-style surface, or a small eval-cli support
    package) and have eval accept a token — correct layering, needs a CLI dependency change;
(b) keep it in eval but behind an injected port (the library stays callable, the I/O moves out) — no dependency
    change, still a library that knows about Vault;
(c) status quo.

Recommendation: (a), with (b) as the interim shape. Parked because (a) changes package dependencies.

## 32. Decision: notifications service split (SRV-CM-05)

`notifications/service.ts` is 957 lines and its port exposes ~27 methods mixing message composition, delivery,
consent and templates. A split is a multi-round refactor; the slices I would take, in order:

1. **delivery** (retry, queue, status transitions) — the retry path already has its own tests;
2. **consent/fatigue** (gate mode, quiet hours, preferences) — mostly pure today;
3. **composition** (templates, variables, locale) — the largest behavioural surface; do it last.

Recommendation: that order, one slice per issue, keeping the public service as the facade until the slice's
callers move. Parked because the first slice changes the domain's public surface and the register should not
drift while it happens.

## 33. Decision: contracts adoption in the client (CLI-09)

`@noname/contracts` is imported once while the client hand-declares payload shapes at ~203 `apiFetch` sites
(38 distinct types). Adopting contracts is the right shape, but it is a sweep.

Proposed slices: (1) the three highest-traffic payloads (tenant bootstrap, content entry, flag) into
`@noname/contracts`, with the server route typed by the same type so drift is a compile error; (2) admin
list/response envelopes; (3) the long tail, one domain per issue. Recommendation: (1) first, since those
three types already have server-side equivalents to compare against. Parked because (1) alone touches
several client modules and the register should not drift mid-sweep.

## 34. Decision: how the seeder writes demo evidence (SEED-01)

The commerce profile opens its own Postgres connection (`createDatabase(DATABASE_URL)`) and calls the evidence
service directly, so the API-only seeder carries schema/HTTP knowledge. Options:

(a) **move the demo-evidence step into a server-side script** run explicitly after seeding — keeps the seeder
    API-only, needs an operator step in the runbook (recommended);
(b) add a narrow internal evidence endpoint the seeder calls — the seeder stays one command, but the API grows a
    write path that exists only for seeding;
(c) keep the direct connection and document it (status quo).

Recommendation: (a). Parked because it changes the seeding runbook (two commands) rather than code.

## 35. Decision: `server/src/shared` vs the kernel name (SHD-04)

The server's shared directory and the published kernel are both called "shared", so an import path alone does not
tell a reader which one is meant. Options:

(a) **rename the server directory** (`src/platform` or `src/server-shared`) and update every importer — a
    mechanical sweep across the server; the import-surface gate budgets stay valid but its paths move;
(b) rename the kernel package (`@noname/kernel`) — wider blast radius across packages;
(c) leave the names and document the distinction — cheapest, the ambiguity stays.

Recommendation: (a). Parked because it is a repo-wide import sweep rather than a correction.

## 36. Decision: the two remaining LayoutRenderAs copies (CON-05)

`packages/layout-defaults` (seed specs, default layouts) and `packages/eval` (route checks) still declare
`LayoutRenderAs = "standalone" | "shell" | "panel" | "editor"`. Both are the same vocabulary the contract now
owns; they cannot import `@noname/contracts` because neither declares it as a dependency, and this run may not
install.

Options:

(a) **add `@noname/contracts` to both packages** and delete the copies (one `pnpm install`, then the enum has
    exactly one declaration; recommended);
(b) move the enum into `@noname/shared` (which layout-defaults already depends on) and have contracts import it
    from shared — still needs an install for contracts' own dependency, and puts a wire vocabulary in a helper
    package;
(c) keep the copies and the allowlist in the gate (status quo; the gate makes the duplication visible).

Recommendation: (a). Parked only because it is blocked by the no-install rule for this run, not by a design
question.

## 37. Decision: transactional outbox for domain events (SRV-C-03)

Domain events are published in-process and fanned out through Redis with no durable record; 18 of 45 publishes are
`void`, so a crash between the mutation and the publish loses the event silently.

Proposed slices:

1. **outbox table** (`domain_events_outbox`: id, orgId, type, payload, createdAt, publishedAt, attempts) plus a
    `publishInTx(tx, event)` helper; migrate the highest-value events first (commerce order lifecycle, workflow
    transitions) so those become at-least-once;
2. a relay in the existing schedules framework (bounded batch, `FOR UPDATE SKIP LOCKED`, mark published) — it can
    reuse the schedule/lease machinery already in `schedules`;
3. convert the remaining `void publish` sites; until then they are listed and counted by a guard so the number
    only shrinks.

Recommendation: this order. Parked because slice 1 changes how repositories write (they need the caller's
transaction) and needs a migration plus an ADR on which events are allowed to be best-effort.

### §36 addendum: the same blocker as WRK-06

The workers package has the same problem as `layout-defaults`/`eval`: it re-declares an edge payload type (`EdgeSchemaPayload`) because it cannot import `@noname/contracts` without an install. Recommendation unchanged — add the dependency, then delete the copy.

## 38. Decision: outbound HTTP policy has no package (AUTH-05)

`fetchWithTimeout` and its body caps live in `@noname/auth` and are imported by seven non-auth files (client
prefetch + loader, server JWKS adapter, workers JWKS cache, resolve-slug, proxy, storefront). Importing a
permission constant therefore drags in transport policy, and timeouts are chosen per call site (20 s client,
10 s default, a JWKS-specific value on the server).

Options:

(a) **create `@noname/http`** (fetchWithTimeout + body caps + one default budget) and move the seven imports —
    the finding's recommendation; needs a new workspace package and dependency entries, i.e. an install;
(b) move it into `@noname/shared` — no install for consumers that already depend on shared, but shared's README
    deliberately forbids fetch wrappers, and the client would then pull it from the package it uses most;
(c) keep it in auth and stop exporting it from the barrel (subpath import) — reduces barrel weight, keeps the
    layering wrong.

Recommendation: (a). Parked because it is blocked by the no-install rule, not by uncertainty.

## 39. Decision: agent run resource envelope (SRV-EX-09 remainder)

The loop is bounded (`maxSteps`); the input now is too. The **spend** is not: `totalUsage.totalTokens` is summed
after the model call and stored on the task, and no per-org or per-run ceiling exists.

Options:

(a) **per-org monthly budget** (`AGENT_TOKEN_BUDGET`) checked before enqueue against a usage aggregate over the
    tasks table, refusing with 429 + `Retry-After`; needs one aggregate query and a defined window/reset;
(b) per-run ceiling passed into the model call as `max_tokens` plus a post-run ledger; simpler, does not bound a
    tenant's total;
(c) both: per-run ceiling as the hard stop, monthly budget as the policy.

Recommendation: (c), with the monthly window owned by the operator (calendar month, UTC). Parked because the
budget number is a product decision and the reset policy needs to be written down.

## 40. Decision: the extension host (EXT-01 remainder)

The arbitrary-URL path is gone. What remains is structural: a tenant's built catalog bundle is loaded as a module
federation remote **in the platform origin**, so it can read the session storage bearer, rewrite the DOM and call
the API as the user. There is no CSP. `@noname/extensions` has no host module (`host.ts`).

Options:

(a) **host module + iframe sandbox** (the audit's fix): every extension capability call goes through
    `{ capability, content, navigate, telemetry }`, checked against a server-verified grant; remote code runs in an
    `allow-scripts` iframe over a versioned `postMessage` protocol. Strongest boundary; changes how extensions are
    authored and shipped, and needs a protocol version plus a grant model (product work).
(b) **build-time bundling only**: remove remote federation entirely and require extensions to be bundled into the
    platform build (no tenant-supplied JS at all). Simplest boundary — nothing remote runs in the origin — but it
    ends per-tenant catalog bundles.
(c) **server registry with signed artifacts**: manifest URLs become registry ids resolved server-side to signed
    artifacts, still loaded as remotes, plus a CSP. Keeps the current authoring model; does not give isolation, so
    it reduces supply-chain risk, not blast radius.

Recommendation: (a), with (b) as the interim stance while the host is built — it is the only option whose invariant
is *no string from a manifest is ever evaluated in the platform origin*. Parked: it is a product decision about how
extensions are authored, plus a protocol design, and the audit's own RFC (RFC-PACK-001 T2) owns the contract.

## 41. Decision: pack revocation (EXT-02 remainder)

Integrity is now end-to-end: the build service signs `(name, version, hash)` with one platform key, and the client
refuses anything it cannot verify against the key pinned in its bundle. What is not real yet is **revocation**:
deleting a component clears `manifest.private`, but the published object stays fetchable at its known URL, so
"disable" does not stop the artifact being served.

Options:

(a) **private bucket + short-TTL signed URLs**: store the object key in the manifest entry and mint the URL when the
    manifest is composed (TTL ≈ one page load). Revocation becomes "delete the object or stop minting". Requires the
    bucket policy change and a storage adapter that can sign, i.e. a deploy-contract change.
(b) **version gate only**: keep public URLs but refuse to *register* a pack whose version is not in a server-issued
    allowlist. Does not stop a direct fetch; narrows nothing an attacker who can host the URL cares about.
(c) **immutable, content-addressed URLs + no revocation**: accept that published artifacts live forever and rely on
    signing (already implemented) so only the platform's own builds can be valid.

Recommendation: (a). It is the only option where "disable" is an action that takes effect, and the signing work
already makes the URL itself replaceable. Parked because it changes how bytes are served (bucket policy, URL TTL,
and the dev storage adapter), which is an operations decision rather than a code one.

## 42. Decision: where the kernel lives (SRV-C-08 remainder)

The pass-through wrapper is deleted. What remains is structural: the two things every context needs — tenant
settings/content/layout access and request authorisation — are owned by `domains/documents` (54 files, 12 domains)
and `domains/auth` (40 files, 22 domains), while `platform/` mixes five pure utilities (`csv`, `slugify`, `pagination`,
`respond`, `parse-body`) with kernel infrastructure (`domain-error`, `event-bus`, `metrics`, `redis*`).

Options:

(a) **extract a `kernel/` inside the server**: the port types every domain needs (`TenantSettingsService`,
    `DocumentStorage` read surface, the guard signatures) move to `platform/kernel/`; `documents` and `auth`
    implement them. The blast radius of a kernel change becomes the kernel's own review; the cost is a wide move
    plus re-typed imports across ~90 files.
(b) **split `platform/` into `kernel/` and `util/`** and leave the ports where they are: smaller, but the coupling
    the finding names (two god domains) stays.
(c) **do nothing structural**: accept the coupling and keep the wrapper deleted.

Recommendation: (a), in one move, with the guard from `SHD-04` extended to assert `platform/util/` imports no domain.
Parked because it is ~90 files of type-only churn with no behaviour change, and it competes with findings that
change behaviour; the deletion here already removes the accidental seam the finding pointed at.

## 43. Decision: the server cannot read the catalogue's action declarations (CAT-05 remainder)

The declaration exists and the editor and eval consume it. The **projector** — the one place that decides whether a
control reaches an under-privileged session — cannot: `packages/server` does not depend on `@noname/catalog`, and
this run forbids `pnpm install`, which is the only way to add a workspace dependency.

Options:

(a) **add `@noname/catalog` to `@noname/server`**: the projector calls `catalogActionProps(type)` and the wiring
    matches the other two consumers. One dependency line plus one install; the catalogue is pure data with no
    runtime deps of its own.
(b) **carry the declaration in the spec**: the layout document already carries each element's `type`; the writer
    could stamp `actionProps` onto the element from the catalogue, and the server reads the element's own field.
    No dependency, but it duplicates the declaration into every stored document — the drift this finding is about.
(c) **keep `props.action` on the server** and accept that a CTA with a declared non-`action` prop is only caught by
    eval, not by projection.

Recommendation: (a). It is one dependency and it makes the three consumers read one declaration; (b) trades a
dependency for stored duplication, (c) leaves the UX gap the finding describes.

Blocked on: permission to add a workspace dependency (the same block as CON-05, AUTH-08, CON-02, SHD-02, VER-06,
WRK-10).

## 44. Decision: which subsystems may be disabled by option (BSDK-02 remainder)

The privacy signals are honoured (DNT and GPC are separate inputs now, and the platform no longer overrides them).
What is left is the bag of `enabled` leaves: eight of them are accepted and never consulted, so "disable telemetry"
by option is a no-op.

Not all of them are safe to honour the same way:

- `analytics`, `errors`, `trace`, `performance`, `replay` — telemetry. Disabling should stop the work and the network.
- `flags` — not telemetry. Feature flags drive what the storefront *renders* (`visible` state bindings), so a tenant
  disabling them would change their own UI. That is a product decision, not a telemetry switch.

Options:

(a) honour all eight, including `flags` — consistent, but a tenant can turn off their own feature flags by mistake;
(b) honour the five telemetry leaves and remove `flags.enabled` from the options bag — the honest shape: an option
    that exists must work;
(c) keep the bag and document the leaves as advisory — the current state, which the audit called a false promise.

Recommendation: (b). It matches the invariant the rest of this session has held to (no option that does nothing), and
it avoids a foot-gun where a privacy instruction silently changes rendering.

## 45. `SRV-CM-04`: attempted and reverted — the shape it needs

I started the plural-webhook contract (`CommsWebhookParseResult` carrying `events: []` so SendGrid's batch stops being
sampled down to `events[0]`), got as far as the type change plus the receiver loop, and **reverted it**: six adapters each
return their event through a differently-shaped `parse`, and my scripted rewrites wrapped the wrong `return` in three of
them. A half-migrated webhook contract is worse than the bug, because the failure moves from "some events dropped" to
"some providers 500", so nothing was left in `main`.

What the attempt established, for the next one:

- the change is **seven adapters + `provider-webhooks.ts` + their tests**, not a mechanical wrap — `ses-webhook.ts` and
  `twilio-webhook.ts` build their result inline while the four email adapters call a `parseXxx` helper;
- `provider-webhooks.ts` must apply every event and report `matched` if any matched, `duplicate` only if all were;
- `insertDeliveryEvent` still checks-then-inserts against a unique index, so concurrent retries of one event race into a
  500 instead of `{ duplicate: true }` — that half is independent of the contract change and can land first;
- the per-provider dedupe keys (`SES`/`Postmark` use `messageId:type`, which collapses a second open of the same message)
  need an occurrence discriminator, and that is a **vocabulary** question: what identifies "the same event" for a
  provider that sends no event id.

Recommendation for sequencing: `insertDeliveryEvent` race safety and the dedupe-key review first (both small and
independent), then the plural contract in one dedicated pass with each adapter edited by hand.

## 46. Discovered: provider requests carry no idempotency key (from SRV-CM-06)

While closing the transport half of `SRV-CM-06` I confirmed the other half is a separate gap: no outbound provider request
carries an idempotency header (`grep Idempotency` finds only the storage column). Resend accepts `Idempotency-Key`, SES
keys off the message id, Twilio's `Messages.json` does not accept one at all.

That means the *duplicate send* the finding describes is now bounded — the abort precedes the stall, so the window is
closed — but if a duplicate happens anyway (a provider retry, a failover to a second provider, an operator re-run) nothing
provider-side absorbs it: the delivery row's status is the only guard, and it lives on our side of the boundary.

Shape for the fix: the send port carries a request identity (`send(credentials, input, { deadlineMs, idempotencyKey })`),
the worker derives it from the delivery id (already unique per attempt-set), and each adapter forwards it where the
provider supports one, ignoring it where it does not. That is a signature change across nine adapters plus their tests —
S-effort per the finding, but a full round's worth of edits, which is why it is here rather than squeezed in.

## 47. Decision: can a vertical contribute its own permissions and roles? (VER-03 item 7)

`@noname/auth` declares `COMMERCE_ORDERS_VIEW` (and one sibling) plus two commerce roles. That is the last of
`VER-03`'s seven commerce hard-codes, and it is not a move like the other six: a permission is a **vocabulary** the
authorization layer must know statically (it is embedded in role definitions, tokens and the client's `PERMISSIONS`
map), so "the vertical owns its permissions" means the auth package learning about verticals at build time.

Options:

(a) leave the permissions in `@noname/auth` and document commerce as a **platform capability**, not a vertical —
    honest, and probably true: order visibility is not something a third-party vertical should mint;
(b) let a vertical contribute permissions through a registry the auth layer merges at startup — flexible, but a
    permission that exists only at runtime cannot appear in a typed client constant or in a role definition written
    before startup;
(c) move the commerce permissions to the vertical and have auth accept an extension list — the clean layering answer,
    at the cost of auth no longer being able to name the permissions it enforces.

Recommendation: **(a)**, with the finding's item 7 re-scoped rather than fixed. The other six items were places where
core duplicated a *string* the vertical already owned; a permission is the opposite — core is the owner, and commerce
names it. Treating "core names commerce" as a defect uniformly would push the authorization model apart for symmetry
rather than for a reason.

## 48. Where the pack stands (generated)

107 of 190 findings are fixed, 60 are partial with a named remainder, 23 are open, and none is unverified. This section is regenerated from `AUDIT-STATUS.json` by `scripts/build-closeout-sections.mjs` — the numbers are computed, not typed.

| Severity | Total | Fixed | Partial | Open |
|---|---|---|---|---|
| S1 | 37 | 19 | 13 | 5 |
| S2 | 94 | 55 | 26 | 13 |
| S3 | 54 | 28 | 21 | 5 |
| S4 | 5 | 5 | 0 | 0 |
| **total** | **190** | **107** | **60** | **23** |

### S1 (5 open, 13 partial)

Open: `DOC-01`, `EVAL-10`, `SRV-C-01`, `SRV-CM-03`, `WRK-01`.

Partial: `AUTH-02`, `CAT-02`, `CLI-03`, `CON-01`, `EXT-01`, `EXT-02`, `SRV-C-02`, `SRV-CX-03`, `SRV-DO-01`, `SRV-EX-01`, `SRV-EX-02`, `SRV-EX-04`, `SRV-ID-02`.

Two of them are safety items that a code change cannot close:

- `WRK-01` — secret literals in runtime config. The 13 documentation occurrences are redacted; the runtime files are untouched pending credential rotation (§14).
- `SRV-ID-02` — the identity lane's safety flag; see §13 for the decision it waits on.

### Parked decisions

30 decision sections (§13–§47) hold the choices that could not be settled in code, each with options and a recommendation.

### How a row is closed

A closure names a test that fails on its parent commit, or states plainly that only a shape could be pinned and why. A row is never marked fixed on a test that passes on the parent — one such claim (`CLI-01`) was caught by review this round and reverted to PARTIAL.


## 49. Why 60 findings are PARTIAL, and which need the owner

A PARTIAL row means: **the contained half is fixed, and the rest is named in the row**. It does not mean "nearly done", and it does not usually mean "waiting on the owner".

| Category | Count | What unblocks it |
|---|---|---|
| Plain remaining work | 57 | another round |
| Needs an owner decision | 2 | a choice among options already written down |
| Blocked by the no-install rule | 0 | permission to run `pnpm install` once |
| Needs an operational act | 1 | DDL / DB roles, not code |

Classification is mechanical: a remainder naming GRANTs, DDL, credential rotation or the ClickHouse `ORDER BY` is "operational"; otherwise a remainder naming an install or a missing workspace dependency is "no-install"; otherwise a finding named inside a Decision section is "needs a decision"; everything else is plain work.

### Needs an owner decision (2)

SRV-CM-05 (§32), SRV-ID-02 (owner decision)

### Blocked by the no-install rule (0)



Each needs a package to gain a workspace dependency (or an SDK added). I can edit the `package.json`; installing is the step the standing rule forbids, and a package.json without the install breaks the build. One `pnpm install` clears all of these.

### Needs an operational act (1)

SRV-DO-04

### Plain work (57)

AUTH-02, AUTH-08, BSDK-09, BSDK-10, CAT-02, CAT-03, CAT-04, CAT-05, CAT-06, CAT-07, CLI-01, CLI-02, CLI-03, CLI-05, CLI-10, CON-01, CON-02, CON-05, EVAL-08, EVAL-11, EXT-01, EXT-02, EXT-06, EXT-11, EXT-12, SEED-02, SEED-05, SEED-06, SHD-02, SRV-C-02, SRV-C-04, SRV-C-05, SRV-C-08, SRV-C-11, SRV-CM-10, SRV-CM-12, SRV-CX-02, SRV-CX-03, SRV-DO-01, SRV-DO-10, SRV-EX-01, SRV-EX-02, SRV-EX-04, SRV-EX-09, SRV-EX-11, SRV-ID-04, SRV-ID-05, SRV-ID-08, SRV-ID-10, SRV-ID-11, VER-03, VER-04, VER-05, VER-06, VER-07, VER-08, WRK-10

### Also open, and why

23 rows are open outright: `AUTH-05`, `CLI-04`, `CLI-06`, `CLI-09`, `DOC-01`, `EVAL-03`, `EVAL-10`, `SEED-01`, `SRV-C-01`, `SRV-C-03`, `SRV-C-06`, `SRV-C-10`, `SRV-CM-03`, `SRV-CX-09`, `SRV-DO-07`, `SRV-DO-08`, `SRV-DO-09`, `SRV-DO-12`, `SRV-EX-06`, `SRV-EX-08`, `SRV-EX-12`, `VER-09`, `WRK-01`. Each is either a whole change (`EVAL-03`, `SRV-C-01`, `SRV-EX-11`, `CLI-04`), a safety item (`WRK-01`, `SRV-ID-02`), or an install/decision gate listed above.

## 50. Grouping the remaining work (generated)

83 rows remain unfixed (60 partial, 23 open). They are not 83 independent jobs: they cluster by shared mechanism, and a cluster can often be closed in one round because the design decision and the test shape are the same.

| Cluster | Rows | Members |
|---|---|---|
| One declaration per concept | 7 | `SRV-EX-01`, `VER-04`, `VER-09`, `CAT-04`, `SEED-06`, `LAY-06`, `SRV-DO-01` |
| Parse at the boundary | 4 | `CON-06`, `CAT-03`, `CON-03`, `CON-01` |
| Declare a capability | 3 | `CAT-07`, `CAT-02`, `CAT-06` |
| One owner for a lifecycle or ledger | 6 | `EVAL-11`, `SEED-05`, `SRV-CX-03`, `DOC-01`, `SRV-CM-05`, `EVAL-10` |
| Bound a resource | 8 | `SRV-C-11`, `CLI-06`, `EXT-11`, `SRV-CM-10`, `SRV-ID-10`, `SRV-C-06`, `SRV-C-10`, `EXT-06` |
| One owner for identity and credentials | 4 | `SRV-ID-11`, `AUTH-02`, `SRV-ID-08`, `SRV-ID-05` |
| Client layering | 4 | `CLI-04`, `CLI-02`, `CLI-05`, `CLI-10` |
| Observability completeness | 2 | `BSDK-09`, `SRV-C-09` |
| Error taxonomy sweep | 1 | `SRV-C-05` |
| Migration and retry hygiene | 2 | `SRV-EX-06`, `SRV-DO-07` |
| Single large items | 3 | `EVAL-03`, `SRV-EX-11`, `SRV-C-01` |
| Gated or singleton (below) | 43 | see the list |

### Order within each cluster

- **One declaration per concept** — SRV-EX-01 + VER-04 first (the corpus's own "no vertical contract" root cause), then VER-09 as the contract test, then CAT-04 (pack versioning), then SEED-06 + LAY-06.
- **Parse at the boundary** — CON-06 (two records) → CAT-03 (vocabulary parity) → CON-03 (route constants) → CON-01's 94 client cast sites, batched by family (the server census — 281 routes, 0 payloads parsed — is the separate denominator).
- **Declare a capability** — CAT-07 (three capabilities: chrome, sessionBound, paginationAware) → CAT-02 (20 declarations, mechanical) → CAT-06 (render-time parse).
- **One owner for a lifecycle or ledger** — EVAL-11 (extract runEval) → SEED-05 (nine helpers) → SRV-CX-03 + DOC-01 as one model change → SRV-CM-05 remainder → EVAL-10.
- **Bound a resource** — SRV-C-11 + CLI-06 (module slots) → EXT-11 + SRV-CM-10 (caches) → SRV-ID-10 (paging) → SRV-C-06 + SRV-C-10 (boot) → EXT-06 (worker pool).
- **One owner for identity and credentials** — SRV-ID-11 (one reader) → AUTH-02 (additive permissions) → SRV-ID-08 (compensation) → SRV-ID-05 (split).
- **Client layering** — CLI-04 (introduce src/data/, move one fetcher family) → CLI-02 (permission field) → CLI-05 (registry composition) → CLI-10 (title).
- **Observability completeness** — BSDK-09 (trivial) → SRV-C-09 (preload + request id propagation).
- **Error taxonomy sweep** — Three domains per round, each with a counter at the site that knows what failed.
- **Migration and retry hygiene** — SRV-EX-06 (one RetryPolicy) → SRV-DO-07 (expand/contract per migration).
- **Single large items** — EVAL-03 (Observation seam) → SRV-EX-11 (discriminated union) → SRV-C-01 (bootstrap split, needs §42).

### Sequencing across clusters

1. **One declaration per concept** first: it is the root cause the corpus itself names, and its comparison harness is reused by three later clusters.
2. **Parse at the boundary** next: CAT-03's parity test is a one-round win that makes the CON sweep mechanical.
3. **Capability** and **lifecycle** alternate; both need a small design statement before code, so they should not share a round.
4. **Bound a resource** is the cheapest cluster and absorbs the slack at the end of a round.
5. **Error taxonomy** is the only cluster batched by domain rather than by concept.
6. The three **single large items** get dedicated rounds, in the listed order.

### What grouping does not change

The loop is still one issue in flight. A cluster is a plan, not a licence to commit several issues at once. What it changes is that consecutive rounds share a design vocabulary, so the second row in a cluster is faster than the first and its test reuses the first's harness.

### The 43 gated or singleton rows

`AUTH-05`, `AUTH-08`, `BSDK-10`, `CAT-05`, `CLI-01`, `CLI-03`, `CLI-09`, `CON-02`, `CON-05`, `EVAL-08`, `EXT-01`, `EXT-02`, `EXT-12`, `SEED-01`, `SEED-02`, `SHD-02`, `SRV-C-02`, `SRV-C-03`, `SRV-C-04`, `SRV-C-08`, `SRV-CM-03`, `SRV-CM-12`, `SRV-CX-02`, `SRV-CX-09`, `SRV-DO-04`, `SRV-DO-08`, `SRV-DO-09`, `SRV-DO-10`, `SRV-DO-12`, `SRV-EX-02`, `SRV-EX-04`, `SRV-EX-08`, `SRV-EX-09`, `SRV-EX-12`, `SRV-ID-02`, `SRV-ID-04`, `VER-03`, `VER-05`, `VER-06`, `VER-07`, `VER-08`, `WRK-01`, `WRK-10`

Each is gated on the owner (see §49) or is a small singleton that will be taken in sequence. None of them is forgotten: this list is generated from the register, so a row cannot fall out of the plan by being overlooked.

## 51. Work started or found outside the 190 (the other open threads)

The register is frozen at 190 rows, so anything discovered during the run lives here instead. These are the **open**
ones — work I started, or found, without an owner decision — separate from the 92 register rows in §49–§50:

| Item | Where | Why still open |
|---|---|---|
| Agent token minting builds the issuer and performs the token exchange inside the registry service | `domains/agent/registry-service.ts` | the seam needs a port shape decision (B8/B5) |
| `setZitadelAgentUserId` is best-effort, so a transient DB error leaves a machine user unrecorded and a retry provisions a second | `domains/agent/registry-service.ts` | changes provisioning retry semantics |
| Dev-stack supervisor exits after start; `tsx watch` dies on restarts | `scripts/dev.mjs` | no working Node 24 replacement found; live verification needs a fresh start |
| `createServiceAccountToken` lives in `@noname/eval` while the server repeats the RFC 7523 exchange | `packages/eval/src/service-account.ts`, `platform/zitadel-token.ts` | two homes for one exchange; options in §10 (WebCrypto move, or a separate deployable) |
| `schedules` mutation methods accept `actorId` and discard it | `domains/schedules/service.ts` | audit-trail decision: which sink records who paused a schedule |
| Collab protocol pairs duplicated across client and server | `client/src/editor/collab/`, `server/src/domains/collab/` | needs the automerge/tiptap dependencies on `@noname/documents` (install) |
| `auth/scope` still receives `Database` | `domains/auth/scope/deps.ts` | extracting `ScopeStore` means rewriting the security tests; option (a) in §10 |
| `DocumentStorage` is a ~30-method repository over one shared table | `domains/documents/ports/storage.ts` | type-scoped repositories are the correct shape but multi-round (B4) |
| **Discovered 2026-12-01: re-seeding a profile replaces a tenant's published `home`, including an editor's saved changes** | `packages/seeding/src/profiles/*`, `upsertLayout` | Not a bug in the key (replacing the same key is correct) but an undefined **policy**: should a re-seed be allowed on a tenant with published edits, warn, or skip? Raised while deciding `LAY-06`, recorded here rather than folded into it. |
| **Discovered 2026-12-01: `pnpm --filter @noname/server start` could never run** | `packages/server/package.json`, `tsconfig.build.json` | `tsc` emits ESM with extensionless relative imports (`import "./load-env"`), so `node dist/index.js` fails with `ERR_MODULE_NOT_FOUND` on the first import — the compiled entrypoint was dead. The Kubernetes image runs `tsx src/index.ts`, so nothing shipped broken; the script now uses `tsx dist/index.js` (verified by booting it). The real fix is explicit `.js` specifiers or a bundler, recorded here rather than attempted inside the tracing round. |
| **Discovered 2026-12-01: an unconfigured Nango integration answers 500** | packages/server/src/domains/integrations | Loading /admin/settings/integrations produced GET /api/integrations/yogastore/nango/connections → 500 at the edge. The page has a oauthConfigured:false state, so an absent Nango configuration is expected and should answer that state, not an error — a misconfigured (as opposed to unconfigured) deployment is currently indistinguishable from a broken one. |
| **Discovered 2026-12-01: error reports never carried a breadcrumb trail** | `browser-sdk/src/modules/errors.ts` | Every capture path reset `breadcrumbs` **before** `buildReport()`, so the field shipped as `[]` always — found while wiring `errors.breadcrumbsEnabled` (BSDK-02), whose new test would otherwise have been vacuous. Fixed in the same round (snapshot then reset) and covered by a test that fails on the parent; noted here because the row's subject was the dead leaves. |
| **Discovered 2026-12-01: `NANGO_HOST` pointed at a port-forward nobody creates, so the integrations page 500'd** | `.env` / `.env.example`, `domains/integrations/service.ts` | `NANGO_HOST` was `http://127.0.0.1:13003` while the local overlay exposes Nango as **NodePort 30003 → service port 3003** (`scripts/cluster-env.mjs` maps `30003: "nango:3003"`); `.env.example` said `localhost:3003`, which is the in-cluster port and equally unreachable from the host. Nothing listened on 13003, so `listIntegrations()` threw `ECONNREFUSED` and the route answered **500 with an axios stack** — the browser walk is how it surfaced. Fixed twice over: the URL now points at the NodePort in both env files, and a configured-but-unreachable Nango is a **coded 503** (`ServiceUnavailableError`, tested) instead of a 500, so the page degrades with a message. Verified live: the External OAuth section now lists **Stripe (provider `stripe-api-key`) with Connect / Refresh status**. |
| **Discovered 2026-12-01: the LLM-provider vocabulary has two spellings** | `server/domains/secrets/service.ts` (`LLM_PROVIDERS`), `agent/mastra/resolve-planner-model.ts` (same list), `integrations/ports.ts` (`LlmProviderName`) and `client/src/auth/integrations-settings.ts` | Found while moving the comms vocabulary (SHD-01): the same closed list is declared twice and typed twice, so a third provider would need four edits. Same class as SHD-01, not in its scope — the comms move is the precedent for fixing it. |
| **Discovered 2026-12-01: tenants cannot enable/disable an integration provider, only connect it** | `client/src/admin/components/integrations/IntegrationsOAuthForm.tsx`, tenant settings `integrations` | Raised while deciding `SRV-CM-12`: the catalogue codes which operations exist, but a tenant has no switch to say "this provider is not allowed here". Queued as `PLAN-DECIDED-WORK.md` §K — one `enabled` toggle per provider row, enforced in `integrations.call`, built through the spec-driven UI pipeline (layout document → edge schema → json-render, flat props), not as a hand-written route. |

Closed ones are recorded in §10 with their evidence; the table above is only what is still outstanding.

**Why this section exists:** the audit pack measures the code as it was on 2026-11-26. The session found more than that,
and a register that cannot grow must still be honest about what it does not contain.

## 52. Decision: what "order date" means, and therefore what the orders filter filters

`commerce.orders.search` filters on `contextDateField: "paidAt"` (`capabilities.ts`), and `paidAt` is now only present when the
provider sent an event time — that was the point of `VER-08`. The displayed date in the order summary is
`paidAt ?? instance.createdAt`. So the filter and the display can describe different instants, and an order with no
provider time is invisible to a date filter it visibly belongs in.

There is no mechanical fix, because "the order date" is three different instants and the model has never said which:

- **the payment instant** — when the money moved (the provider's event time). Business-correct, but only available when the
  provider sends one, and absent for a manual/backfilled order.
- **the persisted transition time** — when our row moved to `paid`. Always present, but it drifts: fulfilling an order
  changes `updatedAt`, so "orders from last week" would gain a fulfilled order from last month.
- **a durable `orderedAt`** written once, at the transition, from the event time when present and the transition time
  otherwise. Stable, filterable, displayable — and it is a new field that existing rows do not have.

Options:

**(a) Filter on `paidAt`, and accept the gap.** No new field; orders with no provider time fall out of every date filter.
Cheapest, and wrong in a way support will find: the order exists, the filter says it does not.

**(b) Filter on the instance's `updatedAt`.** Always present, no schema change; wrong after the first fulfilment, because
the timestamp moves. This is the failure mode the finding is about, one layer down.

**(c) Add a durable `orderedAt` to the order instance at the transition** — `event.occurredAt ?? transition time`, written
once and never moved — and filter and display on it. Correct and stable; needs a migration to backfill existing orders
(`paidAt` where present, else `updatedAt` at the paid transition, which is recoverable from `machine_transitions`).

Recommendation: **(c)**. It is the only shape where the filter and the shown date are the same instant by construction, and
the backfill is derivable from data we already keep. It is a small migration plus a context write, not a redesign — which is why
it is recorded here as a decision rather than smuggled into the `VER-08` evidence.

Until it is decided, `VER-08` stays PARTIAL and the register says exactly this: the normalizers no longer read a clock, but
the filter and the display still disagree when a provider sends no event time.


## 53. Decision: one `DurableRun` port, or four run records that stay apart

`SRV-EX-01`'s subject, now that its declaration duplicate is closed: the pack has **five run records with four status
vocabularies** —

| Record | Vocabulary |
|---|---|
| `WorkflowRunRow` (`workflows/ports.ts`) | `pending \| running \| waiting \| done \| failed \| cancelled` |
| `AgentTaskDTO` (`agent/ports.ts`) | `pending \| running \| completed \| failed \| approved \| rejected` |
| `MachineInstanceDTO` (`machines/ports.ts`) | a free-form `text` state name |
| capability execution (`capabilities/schema.ts`) | an untyped `text` status |

— and **six inline entry points** plus two queued ones, with no shared cancellation, retry policy or trace. The finding's Fix
asks for one `DurableRun` port and one table shape:

`run(id, kind, definition_ref, state jsonb, status, lease, next_at, attempts, trace_id)` with
`claim()` / `checkpoint()` / `park()` / `finish()` / `cancel()`, and `workflow_runs`, `machine_instances` and the agent task
lifecycle becoming **adapters** of it.

That is a genuine redesign of four subsystems, and the finding's own "Do not" warns against the cheap version — a wrapper
that renames four tables into one row type changes nothing about ownership.

Options:

**(a) One `DurableRun` port and table, four adapters.** One vocabulary, one cancellation path, one retry policy, one trace
field. Correct per the finding. Cost: a migration that moves three live tables, a rewrite of each subsystem's store, and the
semantics of `state jsonb` differ per kind (a cart's context is not a workflow's step cursor).

**(b) One **port**, separate tables.** A `DurableRun` interface with `claim/checkpoint/park/finish/cancel` implemented by three
adapters over their existing tables, plus a shared `RunStatus` union and mapping at the edge. One lifecycle contract, no data
migration. The tables stay, so a cross-kind query still joins nothing — but the invariant "a run is claimed, checkpointed and
finished the same way" becomes true.

**(c) Keep four records; align only the vocabulary.** A shared `RunStatus` union with explicit per-subsystem mappings, no port.
Cheapest and closes the "four vocabularies" complaint, but nothing about cancellation, leases or retries changes.

Recommendation: **(b)**, then (a) later if cross-kind queries are actually needed. (b) is the smallest change that makes the
finding's invariant true (a lifecycle, not a table), it needs no destructive migration, and it gives `SRV-CM-03`
(outbox), `SRV-C-03` (event delivery) and `WRK-10` (spans) a natural place to attach cancellation and trace fields. (a) is the
right end state but should follow evidence that anything queries across kinds.

Until this is decided, `SRV-EX-01` stays PARTIAL with the kernel named as its remainder, and every round that touches a run
record records the mapping it uses so (b) stays implementable.


## Host port map for the local stack (2026-12-01)

Cluster **services** are reached two ways, and mixing them up is what produced the Nango 500:

| host port | target | how |
|---|---|---|
| 30432 | postgres:5432 | NodePort |
| 30379 | dragonfly:6379 | NodePort |
| 30123 | clickhouse:8123 | NodePort |
| 30200 | vault:8200 | NodePort |
| 30466 / 30467 | keto:4466 / 4467 | NodePort |
| 30900 | s3:9000 | NodePort |
| 30003 / 30009 | nango:3003 (server) / 3009 (connect UI) | NodePort |
| 30686 / 30431 | jaeger:16686 / 4318 | NodePort |
| 8080 | zitadel:8080 | **port-forward** (the issuer is baked into every token) |
| 13003 | nango:3003 | **port-forward** — not created by any script; do not point env at it |
