> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# `@noname/server` — audit (composition, shared kernel, cross-domain architecture)

> **Scope:** 542 non-test files, 53,028 lines under `packages/server/src` (491 files / 49,545 lines in
> `domains/`, 42 files / 2,213 lines in `shared/`, 992 lines in `bootstrap.ts`, 1 file in `types/`).
> **Date:** 2026-11-26. **Status:** analysis only; no code changed.
> Read with: [rubric](01-SEVERITY-RUBRIC-AND-TAXONOMY.md) · [root causes](02-SYSTEMIC-ROOT-CAUSES.md)
> Findings `SRV-C-07` … `SRV-C-12` continue in [part 2](PKG-server-01-composition-part2.md).

## 1. Contract — what this package is for

`@noname/server` is an **application**, not a library: [`package.json`](../../../packages/server/package.json)
declares no `exports`/`main`, and the only file another workspace package imports by path is
[`src/seed.ts`](../../../packages/server/src/seed.ts:1) — "Stable import surface for packages/seeding — do
not deep-import server domain internals from seed profiles" — used by three seeding profiles.

- **Public surface:** `createApp()` → Hono app ([`bootstrap.ts:142`](../../../packages/server/src/bootstrap.ts:142));
  `index.ts` binds HTTP and owns signals; `worker.ts` runs the same graph without a port; `seed.ts`
  re-exports 3 ZITADEL adapter functions; `drizzle.ts` owns the pool and schema aggregation.
- **It must never** hold a business rule, an IdP credential, or SQL against a domain's table. Today it
  holds all three (`SRV-C-01`).
- **It must** expose one graph so `index.ts` and `worker.ts` cannot diverge — the stated intent at
  [`bootstrap.ts:114-124`](../../../packages/server/src/bootstrap.ts:114).

## 2. Findings

| ID | Sev | Class | Smell | Evidence | Root cause |
|---|---|---|---|---|---|
| `SRV-C-01` | S1 | AX | God module (root owns domain invariants) | `bootstrap.ts:142-992`, 30 routes, 26 domains | LRC-1 |
| `SRV-C-02` | S1 | AX | Ambiguous ownership — one event, N executions | `event-bus.ts:57-62` vs `sse-manager.ts:110-118` | LRC-2 |
| `SRV-C-03` | S2 | DDD | Event as notification; no outbox | `redis-fanout.ts:23-26`; 17/34 `void` publishes | LRC-3 |
| `SRV-C-04` | S2 | AX | Inappropriate intimacy (table + adapter) | 11 files: 6 adapter, 5 schema | LRC-4 |
| `SRV-C-05` | S2 | SM | Inconsistent error taxonomy + swallowing | 123 plain `Error`; 160/176 silent catches | LRC-5 |
| `SRV-C-06` | S2 | AX | Static global state / temporal coupling | 14 module-scope `let`, 9 setters | LRC-6 |
| `SRV-C-07` | S3 | AX | Cyclic dependency (shared → domains) | 7 of 42 `shared/` files | LRC-1 |
| `SRV-C-08` | S3 | AX | Shared kernel by accident | `documents/ports` 54 importers / 12 domains | LRC-1 |
| `SRV-C-09` | S3 | OPS | Observability assembled per call site | 2 of 13 queues carry a trace carrier | LRC-6 |
| `SRV-C-10` | S3 | OPS | Lifecycle split root vs. factories | 11 in-domain gates + 1 in root | LRC-1 |
| `SRV-C-11` | S3 | SM | Late-bound seams | 2 nullable seams, 4 forward references | LRC-1 |
| `SRV-C-12` | S4 | DX | Encoding corruption | 245 of 542 files | LRC-7 |

**Root causes (package-local; promotion candidates for `02-SYSTEMIC-ROOT-CAUSES.md`)**

| ID | Mechanism |
|---|---|
| LRC-1 | A domain factory returns an **untyped bag of parts** (`{service, storage, routes, worker, relay}`) with no declared dependency list, lifecycle contract or prefix. Only a hand-written function can order, mount or start them, so every ordering decision, missing port operation and cross-domain effect lands in `bootstrap.ts`. |
| LRC-2 | The bus has **no cluster-wide subscriber set**: local dispatch and Redis fan-out are both unconditional, so a subscriber's execution count equals the replica count. |
| LRC-3 | There is **no durable event record**; per-feature tables are the only persistence, so durability is re-invented by whichever feature notices it needs it. |
| LRC-4 | A context needing another context's data has **no read port to call**, so it imports the table or the adapter. |
| LRC-5 | The taxonomy has a **universal `500` fallback** and no exhaustiveness check, so nothing forces a new throw to be classified or makes an unclassified throw visible. |
| LRC-6 | Composition state is a **module singleton**, so graph order lives in import statements and caller discipline instead of one resolvable object. |
| LRC-7 | Tooling writes UTF-8 through a Latin-1 view and no gate rejects U+FFFD, so corruption is committed. |

## 3. Findings in detail

### `SRV-C-01` — `bootstrap.ts` is a god composition root that owns domain invariants
- **Symptom:** every new domain, route, worker or cross-domain effect edits one file; that file alone also
  knows how to purge a tenant, what retention window applies, and which permission guards an audit record.
- **Evidence:** `createApp()` runs [`142`](../../../packages/server/src/bootstrap.ts:142) →
  [`992`](../../../packages/server/src/bootstrap.ts:992): an **851-line function** wiring **all 26**
  `domains/` directories through 39 `create*` calls and **30** `app.route(` mounts. Largest blocks: machines
  [`342-374`](../../../packages/server/src/bootstrap.ts:342) (33 lines), release
  [`645-680`](../../../packages/server/src/bootstrap.ts:645) (36), provisioning
  [`687-745`](../../../packages/server/src/bootstrap.ts:687) (59), schedules
  [`821-884`](../../../packages/server/src/bootstrap.ts:821) (64). Knowledge no root should hold:
  raw IdP HTTP — [`129-140`](../../../packages/server/src/bootstrap.ts:129)
  `fetch(`${issuer}/v2/organizations/${orgId}`, { method: "DELETE" … })`, although an adapter with a port
  already exists ([`provisioning/adapters/zitadel.ts:13-33`](../../../packages/server/src/domains/tenant-registry/provisioning/adapters/zitadel.ts:13),
  `call()` at `:50-71`) that simply has no `deleteOrg`; SQL on other domains' tables —
  [`579-580`](../../../packages/server/src/bootstrap.ts:579) `db.delete(tenantProvisioningTable)…` /
  `db.delete(tenantDirectoryTable)…`; state-machine invariants —
  [`569-573`](../../../packages/server/src/bootstrap.ts:569) "must be deleted before it can be purged",
  [`607-612`](../../../packages/server/src/bootstrap.ts:607) "must be offboarding before it can be
  deleted"; policy — retention [`803-819`](../../../packages/server/src/bootstrap.ts:803), audit permission
  map [`325-338`](../../../packages/server/src/bootstrap.ts:325), eval role projection
  [`946-962`](../../../packages/server/src/bootstrap.ts:946); 8 `process.env` reads
  ([`130`](../../../packages/server/src/bootstrap.ts:130), `131`, `229`, `583`, `696`, `788`, `804`, `879`).
- **Root cause:** LRC-1. `.service`/`.storage`/`.routes`/`.worker`/`.relay` are unexported conventions:
  `createMachineDomain` returns `{storage, engine, routes, relay}` while `createTenantDirectoryDomain`
  returns only `{service, routes}`, so the root must know each shape individually.
- **Impact now:** every domain change touches one shared file; the `deleteZitadelOrg` copy produced two
  credential paths for one IdP; tenant purge is the only operation untestable without a real IdP.
- **Impact at 10×:** 26 → 60 domains means a ~2,000-line function and a merge queue on one file.
- **Fix:** a module contract plus a registry that only resolves and mounts:
  ```ts
  // packages/server/src/domain-module.ts  (new)
  export type DomainModule<D> = {
    name: string; prefix: `/${string}`;
    deps: readonly string[];                            // declared → topo order, cycle = boot error
    create(ctx: Runtime, d: D): { routes: Hono; start?(): Promise<void>; stop?(): Promise<void> };
  };
  ```
  `deleteZitadelOrg` becomes `ProvisionerPort.deleteOrg` (5 lines in the existing adapter); `purgeTenant`
  becomes a **workflow** in tenant-registry (`directory.softDelete → idp.deleteOrg → store.purge →
  evidence.audit`). Then ban `fetch(`, `db.` and `process.env` from `bootstrap.ts` by test (§5).
- **OSS precedent:** Medusa v2 — each capability is a *module* with explicit registration and a service
  boundary, cross-module effects are **workflows**, never module-to-module calls; invariant: "no module
  imports another module's implementation, and cross-module ordering is declared". Symfony's container buys
  the same by failing at **compile time** on a missing service. Prefer the Medusa shape: this codebase
  already composes with `create*(deps)` functions and already has a `workflows` domain. **Rejected:**
  NestJS (decorator metadata rewrites 491 files for no invariant over an explicit registry);
  tsyringe/awilix (a container of `unknown`s replaces one god module with one untyped registry); Fastify
  plugin encapsulation (would replace Hono).
- **Effort / risk:** L / med; **Depends on:** `SRV-C-11`.
- **Do not:** split `bootstrap.ts` into 26 `wire-x.ts` files — same graph, 26 places, still no contract.

### `SRV-C-02` — every event is handled once **per process**, so non-idempotent subscribers run N times
- **Symptom:** in the topology the code documents (`index.ts` API replicas + `worker.ts`, per
  [`worker.ts:11-24`](../../../packages/server/src/worker.ts:11)), publishing runs a handler on the
  publishing replica **and** on every other replica; handlers that are not idempotent duplicate rows and
  outbound HTTP.
- **Evidence:** [`event-bus.ts:57-62`](../../../packages/server/src/platform/event-bus.ts:57) — "Always
  deliver locally first. Redis is cross-replica fan-out, not the local delivery path" — then
  `await fanout?.publish(…)`; the receiving side
  ([`42-52`](../../../packages/server/src/platform/event-bus.ts:42)) calls the same `dispatchLocal`. The
  sibling bus does the opposite and says why:
  [`sse-manager.ts:110-118`](../../../packages/server/src/platform/sse-manager.ts:110) — "broadcasting
  locally as well would double-deliver". Counted: 34 publish sites, 12 subscribe sites, **23 handler
  registrations per process** (analytics subscribes to **all 43** names in `ALL_DOMAIN_EVENTS`, i.e. every
  event this server publishes —
  [`domain-events.ts:20-52`](../../../packages/server/src/domain-events.ts:20); flags 3; tenant-settings 1;
  webhook router 4 at
  [`outbound-router.ts:17,57,78,97`](../../../packages/server/src/domains/webhooks/outbound-router.ts:17);
  extension dispatcher 1 at
  [`extension-dispatcher.ts:95`](../../../packages/server/src/domains/integrations/extension-dispatcher.ts:95);
  forms 1 at [`forms/outbound.ts:42`](../../../packages/server/src/domains/forms/outbound.ts:42)). Only the
  webhook path is safe, only because of an index —
  [`webhooks/schema.ts:58`](../../../packages/server/src/domains/webhooks/schema.ts:58)
  `uniqueIndex(…).on(table.subscriptionId, table.eventId)` plus
  [`webhooks/service.ts:123-125`](../../../packages/server/src/domains/webhooks/service.ts:123) "another
  process handled the same event. Do not enqueue a second POST". Two are **not** safe:
  [`analytics/service.ts:86`](../../../packages/server/src/domains/analytics/service.ts:86) mints
  `eventId: crypto.randomUUID()` per invocation (queued at `:101`), and
  [`extension-dispatcher.ts:89-93`](../../../packages/server/src/domains/integrations/extension-dispatcher.ts:89)
  adds a job with no `jobId`.
- **Root cause:** LRC-2.
- **Impact now:** analytics counts and audience attribution inflate by the replica factor; extension
  backends receive duplicate signed POSTs. `static-only`: proven by code path, not exercised (§6).
- **Impact at 10×:** duplicate side effects scale with replica count; each new subscriber must rediscover
  this and add its own dedupe key.
- **Fix:** make the contract singular — add `eventId` to
  [`PublishedMessage`](../../../packages/server/src/platform/event-bus.ts:10), pass `(payload, meta)` and
  require `scope: "cluster" | "replica"`. `cluster` subscribers claim through Redis (`SET NX
  eventId:subscriber`) or run as BullMQ jobs with `jobId = eventId`; `replica` subscribers are cache
  evictions (tenant-settings is the only legitimate one —
  [`tenant-settings.service.ts:86`](../../../packages/server/src/domains/documents/services/tenant-settings.service.ts:86)
  "Evict on other replicas"). Reuse
  [`capabilities/idempotency.ts:57`](../../../packages/server/src/domains/capabilities/idempotency.ts:57)
  rather than inventing a third primitive.
- **OSS precedent:** BullMQ — a `jobId` is the dedupe contract and collisions are normal; Medusa's event bus
  marks subscribers `worker` so one process owns execution.
- **Effort / risk:** M / med; **Depends on:** `SRV-C-03`. **Do not:** add a uniqueness check inside each
  handler — that is 53 copies of one invariant.

### `SRV-C-03` — at-most-once delivery, no outbox; one event type needed a hand-built relay
- **Symptom:** a crash, deploy or Redis outage silently drops events for every family except
  `machine.transition`, which has a compensating republisher. Nothing records that an event was owed.
- **Evidence:** [`redis-fanout.ts:23-26`](../../../packages/server/src/platform/redis-fanout.ts:23) — "What
  this deliberately does **not** add is an outbox or replay. Fan-out remains at-most-once… Durable delivery
  is an architectural change". [`event-bus.ts:16-31`](../../../packages/server/src/platform/event-bus.ts:16)
  counts and logs a subscriber failure, never retries. **17 of 34** publish sites are `void
  eventBus.publish(…)`, including
  [`aggregate-root.ts:19-22`](../../../packages/server/src/platform/aggregate-root.ts:19), so callers cannot
  observe the outcome. Compensation is per-event:
  [`machines/transition-relay.ts:13`](../../../packages/server/src/domains/machines/transition-relay.ts:13)
  ("`eventBus.publish` was lost forever"), started at
  [`bootstrap.ts:378-381`](../../../packages/server/src/bootstrap.ts:378). Elsewhere at-least-once is a
  comment convention — [`bootstrap.ts:831-833`](../../../packages/server/src/bootstrap.ts:831).
- **Root cause:** LRC-3.
- **Impact now:** the relay's existence proves the bus is insufficient; the same repair must be rebuilt for
  comms, webhooks and forms. `flushEvents` fires and forgets inside a request.
- **Impact at 10×:** more families × more replicas = more silent loss; "was this event delivered?" becomes
  unanswerable.
- **Fix:** one `outbox` table (`id, org_id, name, payload, published_at, attempts`) written in the same
  transaction as the state change, plus one relay per process — generalise
  [`transition-relay.ts`](../../../packages/server/src/domains/machines/transition-relay.ts) and route
  `eventBus.publish` through it. Invariant: **no state change commits without its event row**, which also
  removes the significance of `void` at 17 sites.
- **OSS precedent:** transactional outbox (Medusa/Shopify shape) with BullMQ as carrier; the invariant is
  atomic "state + intent" in one commit.
- **Effort / risk:** L / high (34 publish sites); **Depends on:** `SRV-C-01`, `SRV-C-02`.
- **Do not:** add retries inside `dispatchLocal` — in-memory retries still lose everything on crash.

### `SRV-C-04` — six files import another domain's adapter, five import another domain's schema
- **Symptom:** two contexts share a table, so either can break the other's invariants without a test
  failing.
- **Evidence (command, from the repo root, PowerShell):**
  ```powershell
  $src = (Resolve-Path packages/server/src).Path
  $files = Get-ChildItem $src -Recurse -File -Filter *.ts | Where-Object { $_.Name -notmatch '\.test\.' }
  # resolve each relative `from "…"` to a path under src; tag the file with its domains/<name> owner;
  # keep edges whose owner differs on both sides and neither side is the src root
  ```
  Result: **745** cross-boundary edges over 542 files; **247** cross-domain edges over **149 files**; **6**
  target another domain's `/adapters/`, **5** another domain's `/schema`. Adapter:
  [`agent/index.ts:3-4`](../../../packages/server/src/domains/agent/index.ts:3),
  [`release/platform-guard.ts:4`](../../../packages/server/src/domains/release/platform-guard.ts:4),
  `edge/schema-permissions.ts`. Schema:
  [`tenant-registry/adapters/postgres.ts:3`](../../../packages/server/src/domains/tenant-registry/adapters/postgres.ts:3)
  `import { documents } from "../../documents/schema"`, plus four files under `auth/scope/`
  ([`bindings.ts:3`](../../../packages/server/src/domains/auth/scope/bindings.ts:3), `collections.ts`,
  `helpers.ts`, `teams.ts`) importing `contentCollections`/`contentTeams`.
- **Root cause:** LRC-4.
- **Impact now:** documents cannot change a table without a compile break in two other contexts; the auth
  scope resolvers hold SQL against a table documents owns ("two writers for one truth").
- **Impact at 10×:** collection/team become a shared database; every new context needing them adds a sixth
  importer.
- **Fix:** one narrow read port owned by documents — `ScopeLookup { collection(slug); team(id) }` —
  implemented in `documents/adapters/postgres.ts` and injected by the root (the pattern already used for
  `tenantSettings`/`content`/`layout`). For the IdP, move `issuer.ts`/`project-id.ts` to `shared/zitadel/`
  (config, no data) and export `platformOperatorGuard` from `domains/auth/index.ts`.
- **OSS precedent:** "no module imports another module's implementation" (Medusa v2); a DDD shared kernel
  restricted to values and ports, never tables.
- **Effort / risk:** M / low; **Depends on:** `SRV-C-01`.
- **Do not:** re-export the tables from `documents/index.ts` — that legitimises the coupling.

### `SRV-C-05` — one throw in four bypasses the error taxonomy; 160 of 176 catch blocks are silent
- **Symptom:** for a quarter of failures clients cannot tell "invalid" from "not found" from "the IdP said
  no" — all arrive as `500 {"error":"Internal server error"}` with no `code`; swallowed failures are
  uncountable.
- **Evidence:** taxonomy is [`domain-error.ts:3-52`](../../../packages/server/src/platform/domain-error.ts:3)
  (6 subclasses); the mapper is
  [`error-handler.ts:6-21`](../../../packages/server/src/platform/error-handler.ts:6) — only `DomainError` and
  Postgres `23505`, everything else falls to
  [`bootstrap.ts:168-173`](../../../packages/server/src/bootstrap.ts:168). Counted: **123** `throw new
  Error(` (113 in `domains/`, 5 `shared/`, 5 `bootstrap.ts`) versus **360** taxonomy throws
  (`ValidationError` 145, `ServiceUnavailableError` 75, `NotFoundError` 52, `StorageError` 40,
  `ConflictError` 33, `UnauthorizedError` 9, `DomainError` 6) → **25% unclassified**. Two classes sit
  outside it: [`zitadel-token.ts:22`](../../../packages/server/src/platform/zitadel-token.ts:22)
  `ZitadelTokenError` (carries the IdP `status` 401/403/502 but is not a `DomainError`) and
  [`notifications/adapters/provider-error.ts:8`](../../../packages/server/src/domains/notifications/adapters/provider-error.ts:8).
  Swallowing in `domains/`: **176** `catch` blocks, **160** with neither a `throw` nor a `.inc(` in the next
  four lines; only **3** failure sites are instrumented
  ([`metrics.ts:71-90`](../../../packages/server/src/platform/metrics.ts:71)).
- **Root cause:** LRC-5.
- **Impact now:** returning `null` from `handleDomainError` is a universal escape hatch, so `throw new
  Error` is always "valid"; a catch that logs is indistinguishable from one that ignores.
- **Impact at 10×:** a client-facing error-code contract becomes impossible; SLO burn is computed from 3
  sites and blind elsewhere.
- **Fix:** a closed union `type AppErrorKind = "not_found" | "validation" | "unauthorized" | "conflict" |
  "unavailable" | "storage" | "upstream"`, one `toAppError(kind, {cause})`, and a mapper table that **raises
  on an unmapped kind in tests**. Add `failureTotal{site}` (bounded label) incremented in the same commit as
  every `catch`; ban `throw new Error(` in `domains/**` (§5).
- **OSS precedent:** RFC 9457 problem details with a typed error union (tRPC `errorFormatter`, Nest
  exception filters): one table owns status+code, handlers only choose a kind.
- **Effort / risk:** M / med (mechanical, 123 sites); **Depends on:** none.
- **Do not:** map unknown errors to 400 — that hides real 5xx from operators.

### `SRV-C-06` — 20 process-global mutable slots and 9 registration functions make init order load-bearing
- **Symptom:** correctness depends on import order and on the root having called the right setter before the
  first request; neither is checkable by the type system.
- **Evidence:** 14 module-scope `let` —
  [`agent-grant-resolver.ts:16`](../../../packages/server/src/platform/agent-grant-resolver.ts:16),
  [`agent-registry-resolver.ts:14`](../../../packages/server/src/platform/agent-registry-resolver.ts:14),
  `event-bus.ts:13,14`, `lifecycle.ts:14`, `metrics.ts:110,197`, `redis-counter.ts:10`,
  `redis-fanout-status.ts:6`, `sse-manager.ts:39,40`, `index.ts:68`, `tracing.ts:36`, `worker.ts:34`. 6
  mutable module collections: `agent-userinfo.ts:10` (a `Map` keyed by `token.slice(-40)`, TTL checked on
  read but **never evicted**), `bullmq-queue.ts:4`, `bullmq-workers.ts:28`, `event-bus.ts:12`,
  `redis-fanout-status.ts:5`, `sse-manager.ts:38`. 9 registration functions: `setAgentGrantResolver`,
  `setAgentIdentityResolver`, `registerBullmqWorker`, `initEventBus`, `registerShutdownTask`,
  `setQueueDepthCollector`, `registerRedisFanout`, `initSseManager`, `subscribe`. The order requirement is
  documented, not enforced — [`load-env.ts:18-20`](../../../packages/server/src/load-env.ts:18) "must be
  imported before any module that reads `process.env` at import time (for example `shared/org.ts`, which
  captures `WORKER_SERVER_SECRET` at module scope)", matching
  [`org.ts:29`](../../../packages/server/src/platform/org.ts:29). A missing resolver **fails closed but
  silently**: [`agent-grant-resolver.ts:31`](../../../packages/server/src/platform/agent-grant-resolver.ts:31)
  `if (!resolver) return null` → every agent token rejected as `no_grant`.
- **Root cause:** LRC-6.
- **Impact now:** a test importing `shared/agent-*` in isolation runs a silently different system;
  `resetMetricsForTests` zeroes counters other test files registered.
- **Impact at 10×:** each new cross-cutting dependency adds a global and an order constraint, and both
  entrypoints must remember all of them.
- **Fix:** one `Runtime` created by the root — `{ db, cache, clock, workerEnabled, metrics, identity:
  { resolveAgent, resolveGrant }, lifecycle }` — passed as the first argument to every factory and to every
  function that calls a resolver. Delete the 9 setters; keep `draining` reachable via `runtime.lifecycle`.
  Bound the userinfo cache (LRU + explicit size).
- **OSS precedent:** Fastify `decorate()`/plugin graph and Symfony's compiled container turn "used before
  registered" into a boot error instead of a runtime 401.
- **Effort / risk:** L / med; **Depends on:** `SRV-C-01`.
- **Do not:** add `assertInitialized()` to each resolver — 9 more failure points.

**Findings `SRV-C-07` … `SRV-C-12`** (shared-kernel reverse dependency, the kernel living inside two
domains, observability, lifecycle ownership, late-bound seams, encoding corruption) are in
[part 2](PKG-server-01-composition-part2.md).

## 4. What is already right (protect it)

- **`shared/redis-fanout.ts` is the best module in scope:** liveness from connection events rather than
  object identity ([`9-14`](../../../packages/server/src/platform/redis-fanout.ts:9)), bounded publish that
  never rejects ([`16-21`](../../../packages/server/src/platform/redis-fanout.ts:16)), and the absence of an
  outbox written down ([`23-26`](../../../packages/server/src/platform/redis-fanout.ts:23)). Keep the code;
  change its consumer contract.
- **`shared/observability.ts` keeps readiness pure and structural** — "Structural, so `shared/` does not
  take a dependency on a domain module" ([`20`](../../../packages/server/src/platform/observability.ts:20)) —
  with 60 lines of tests. Any kernel extraction (`SRV-C-08`) must preserve this.
- **The route-pattern metric label is already cardinality-safe and says so**
  ([`bootstrap.ts:151-166`](../../../packages/server/src/bootstrap.ts:151), "never the raw URL"). Do not
  "improve" it to `c.req.path`.
- **`shared/lifecycle.ts` + `shared/worker-runtime.ts`** make draining and the worker gate explicit, tested,
  and non-throwing during shutdown.
- **`shared/postgres-errors.ts:15-35`** states exactly when `retryOnUniqueViolation` is legitimate — a
  primitive whose misuse boundary is written next to it.
- **Two working idempotency primitives** — `capabilities/idempotency.ts` (claim/complete/fail behind a unique
  index) and `webhooks/schema.ts` (delivery dedupe). `SRV-C-02`/`SRV-C-03` must reuse them.
- **`domains/machines/transition-relay.ts`** is the seed of the platform outbox; generalise it.
- **Tests that pin current behaviour:** `shared/event-bus.test.ts` (subscriber failure logged and non-fatal,
  lines 19-49), `shared/redis-fanout.test.ts`, `shared/observability.test.ts`, `shared/lifecycle.test.ts`,
  `shared/worker-runtime.test.ts`, `shared/metrics.test.ts`.
- **One shared `createApp()` for both entrypoints** is the right idea: `SRV-C-01` moves the knowledge, not
  the entrypoint.

## 5. Enforcement (make it stay fixed)

1. **One architecture test, no new dependency.** Create `packages/server/src/architecture.test.ts`; it is
   picked up by the existing [`vitest.config.ts`](../../../vitest.config.ts)
   `include: ["./packages/**/*.test.ts"]` with no config change, walks the tree with `node:fs`, and asserts
   five rules: `shared/**` has no `from "../domains/` (7 files today — `SRV-C-07`); `domains/<a>/**` has no
   import of `domains/<b>/(adapters|schema)` for `a !== b` (11 files — `SRV-C-04`); `bootstrap.ts` has no
   `fetch(`, no `db.insert|delete|update|select`, no `process.env` (1 + 2 + 8 sites — `SRV-C-01`); every
   string literal passed to `eventBus.publish(` appears in `DOMAIN_EVENT_SOURCES` and `publish` has no
   `| string` (2 literals — `SRV-C-09`); no file contains `U+FFFD`, `â€` or `â†’` (245 files — `SRV-C-12`).
2. **Biome import ban, per directory.** In the existing root [`biome.json`](../../../biome.json) add an
   `overrides` entry for `packages/server/src/platform/**` enabling `style.noRestrictedImports` with
   `patterns: [{ group: ["../domains/**"] }]` — `SRV-C-07` becomes unmergeable at pre-commit.
3. **Delivery-contract test.** Extend
   [`shared/event-bus.test.ts`](../../../packages/server/src/platform/event-bus.test.ts) with "a `scope:
   cluster` subscriber runs once when two replicas dispatch the same `eventId`" and "publishing does not
   invoke local handlers twice when fan-out is active" — the assertions the module cannot pass today
   (`SRV-C-02`).
4. **Error-taxonomy gate.** In `architecture.test.ts`, assert no file under `packages/server/src/domains/**`
   matches `throw new Error(` (allow-list the pre-boot assertions in `bootstrap.ts`/`drizzle.ts`); add
   `packages/server/src/platform/domain-error.test.ts` (new) with `expectTypeOf` that `mapError` returns a
   non-`500` status for every member of `AppErrorKind` (fails today at 113 sites — `SRV-C-05`).
5. **CI wiring.** All of the above runs under the existing `pnpm test`; add `pnpm --filter @noname/server
   test` to the required checks beside `pnpm lint`, so the guards run on the same commit as the smoke tests.
   No new tool, no new config file.

## 6. Not verified

- **`SRV-C-02` at runtime.** Duplicate execution is proven by code path and by the topology the code
  documents, but the deployed topology (single process vs. API + worker replicas) was not observed —
  manifests are outside this document. One-step check: run `index.ts` with `RUN_WORKERS=false` beside
  `worker.ts`, submit one form, then `SELECT count() FROM analytics_events WHERE event_type =
  'forms.submitted'`.
- **Whether ClickHouse deduplicates.** `analytics_events` is created by
  [`CREATE TABLE IF NOT EXISTS`](../../../packages/server/src/domains/analytics/adapters/clickhouse.ts:74) in
  a `DDL` template not read past line 74; a `ReplacingMergeTree` keyed by `eventId` would collapse the
  duplicates. One-step check: read the engine clause of that DDL.
- **Whether OTel misses `pg`/`ioredis` given the import order** (`SRV-C-09`). Depends on
  `require-in-the-middle` vs. ESM loader behaviour in the built output. One-step check: point
  `OTEL_EXPORTER_OTLP_ENDPOINT` at a local collector and look for `pg`/`ioredis` spans.
- **Whether `deleteZitadelOrg`/`purgeTenant` is reachable in production** — it needs `PLATFORM_ORG_ID` and a
  `deleted` tenant. The code path is proven; operational exposure is not.
- **Per-domain line attribution in `bootstrap.ts`** is given for the five largest blocks only; a full
  attribution was not machine-computed because the blocks interleave across four forward references
  (`SRV-C-11`).
- **`02-SYSTEMIC-ROOT-CAUSES.md` does not exist in this folder yet**, so root causes above are package-local
  `LRC-1…LRC-7` and no `RC-` identifiers were invented. LRC-1, LRC-2 and LRC-5 look cross-package (the client
  and workers show the same factory-graph and error patterns) and should be promoted by whoever writes `02`.
