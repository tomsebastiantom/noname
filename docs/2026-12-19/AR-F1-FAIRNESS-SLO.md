# AR-F1 — tenant runtime policy, shared fairness limiter and SLOs

**Status:** implemented in lane L76, 2026-12-20.
**Plan:** [AGENTIC-RUNTIME-BUILD-PLAN.md](./AGENTIC-RUNTIME-BUILD-PLAN.md) §6 F and Scale path,
[AGENT-RUNTIME-LANE-PLAN.md](./AGENT-RUNTIME-LANE-PLAN.md) wave 8,
[AR-A1-RUN-TREE-CONTRACT.md](./AR-A1-RUN-TREE-CONTRACT.md) budget envelope,
[AR-B3-EXTERNAL-CONNECTION-CONTRACT.md](./AR-B3-EXTERNAL-CONNECTION-CONTRACT.md) MCP surface,
[AR-E1-TRACE-STORE-CONTRACT.md](./AR-E1-TRACE-STORE-CONTRACT.md).

## 1. One policy source and fields

The policy lives in the tenant settings document (`tenant_settings`), read through the existing
cached `tenantSettings.get(orgId)` (`packages/server/src/domains/documents/services/tenant-settings.service.ts`).
No new table, no second quota store, no migration.

| Location | Fields | Read path | Notes |
|---|---|---|---|
| `agentRuntimePolicy` (org root) | `maxConcurrentRuns`, `runsPerMinute`, `burst`, `allowedModels[]`, `allowedProviders[]`, `channels` | `GET /api/tenants/settings` / `tenantSettings.get` | New, optional. `channels.<name>` holds the same five override fields per channel (`worker`, `workflow`, `mcp`, …). |
| `agentPolicies[<catalogue type>]` | above runtime fields + existing `runCeiling`, `monthlyBudget`, `actionsPerRun`, `runsPerMinute` | same | Per-agent overrides; runtime fields added beside the existing budget fields. |
| `agentBudget` + A1 `budget_envelopes` | `runCeiling`, `monthlyBudget`, `warnAtPercent`, `inflightOnExhaustion`; A1 reservation/consume/release | existing budget routes/worker | **Spend limit only**. F1 limiter is rate/concurrency only. |
| deployment env | `AGENT_RUNTIME_MAX_CONCURRENT_RUNS`, `AGENT_RUNTIME_RUNS_PER_MINUTE`, `AGENT_RUNTIME_BURST` | boot (`defaultRuntimePolicy`) | Shipped defaults: 4 concurrent, 6/min, burst = rate. Malformed values fail at composition. |
| enterprise override env | `AGENT_RUNTIME_ENTERPRISE_OVERRIDES` = JSON `{ "<orgId>": { root fields, agents: {...}, channels: {...} } }` | boot (`enterpriseRuntimeOverridesFromEnv`) | Operator/deployment policy applied **last** field by field; not tenant-editable. Malformed JSON/shape throws at boot. |

Resolution (`packages/server/src/kernel/runtime/runtime-policy.ts`) is field by field, later wins:
1. shipped/deployment defaults;
2. tenant `agentRuntimePolicy` root;
3. tenant `agentPolicies[<agent type>]`;
4. tenant `agentRuntimePolicy.channels[<channel>]`;
5. enterprise override root → its `agents[<agent type>]` → its `channels[<channel>]`.

`burst` is inherited unless the layer naming a rate also names a burst, in which case the burst
defaults to that new rate. `allowedModels`/`allowedProviders` are `null` (no extra ceiling) or a
non-empty allow list; comparison is case-insensitive. Model strings are `provider/model` and a
bare tenant entry is normalized to the gateway's default provider (`gpt-4o-mini` matches
`openai/gpt-4o-mini`), rather than silently never matching. The budget endpoint's per-agent
`runsPerMinute` is resolved through this same resolver for channel `worker` (including org root,
channel and enterprise overrides), so the console and the limiter cannot show different rates.
The agent worker checks **every configured model** the native executor
can select (primary + fallbacks) against the tenant policy before claiming; a disallowed model
fails the run closed with a clear row error, never a silent fallback. The platform gateway
allowlist remains the outer ceiling. No native-loop code changed.

Boundary: the limiter does not reserve or spend tokens/cost. The A1 envelope and existing agent
spend guards remain the only spend limit.

## 2. Shared Redis limiter

`packages/server/src/kernel/runtime/redis-limiter.ts` owns the distributed state on the shared
queue Redis (`REDIS_URL`, never `CACHE_REDIS_URL`; the command client overrides BullMQ's
infinite retry with `maxRetriesPerRequest=1`, 5 s command/connect timeouts, and still allows the
initial offline queue so a cold start can connect).

**Atomic acquire (one Lua script).** For each request:
- **Org tier** (always): token bucket `noname:rt:{orgId}:rate:org` with the org
  `runsPerMinute`/`burst`; concurrency lease sorted set `noname:rt:{orgId}:lease:org` with the org
  `maxConcurrentRuns`.
- **Scope tier** (when agent/channel/provider is present): bucket and lease set keyed
  `agent:<agent|*>:channel:<channel|*>:provider:<provider|*>` with the fully resolved policy.
  The effective concurrency is the intersection of both lease sets; the effective rate is bounded
  by both buckets. Org fairness therefore cannot be bypassed by a per-agent or per-channel raise.
- The script first checks every bucket and lease card (pruning expired lease members with
  `ZREMRANGEBYSCORE`), computes the max wait, and **mutates nothing on denial**. Only when every
  check passes does it decrement each bucket and `ZADD` the lease id (scored `now + ttl`).
- Token refill uses the caller-supplied clock (`nowMs`), so tests inject a clock and advance TTLs
  without sleeping. Bucket keys expire after `burst/rate + 60s`; lease sets after
  `2*ttl + 60s`. A crashed process's lease is pruned by TTL; no sweeper is needed.
- Release is `ZREM` of the lease id and idempotent. Renew refreshes the score. A failed release is
  swallowed and the TTL remains the backstop.
- All keys for one org carry the `{orgId}` hash tag so one org's keys share a Redis Cluster slot.
- **Outage:** the command rejection is caught and reported as `unavailable` with a bounded
  5 s backoff; there is no process-local fallback and no spin. Workers move the job to delayed,
  the sweep releases the claim with future `next_step_at`, and MCP answers 503.

**Fairness:** the org tier is always acquired first, so the Redis limiter itself allows at most
`maxConcurrentRuns` simultaneously executing runs per tenant even with N replicas. Per-tenant
rate is also always consumed from the org bucket. Per-agent/channel/provider scopes only narrow
that, never widen it.

## 3. Integration points

- **Agent worker** (`domains/agent/worker.ts`): resolves the policy once for
  `{org, agentType, channel:"worker"}`, checks configured models/providers, then acquires
  `{org, agentType, channel:"worker", provider:<primary>, ttlMs}` **before `claimPending`** (the
  pinned provider is the configured primary model's provider). Denied → bounded
  `job.moveToDelayed(now + min(60s, max(0.5s, retryAfter)))` +
  `DelayedError`; the task stays `pending` and unclaimed. The lease is released in `finally` on
  completion, failure, park and cancel; `onProgress` renews it. The pre-enqueue service check is
  read-only (`checkRate`, consumes nothing) so the HTTP 429 signal survives without double
  counting; if the limiter is unavailable admission fails closed with 503.
- **Workflow resume sweep** (`domains/workflows/service.ts`, `store.ts`): `claimDueRuns` ranks
  each org's due runs by oldest `next_step_at` and orders the batch by `tenant_rank` first, so
  rank-1 of each org is interleaved before rank-2 of any org (per-org cap still applies). The
  Postgres locking select applies `LIMIT ... FOR UPDATE OF r SKIP LOCKED` after the rank join, so
  a second sweeper skips locked rows and still claims the next ones; a DB-gated two-sweeper test
  covers that. The memory and Postgres stores share the order (rank, due, start, org, id). Each
  claimed run acquires
  `{org, channel:"workflow"}` (TTL 120 s) before `advanceAndView` and releases in `finally`.
  Denied runs are returned to `waiting` through a lease-token CAS (`releaseClaim`) at
  `now + min(300s, max(1s, retryAfter))`; they are not counted as failures and are not dropped.
  If the release CAS loses, the outcome is counted as failed rather than denied.
- **MCP (B3) `tools/call`** (`domains/mcp/http/routes.ts`): after the existing connection/grant/
  perms decision and before `invokeCapabilityForRun`, acquires `{org, channel:"mcp"}` (TTL 60 s)
  and releases in `finally`. Denied → HTTP **429** + `Retry-After` and JSON-RPC error
  `-32029` (`MCP_ERROR_CODES.rateLimited`), audited as a denial with reason `runtime_<reason>`;
  rate/concurrency denials never execute the capability. `tools/list`, `initialize`, `ping` and
  notifications are not quota calls. `503` is returned when the limiter is unavailable.

No second quota path exists: all three consumers go through the same `TenantRuntimeLimiter`;
internal agent tool calls ride on the already-acquired run lease.

## 4. Metrics (existing prom-client registry, no analytics_events/Evidence)

New families in `kernel/runtime/metrics.ts`:

- `noname_runtime_limiter_decisions_total{scope,decision,reason}`
- `noname_runtime_backoff_total{scope,reason}` (agent-worker delay, workflow-sweep release/retry,
  MCP 429/503)
- `noname_bullmq_queue_oldest_job_age_seconds{queue}` (collector in `routes/metrics-collectors.ts`)
  beside the existing `noname_bullmq_queue_depth{queue,state}`. The collector reads the first
  ascending page (`getJobs(["waiting","delayed"], 0, 49, true)`); `delayed` jobs are included and
  their timestamp is creation time, so the gauge is queue age since creation, not time until due.
  It is an approximation from that bounded page (it is not a count of jobs due in the next
  instant, and a delayed job's due order is not its creation order).
- `noname_workflow_resume_sweep_seconds`
- `noname_workflow_resume_advance_seconds{outcome}`
- `noname_workflow_resume_claims_total{org}`
- `noname_runtime_lease_reclaims_total{scope}` (workflow leases + agent-task stale reclaims)
- `noname_agent_spend_tokens_total{org}` and `noname_agent_run_tokens` (run spend)
- Existing D1 `noname_agent_child_wake_latency_seconds` remains the wake-latency histogram.

## 5. SLO definitions and targets

The measurement method is the repeatable harness described below (shared dev Redis/Postgres/
ClickHouse, synthetic tenants, bounded run). Targets are the lane's proposed dev-infra SLOs, not
claims about production or other hardware.

| SLO | Target | Method |
|---|---|---|
| SLO-F1-1 Limiter admission latency | p95 acquire ≤ 250 ms under 32-way concurrent synthetic load | harness `limiter.acquireLatency.p95Ms` (wall clock around `acquire`, real Redis) |
| SLO-F1-2 Tenant fairness | Every light tenant's due runs are claimed in the tick; each light tenant advances ≥ 50 % of its due runs while the heavy tenant has an unbounded backlog; heavy tenant cannot make a light tenant's due backlog remain due | harness `workflow.claimedByOrg` / `advancedByOrg` / `backlogAfter` |
| SLO-F1-3 No lost/unbounded work | Limiter-denied runs/jobs are returned to backlog with bounded retry, never marked failed or dropped; failed=0 | harness `workflow.failed`, `backlogAfter`, worker/sweep tests |
| SLO-F1-4 Advance latency | Sweep advance p95 ≤ 25 ms for this workload (histogram-bucket approximation; bucket seconds converted to ms) | harness `workflow.advanceLatency` parsed from `noname_workflow_resume_advance_seconds` |
| SLO-F1-5 Lease cleanup | A crashed/abandoned lease becomes reusable after its TTL; a duplicate release does not free a second slot | harness `crashRecoveryAfterTtl` / `idempotentRelease` + shared-Redis integration test |
| SLO-F1-6 Redis outage | Fail closed with bounded retry; no allow-all, no unbounded spin | limiter outage unit tests + worker deny/unavailable tests |
| SLO-F1-7 Queue observability | Queue depth and oldest-due age are measured before the tick; after the tick no due run remains except denied retries with a future `next_step_at` | harness `workflowQueue` and `backlogAfter` |

Wake latency remains instrumented by D1's `noname_agent_child_wake_latency_seconds`; this lane's
harness measures advance latency and sweep duration, not a live agent-child wake (the harness runs
no model provider).

## 6. Load harness and measured results

Command (never prints env values):

```powershell
$env:NONAME_ENV_FILE = "C:\Workspace\noname\.env"   # the shared dev env; not committed
$env:AR_F1_LOAD_OUT = "docs\2026-12-19\AR-F1-LOAD-RESULT.json"
corepack pnpm exec tsx scripts/ar-f1-load.mts
```

The harness (`packages/server/src/domains/workflows/testing/load-harness.ts`) defaults to one
heavy workflow tenant (60 due runs, sweep policy max 2 concurrent) and three light workflow
tenants (8 due runs each, sweep policy max 4 concurrent). Its limiter-only phase separately uses
60 bounded agent-simulation acquire attempts per org; the heavy limiter tenant is max 2
concurrent and each light limiter tenant is max 8 concurrent (not the sweep cap). Every Redis
key and Postgres org uses one isolated synthetic run id, and it runs ClickHouse `SELECT 1`. It
deletes its Postgres rows and Redis keys in `finally` (remaining limiter keys are TTL-bound).
Small smoke: `packages/server/src/domains/workflows/load-harness.test.ts`
(DB/Redis/ClickHouse-gated).

Measured on 2026-12-20 against the shared dev infrastructure (result committed at
[AR-F1-LOAD-RESULT.json](./AR-F1-LOAD-RESULT.json)):

| Metric | Measured |
|---|---|
| Limiter acquire attempts / allowed / denied | 240 / 52 / 188 (all denials `concurrency`) |
| Limiter allowed by org | heavy 4; light-1 16; light-2 16; light-3 16 |
| Limiter acquire latency p50 / p95 / max | 50.88 ms / 182.58 ms / 197.89 ms |
| Limiter crash TTL recovery / idempotent release | true / true |
| Workflow runs / claimed / resumed / failed | 84 / heavy 60 + 8 each light / 14 / 0 |
| Workflow advanced by org | heavy 2; light 12 total (4 each) |
| Sweep duration | 2,927.14 ms |
| Advance latency p50 / p95 (bucket-approx, ms) | 750 ms / 2,325 ms |
| Queue before sweep | 84 waiting, 84 due, oldest-due age 0.42 s |
| Backlog after sweep | heavy 58 waiting; each light 4 waiting; 0 due |
| ClickHouse `SELECT 1` | ok, 109.32 ms |
| Cleanup | Postgres rows remaining 0; 8 existing Redis keys deleted (the rest had TTL-expired) |

The full harness script's wall time was dominated by creating/publishing/starting the 84 workflow
runs over the shared Postgres (minutes, not a product-throughput measurement).

### SLO result

- SLO-F1-1 **pass in this rerun** (182.58 ms ≤ 250 ms), but it is not consistently met: full
  harness runs on the shared dev Redis measured p95 130.49 ms, 806.28 ms and 2,286.89 ms before
  this rerun. The limiter client serialises all commands over one connection, and the shared dev
  Redis showed high tail latency under 32-way synthetic concurrency. Recorded as unstable and a
  tuning item, not hidden; no scale claim is made. Candidate tuning (before partitioning/sharding):
  a small dedicated connection pool per replica, reconnect/command-timeout tuning, and re-running
  the harness after the shared Redis is isolated from other workloads.
- SLO-F1-2 **pass**: every light tenant's 8 due runs were claimed; each advanced 4/8 (50 %); heavy
  advanced 2 of 60, with its remaining 58 returned to backlog (not failing the light tenants).
- SLO-F1-3 **pass**: 0 workflow failures; denied heavy runs are `waiting` with a future due time.
- SLO-F1-4 **FAIL** (2,325 ms > 25 ms; bucket approximation, 14 resumed samples). The earlier
  p50/p95 values (0.9/4.65) were prom-client bucket bounds in seconds mislabeled as ms; the
  harness now converts seconds to milliseconds, and the target stands at 25 ms.
- SLO-F1-5 **pass** (TTL crash recovery and duplicate release both observed; real-Redis integration
  test also proves atomicity, TTL, renew and idempotent release).
- SLO-F1-6 **pass** by tests (Redis outage fail-closed unit + worker unavailable delay tests).
- SLO-F1-7 **pass** for the measured tick: 0 due after; queue depth/oldest-due reported before.

**SLO-F1-4 failed in this run** (2,325 ms > 25 ms); **SLO-F1-1 passed in this rerun but is
unstable** (two earlier full runs failed). SLO-F1-2, F1-3, F1-5, F1-6 and F1-7 passed. The numbers
are a bounded dev-infra baseline only; **no scale claim beyond these measurements** is made (no
multi-replica API/worker soak, no model provider, no production dataset). Partitioning/sharding
was not added: the measured failures are sweep advance latency and unstable limiter admission
tail latency, so the next step is tuning (connection pool/timeouts/isolation, sweep/latency work)
and a fresh harness run, not a partition/shard claim.

## 7. Open issues / honest limits

- The shared dev Redis is a single-node **cluster-mode** server. BullMQ's add/count/get scripts
  construct job keys inside Lua without declaring them in `KEYS`, so BullMQ against this instance
  fails with `script tried accessing undeclared key` (reproduced with an isolated probe queue).
  The harness therefore measures the Postgres due-queue backlog for depth/oldest-due and does not
  create a BullMQ queue; the new BullMQ gauges are wired but their live path was not exercised on
  this infra. This is an infrastructure/BullMQ compatibility issue outside this lane's scope; it
  should be investigated before relying on the BullMQ gauges here.
- The limiter's own keys are cluster-safe (hash-tagged `{orgId}`); its Lua scripts only touch keys
  passed in `KEYS`, as the shared-Redis integration test verifies.
- The workload is synthetic and single-process; no live HTTP/MCP round-trip was load-tested. MCP
  quota behaviour is covered by route tests (429 + Retry-After + no execution, release in finally).
- Advance-latency numbers come from prom-client histogram buckets in seconds converted to
  milliseconds (bucket resolution starts at 1 ms), not exact per-run timestamps; the sample is 14
  resumed runs, and the measured rerun failed the 25 ms target at p95 2,325 ms.
- The harness's 84-run setup dominates wall time; it is a bounded correctness/fairness baseline,
  not a throughput benchmark.
- Bounded exemption: the two crash-recovery passes in `resumeDue` (stranded workflow parents and
  stranded agent parents) settle only already-stranded runs, are each capped at `SWEEP_BATCH`
  per tick, and do not acquire the limiter; normal due-run advances always do. This is an
  explicit bounded exception, not a second quota path.
- Provider keying: the agent worker pins the configured primary model's provider in the limiter
  scope; `allowedProviders` is the tenant's provider allowlist (checked for every configured
  model). The model gateway may still fall back to another configured provider, so provider
  scope is a quota attribution key, not a per-provider allow/deny decision.
- `noname_agent_spend_tokens_total`/`noname_agent_run_tokens` are emitted for completed runs only;
  failed/parked runs remain accounted in the A1 budget ledger even though they do not emit this
  metric.
