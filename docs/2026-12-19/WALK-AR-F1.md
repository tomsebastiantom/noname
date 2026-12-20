# W-AR-F1 — tenant fairness, quotas, SLO metrics and load harness

**Date:** 2026-12-20
**Row:** AR-F1 (workstream F, fairness/quota/scale)
**Merged revision:** `39120ce2` (`l76-merged`; lane `lane/L76` tip `c88f3739`, fixes `1d91d2c0`/`3b210b69`, impl `35779093`; base `154a27b2`)
**Status:** merged; **measured SLOs: SLO-F1-4 FAIL (advance p95 2,325 ms vs 25 ms), SLO-F1-1 unstable (latest pass 182.58 ms; earlier 806.28/2,286.89 ms vs 250 ms). No scale claim is made.** Coordinator gates below.

## Delivered

- **One tenant policy source:** `tenant_settings.agentRuntimePolicy` (org/root + channels + enterprise env override)
  plus runtime fields on existing `agentPolicies[<type>]`; no new table/migration. Fields: maxConcurrentRuns,
  runsPerMinute, burst, allowedModels/allowedProviders; existing `agentBudget`/A1 envelopes remain the spend
  limit. Resolver order defaults → org → per-agent → per-channel → enterprise (`AGENT_RUNTIME_ENTERPRISE_OVERRIDES`,
  malformed config fails at boot). PUT validates runtime/agent policy with contract schemas; explicit
  `agentRuntimePolicy: null` clears; bare model names normalize to `openai/<model>`; provider-qualified
  limits matched; spend/console projection uses effective min(org, scope) via `resolveRuntimeLimits`.
- **Shared Redis limiter:** single atomic Lua script for token buckets + per-org concurrency leases; keys
  hash-tagged `{orgId}`; shared `REDIS_URL` (not cache Redis); TTL crash cleanup, idempotent release, renew,
  injectable clock/Redis, fail-closed bounded outage behavior. Provider scope wired from configured primary
  model in the worker (attribution/quota key; gateway fallback may differ).
- **Integrations:** agent worker resolves policy once, enforces model/provider allowlist, acquires before
  `claimPending`, denied/unavailable jobs use bounded `moveToDelayed` + `DelayedError` (no spinning), release
  in `finally` on all exits, renew on progress. Workflow resume sweep claims rank-interleaved (oldest-due
  within org, per-tenant cap), acquires/releases per run, denied claims returned to waiting with bounded
  retry via CAS; converge race uses `r.status='waiting'` + due predicate in the locking select with
  `LIMIT ... FOR UPDATE SKIP LOCKED` (two-sweeper test). Crash-recovery settle passes are documented bounded
  `SWEEP_BATCH` exemptions. MCP external `tools/call` shares the org/channel quota: 429 + Retry-After +
  JSON-RPC `-32029` audited without execution; Redis outage → 503. HTTP `/api/capabilities` user path
  unchanged; no bypass found.
- **Metrics:** limiter decisions, backoffs (worker/sweep/MCP 429/503), queue depth/oldest waiting-age
  collector (ascending page; delayed due-order approximation documented), sweep/advance durations, per-org
  claims, lease reclaims, spend per org/run (completed-only noted). No analytics_events/Evidence reuse.
- **Harness + SLO doc:** `scripts/ar-f1-load.mts`, testing harness, committed result JSON, `AR-F1-FAIRNESS-SLO.md`
  with explicit targets/method. Load harness isolates synthetic orgs/keys, uses one clock, histogram deltas
  (seconds→ms conversion), real due-age SQL, and cleans Postgres rows/Redis keys. BullMQ gauges are wired but
  the shared single-node cluster-mode Redis rejects BullMQ scripts (`undeclared key`); no production queue was
  touched; harness measures Postgres due-queue backlog instead.

## Measured load (committed AR-F1-LOAD-RESULT.json)

- Limiter: 240 attempts / 52 allowed / 188 denied (all concurrency). Heavy allowed 4, each light 16.
  Acquire p50 **50.88 ms**, p95 **182.58 ms**, max 197.89 ms; crash-TTL recovery and idempotent release true.
- Workflow: 84 runs; claimed heavy 60 + 8/light; advanced heavy 2 + 4/light (14 resumed, 0 failed); sweep
  **2,927.14 ms**; advance p50 **750 ms** / p95 **2,325 ms** (bucket approx); 84 due before / 0 due after;
  cleanup 0 Postgres rows and 8 Redis keys; ClickHouse `SELECT 1` ok 109.32 ms.
- **SLO-F1-4 FAIL:** advance p95 2,325 ms > 25 ms target. **SLO-F1-1 unstable:** latest 182.58 ms passes
  250 ms, but earlier full runs failed at 806.28 and 2,286.89 ms. Both are recorded honestly; no scale
  claim. Next step: limiter/sweep connection-pool/timeout tuning and isolation, then fresh rerun. BullMQ
  queue gauges not live-exercised on this infra.

## Review

- Standards: FAIL (P1 null policy clear no-op; P1 SLO doc contradiction; P2 claim LIMIT-before-SKIP-LOCKED,
  oldest-age gauge newest page, missing sweep/MCP backoff metrics, dead attemptsMade multiplier, unvalidated
  PUT, spend/limiter rate mismatch; P3s) → fix `3b210b69`; delta FAIL (spend effective min when org < scope;
  SLO units mismatch; claim outer predicate) → fix `1d91d2c0`; final delta PASS.
- Spec/DDD: FAIL (SLO doc contradiction, bare allowedModels mismatch, oldest-age, PUT validation, etc.) →
  fix `3b210b69`; delta FAIL (SLO-F1-4 seconds-as-ms false pass; claimDueRuns lacked outer waiting/due
  predicate under READ COMMITTED; spend parity) → fix `1d91d2c0`; final delta PASS.
- Remaining: SLO failures above need tuning/rerun; BullMQ gauges not live on cluster-mode Redis; transient
  Redis timeouts observed; pre-existing `check:contracts` etc. unchanged. No scale claim.

## Coordinator evidence

| Check | Result |
|---|---|
| Lane scoped | 170 files pass / 10 skipped; 1380 tests pass / 47 skipped; infra-gated 3 files/19 tests; typecheck 0; load harness exit 0 |
| `pnpm -r typecheck` on merged main | exit 0 |
| `pnpm agent:eval` | first-slice@1.2.0 passed=13 failed=0 error=0 |
| Full `pnpm test` on merged final | pending; see below |
| Shared Redis/Postgres/ClickHouse integration | lane ran 3 files/19 tests incl. two-sweeper; coordinator recheck below |

Coordinator on final merged main `cb81b30e`: full `pnpm test` **1022 files passed | 27 skipped
(1049); 7008 tests passed | 121 skipped (7129); exit 0** (the first full run caught one raw-Error
taxonomy guard failure from the new limiter/harness throws — fixed in `a200baba` without raising
the ratchet). `pnpm -r typecheck` exit 0; `pnpm agent:eval` first-slice@1.2.0 13/0/0. With shared
env loaded, the F1 infra-gated tests (`redis-limiter.integration`, `workflows/store.integration`,
`load-harness.test`) **3 files, 19 tests passed**, including two-sweeper claim disjointness/lease
and the load smoke. Full multi-tenant load numbers remain the committed rerun in
`AR-F1-LOAD-RESULT.json`: SLO-F1-4 **FAIL** (advance p95 2,325 ms > 25 ms), SLO-F1-1 **unstable**
(pass this rerun 182.58 ms; earlier full runs 806.28/2,286.89 ms > 250 ms); no scale claim.

## Not proved / environment limit

- SLOs are not met: SLO-F1-4 fails by ~93x, SLO-F1-1 is unstable; no multi-tenant scale claim. BullMQ
  queue gauges were not live-exercised because shared Redis is cluster-mode (scripts rejected); harness
  measures Postgres due-queue. Live product/browser walks and live model parity remain. In-flight/advance
  paths outside due-run sweep (explicit wake/manual resume) are documented not limiter-gated except
  bounded recovery passes. Cost budgets still unpriced; lease renew only on worker progress; caller-clock
  TTL skew; per-org Prometheus labels scale with tenant count.
