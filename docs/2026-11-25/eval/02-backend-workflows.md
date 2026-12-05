> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# 02 — Backend workflows and the execution model as built

**Scope:** `packages/server/src/{bootstrap,index,worker,drizzle,domain-events}.ts`, all `domains/*`, plus the
workflow RFC set. Read-only; no servers started, no migrations, no tests run.
`[VERIFIED]` = read in source. `[INFERRED]` = follows from code, not observed at runtime. `[GAP]` = absent.

---

## Verdict

- **There is no workflow engine.** `packages/server/src/domains/` has 23 domains and none is `workflows`
  `[VERIFIED]`. RFC-WORKFLOW-002's tables (`workflow_definitions`, `workflow_runs`, `workflow_run_events`)
  appear nowhere in source, nothing exports `advance()`, and no `/api/workflows/*` route exists. The epic's
  definition of done is 0/6: `domains/machines` is still the only execution engine.
- **What exists is a queue-and-transition substrate, unevenly matured.** 11 BullMQ workers are built as a
  side effect of domain wiring and gated by `RUN_WORKERS` (`shared/worker-runtime.ts:21`), with real retry
  policy on comms, webhooks and provider events (`domains/notifications/delivery/queue.ts:30-35`,
  `domains/webhooks/queue.ts:6-14`, `domains/integrations/provider-event-queue.ts:10-17`). The agent,
  schedule and machine-route paths are not in that class.
- **The likeliest production incident is authorization, not durability.** The generic machine-invoke route
  lets any storefront-permission caller transition *any* non-cart instance
  (`domains/machines/routes/instances.ts:172-194`), and the whole `/:orgId/*` admin surface resolves its
  target tenant from the URL slug rather than the authenticated org (`shared/site-id.ts:16-38`). The origin
  also fails *open* on identity when `WORKER_SERVER_SECRET` is unset (`shared/org.ts:68-76`).
- **Code contradicts the 2026-09-09 decision on side effects.** The decision says no critical transition may
  depend solely on an event-bus subscriber (`docs/2026-09-09/DECISION-XSTATE-QUEUES-EVENT-BUS.md:106`).
  State does not — it is a transactional CAS commit (`domains/machines/adapters/postgres.ts:111-149`). But
  order projection, audience attribution, analytics and notifications all hang off one in-process,
  fail-soft post-commit hook on the request path (`bootstrap.ts:342-369`, `engine.ts:229-240`). The state
  is durable; its business consequence is not.

---

## Domain inventory

| Domain | Wired | Routes | Maturity |
|---|---|---|---|
| `agent` | 475, mount 497 | 11 `/api/agents` | **Real, fragile.** Legacy + Mastra behind a composite (`bootstrap.ts:456-473`); registry, token grants, task lifecycle. Queue has no retries and no idempotency. |
| `ai-generation` | 454 (service) | 0 | **Real library.** Returns `{service}` only (`domains/ai-generation/index.ts:13-21`); no HTTP surface by design. |
| `analytics` | 313, mount 316 | 13 `/api/analytics` | **Real.** ClickHouse adapter + readiness (`bootstrap.ts:177-183`), ingest/track/replay/spans, own worker. |
| `attestation` | 586, mount 873 | 1 | **Partial by design.** Hash-chained records; unsigned without Vault, and it says so (`bootstrap.ts:580-585`). |
| `audiences` | 305, mount 308 | 13 `/api/audiences` | **Real.** Definitions, versioning, validate/activate, experience bindings; commerce activity sink (`bootstrap.ts:306`). |
| `auth` | 281, mount 875 | 43 `/api/auth` | **Real, largest surface.** ZITADEL OIDC, Keto, MFA, teams, scope. Contains the path-org defect. |
| `capabilities` | 806-816 | 1 generic | **Real.** Registry + publishable-key lane + Postgres idempotency (`bootstrap.ts:812`). |
| `collab` | 431, mount 438 | 2 tickets + WS | **Real, stateful in-process.** CRDT rooms, 5 s debounce, shutdown flush (`bootstrap.ts:440-450`). |
| `documents` | 256, mounts 421/422 | 38 | **Real, largest domain** (80 files). Layout, content, pages, assets, publication. |
| `edge` | 503, mount 512 | 2 `/api/edge` | **Real but thin** — permission-projected read model (`domains/edge/api.ts:14,32`). |
| `eval` | 864, mount 870 | 8 `/api/eval` | **Real.** Redis result cache (7-day TTL), own queue/worker, gate decisions into evidence (`domains/eval/index.ts:13-27`). |
| `evidence` | 318, mounts 879/880 | 4 | **Real.** Audit, links, per-subject permissions (`bootstrap.ts:320-335`). |
| `flags` | 310, mount 311 | 11 `/api/flags` | **Real.** CRUD, public projection, evaluate/batch, SSE ticket + stream. |
| `forms` | 706, mount 839 | 10 `/api/forms` | **Real.** Frozen versions, submissions, CSV, 2 capabilities, retention purge (`bootstrap.ts:719-746`). |
| `integrations` | 394, mount 876 | 8 | **Real.** Nango HMAC → receipt claim → deterministic jobId (`domains/integrations/service.ts:321-340`). |
| `machines` | 338, mount 452 | 10 `/api/machines` | **Real engine, over-exposed routes.** |
| `notifications` | 271, mount 877 | 25 | **Most mature** (104 files). Gate (`gate.ts:62-68`), fatigue, per-tenant admission (`admission.ts:22-48`), digests, broadcast worker, provider webhooks. |
| `release` | 600, mount 872 | 19 `/api/releases` | **Real.** Rollout, promote, channels, environments, rollback, gated on verdicts + attestations (`bootstrap.ts:614-635`). |
| `schedules` | 737, mount 787 | 8 | **Real but under-instrumented.** Repeatable jobs per schedule (`worker.ts:16-46`), history, dry-run; stale-run reaper is dead code. |
| `secrets` | 267 (service) | 0 | **Real service**, no HTTP surface (`domains/secrets/index.ts:19-36`). |
| `tenant` | 636, mount 640 | 7 `/api/tenants` | **Real.** Settings, manifest, resolve-slug, catalog + build worker (`domains/tenant/worker.ts:14-30`). |
| `tenant-registry` | 553/642, mounts 786-789 | 15 | **Real.** Lifecycle (offboard→delete→purge), ZITADEL provisioning on a queue with 3 retries (`provisioning/queue.ts:29-45`), 202-then-work (`provisioning/api.ts:56-58`). |
| `webhooks` | 409, mount 878 | 7 `/api/webhooks` | **Real.** Signed delivery, attempt tracking, manual retry, failure counters (`outbound-worker.ts:50-89`). |

The brief says 24 domains; the tree has **23** `[VERIFIED]`, and specifically no workflows domain.

---

## Execution model assessment

**Request path.** `client → Cloudflare Worker → API origin`. The edge resolves org by path site-id, `Host`,
JWT claim, then **client-supplied `x-org-id`** (`workers/src/routes/resolve-proxy-org.ts:13-24`), then signs
`x-org-id`/`x-user-id`/`x-role` with an HMAC (`workers/src/hmac.ts:35-40`) plus a per-request identity
assertion (`workers/src/routes/proxy.ts:202-218`). The origin verifies the HMAC and, when present, the
assertion, never downgrading a bad assertion to the HMAC path (`shared/org.ts:85-99`) — correct. Absent: any
rate limit at the edge or origin `[GAP]`; the proxy only forwards `x-client-address` for someone else to
bucket (`proxy.ts:256-266`). Health/readiness is correctly split so Redis or ClickHouse degradation does not
restart replicas (`bootstrap.ts:170-214`), and metrics are labelled by route pattern, not raw URL
(`bootstrap.ts:152-162`).

**Machine runs.** Each transition is a *fresh* XState actor: load instance and pinned definition version,
restore from `snapshot`, send exactly one event, read the snapshot, persist, stop in `finally`
(`domains/machines/engine.ts:139-245,405-489`). That matches the 2026-09-09 contract
(`DECISION-XSTATE-QUEUES-EVENT-BUS.md:58-80`) and is the sound part of the design. Four consequences:
flat states only — `stateValue()` throws on anything else (`engine.ts:491-494`); guards receive a synthetic
instance with `orgId: "ephemeral"` (`engine.ts:437-444`); event params are merged wholesale into context
(`engine.ts:459-470`), which on the generic route is the raw request body (`instances.ts:192`); and
concurrency is optimistic, so two concurrent cart mutations produce one commit and one `ConflictError`
(`adapters/postgres.ts:122-134`) with no retry anywhere.

**Queues and retries.** Comms 5×/exp-5s, webhooks 5×/exp-5s, provider events 5×/exp-2s, provisioning 3×/exp-2s
with `jobId=provisioning-<org>`; agent, schedules and catalog declare **no** `attempts`. Concurrency is
per-worker via env (`shared/worker-runtime.ts:30-35`), global except comms, whose per-tenant fixed window
fails open on Redis errors (`domains/notifications/admission.ts:22-48`) — right call for password resets.
Throughput ceiling: `createDatabase` opens **one 10-connection pool per process** (`drizzle.ts:20`) and the
default `RUN_WORKERS=true` puts 11 workers in that same process (`shared/worker-runtime.ts:21`), so three
webhook sends, an agent run and an HTTP request all contend for 10 Postgres connections. The `worker.ts`
split exists (`worker.ts:11-30`) but is opt-in.

**Idempotency.** Real where thought about: capabilities (Postgres claim/complete/fail keyed on a SHA-256 of
the body, `domains/capabilities/idempotency.ts:52-149`), provider events (receipt claim + deterministic
jobId, `integrations/service.ts:321-331`), webhooks (`(subscription_id, event_id)` with an
occurrence-unique id carried on the transition, `engine.ts:209-213`). Absent where not: `POST /api/agents/tasks`
takes no key (`domains/agent/routes/tasks.ts:65-102`) — a double-submit is two LLM bills `[INFERRED]`.

**Outbox / event bus.** `eventBus.publish` delivers locally then fans out over Redis pub/sub with an origin
filter (`shared/event-bus.ts:16-62`); no table, no replay, no ordering. The machine path compensates with a
relay that is unusually honest about its guarantees (`transition-relay.ts:20-32`): the transition row is
written in the same transaction as the state change, `published_at` is the marker, the relay republishes
rows older than a 30 s settle window every 15 s and marks only after a successful publish
(`transition-relay.ts:100-115`). At-least-once, duplicate-across-replicas accepted because the read is not
exclusive (`adapters/postgres.ts:169-181`). Nothing else has an outbox: form events are fire-and-forget
(`bootstrap.ts:824-827`) and machine defined/started/rejected events carry no marker at all
(`engine.ts:113,132,171`).

**Transactions.** Only two: `commitTransition` (state + transition row, `adapters/postgres.ts:113-148`) and
the idempotency reclaim (`idempotency.ts:109-132`). Everything else is read-modify-write across statements —
schedule runs insert-then-update (`schedules/service.ts:196-224`), capabilities claim→handler→complete.

**Timeouts, cancellation, dead letters.** 30 s on webhook and extension delivery and JWKS fetches
(`webhooks/outbound-worker.ts:54`, `extension-dispatcher.ts:140`, `auth/adapters/zitadel/jwks.ts:55`); no
wall-clock timeout on agent execution, only a step count (`agent/mastra/executor.ts:122`), so a hung provider
call holds one of 4 slots indefinitely `[INFERRED]`. **No cancellation anywhere** `[GAP]`: no `job.cancel`,
no `AbortController` on the agent path, no API to stop a running task or eval — RFC-002 §9.2 poses the
question and the code does not answer it. `lockDuration` is raised only for eval (`eval/worker.ts:24`), so a
long-but-healthy catalog build or send can be treated as stalled and re-run. **No DLQ consumer or replay**
`[GAP]`; failed jobs age out of Redis (`removeOnFail: {count: 200}`), the only replay surfaces are the manual
webhook and comms delivery retry routes (`webhooks/routes/subscriptions.ts:121`,
`notifications/api.ts:115`).

---

## Top gaps and risks by severity

**S1 — Any storefront caller can drive any non-cart machine.** `POST /api/machines/:id/:event` checks only
`STOREFRONT_VIEW`, then transitions any instance whose definition is not `cart`, with the raw body as
context (`domains/machines/routes/instances.ts:172-194`): no per-definition event allowlist, no ownership
check. `POST /api/machines/start` likewise starts any definition by name with arbitrary context
(`instances.ts:157-170`). The cart lane beside it is carefully scoped (`instances.ts:25-52,112-153`), which
makes the generic lane look like an oversight.

**S1 — `/:orgId/*` authorizes on the token but acts on the URL tenant.** `resolveRouteOrgId` maps the path
slug to *any* org (`shared/site-id.ts:16-38`) while the permission check is a flat token permission with no
org binding (`auth/guards.ts:184-224`, `auth/routes/deps.ts:35-43`). So `POST /api/auth/<other>/users/invite`
and the whole `/:orgId/scope/*` rebac surface (`auth/routes/scope.ts`) execute against the path tenant: a
tenant admin who knows another tenant's slug can invite users into it and rewrite its grants `[INFERRED]`.
Same shape on `/:orgId/comms`, `/:orgId/llm`, `/api/tenants/:id/*`.

**S1 — Origin identity fails open without `WORKER_SERVER_SECRET`.** `if (hmac) verify; else if
(configuredSecret) reject;` (`shared/org.ts:68-76`): with the secret unset, any request reaching the API port
with `x-org-id` is trusted, and routes that never call `denyUnless` — analytics ingest
(`analytics/routes/ingest.ts:19-59`), flags evaluate, unsubscribe — are then open cross-tenant. `createApp`
never validates the secret's presence.

**S2 — A transition's business consequence is not durable.** Order projection, attribution, analytics and
notifications run in one awaited, fail-soft hook inside the request (`bootstrap.ts:342-369`,
`engine.ts:229-240`). A crash between commit and hook leaves a paid order with no order row, no attribution
and no receipt. `replayPersistedTransition` exists (`engine.ts:247-285`) but is wired only for one
`PAYMENT_SUCCEEDED`/cart case (`integrations/provider-event-worker.ts:88-120`).

**S2 — Capability idempotency turns a DB blip into a duplicate effect.** If `complete()` throws after the
handler ran, the catch calls `fail()` (`capabilities/routes.ts:116-133`) and `fail` marks the row reclaimable
(`idempotency.ts:108-132`), so the retry re-executes the command — for `commerce.checkout`, a second charge
attempt `[INFERRED]`. A crash instead leaves `processing` and returns 409 for up to the 24 h TTL
(`routes.ts:111-112`), safer but stuck.

**S2 — Concurrent cart mutations 409 with no retry** (`adapters/postgres.ts:130-134` → `engine.ts:139-147`).

**S2 — Agent path has no retry, timeout, idempotency or cancellation.** `agent/queue.ts:15-17` sets no job
options; `worker.ts:111-136` swallows the executor error into `entity.fail`, so BullMQ counts the job as
successful; `executor.execute` has no deadline (`worker.ts:89-94`). Crash recovery via BullMQ stalled-job
re-delivery can re-execute tool side effects.

**S3 — Schedule runs are never reclaimed.** `failStaleRuns` is exported and called from nowhere
(`schedules/service.ts:247-255`; only re-exported at `schedules/index.ts:10`), so a run interrupted by a
deploy sits `running` forever. Schedule jobs also declare no `attempts` (`schedules/worker.ts:26-34`), so
the retention purge is single-shot.

**S3 — Edge trusts a client org header as last resort** (`resolve-proxy-org.ts:24`): on routes that verify no
publishable key, `x-org-id: <victim>` routes into that tenant with a valid edge HMAC.

**S3 — No rate limiting** `[GAP]`; only comms admission and form-submit counters exist, leaving
`/api/auth/:orgId/login` and the capability endpoint unthrottled.

**S4 — Misc.** `listInstances` caps at 200 rows with no cursor (`adapters/postgres.ts:206-212`) while routes
paginate by offset (`instances.ts:196-208`), so later pages are silently empty. `drizzle.ts:22-36` registers
13 schemas; attestation, release, schedules, tenant-registry and tenant tables are used directly and omitted,
so no `db.query` relation access exists for them. `eval/results.ts` opens a second Redis client per process
that nothing closes on shutdown.

---

## Evidence

- Workflow RFCs are proposals only: `docs/2026-11-25/RFC-WORKFLOW-001-EXECUTION-MODEL.md:3,142-151`;
  `RFC-WORKFLOW-002-RUNNER.md:3,16-25,103-111`; `EPIC-WORKFLOW-ENGINE.md:43-52,57-65`.
- No workflow code: 23 dirs under `packages/server/src/domains/`, none `workflows`; `drizzle.ts:22-36`;
  imports at `bootstrap.ts:13-85`.
- Worker topology: `bootstrap.ts:110-120`, `shared/worker-runtime.ts:21-35`, 11 `registerBullmqWorker` sites.
- Transition durability: `engine.ts:191-227`, `adapters/postgres.ts:111-205`, `transition-relay.ts:20-32`.
- Decision-vs-code: `DECISION-XSTATE-QUEUES-EVENT-BUS.md:106` vs `bootstrap.ts:342-369`; the decision's
  Nango flow (`:26-38`) does match `integrations/service.ts:321-340`.
- Tenant resolution: `shared/org.ts:47-131`, `workers/src/routes/resolve-proxy-org.ts:6-25`,
  `workers/src/routes/proxy.ts:176-207`, `shared/site-id.ts:16-38`.
- Machine authorization: `domains/machines/routes/instances.ts:112-194`.
- Observability: `tracing.ts:7-34` (OTLP, no sampling), `shared/org-tracing.ts:6-13`,
  `bootstrap.ts:216-223,379-392`, `engine.ts:57-74`.

**No source was modified; no tests were run** — the suite was already running per the brief, and no claim
here needed one.

---

## Open questions

1. **Is client-set `x-org-id` at the edge ever legitimate?** If not, `resolve-proxy-org.ts:24` should fail
   closed; if yes, which routes, and what stops cross-tenant writes on them?
2. **Should `/:orgId/*` compare the resolved org to the asserted org?** The fix is one guard, but it must
   not break the public login path, which needs a slug before any credential exists.
3. **Is the generic machine route intended as an admin surface?** Gating it on `MACHINES_INVOKE` breaks the
   current client; leaving it breaks tenant isolation.
4. **What drains the order-projection backlog after a crash** — a job that replays transitions, or only
   `replayPersistedTransition` for the one cart case?
5. **Is `RUN_WORKERS=true` in the production manifest?** If so, the 10-connection pool shared with 11 workers
   is the first scaling wall, not Postgres.
6. **Was RFC-002's `domains/workflows/` ever started on an unmerged branch?** No trace exists in the tree.
