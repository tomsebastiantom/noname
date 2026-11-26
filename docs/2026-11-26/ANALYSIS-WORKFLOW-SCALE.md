# ANALYSIS — does the workflow runner scale, and what breaks first

**Date:** 2026-11-26 · **Subject:** the P1 runner (`domains/workflows`) · **Register:** [BUILD-STATUS](./BUILD-STATUS.md)
**Question:** "A lot of users, concurrent instances — will it scale?"

> **Status update (same day):** items 1–3 of §5 are **implemented** — correlation key on `await`, claim/lease with a
> CAS write, and a claim-based parallel sweep (`0024_workflow_leases.sql`). The analysis below is kept as written
> because it is the argument those changes were made from; read §5's status column for what is done.

---

## 1. The short answer

**It scales comfortably to the point the design was built for, and then a single sequential sweep was the ceiling —
not Postgres.** Two things mattered more than throughput:

1. **Correctness before capacity:** an `await` matched a waiting run by **event name only**, so one inbound
   `payment.succeeded` resolved *every* waiting run in that org (up to the batch cap). A fan-out bug whose blast radius
   grew with concurrency. **Fixed** (`correlationKey`).
2. **Throughput was capped at 50 run-advances per minute, sequentially.** Fine for tens of thousands of runs a day;
   wrong for a burst of 100 k or for second-level timers. **Fixed at the mechanism level** (atomic claim + bounded
   parallel drain); the ceiling is now a deployment number, not a loop.

What remains is fairness and retention (§5 items 4–5), not a different architecture.

## 2. What the mechanism actually is

| Piece | Reality |
|---|---|
| Trigger | One `workflows-resume` schedule, **every minute** (RFC-002 §5). |
| Default state | **Dry-run by default**, like every schedule — it counts due runs and advances nothing until an operator enables it ([`schedules/definitions.ts`](../../packages/server/src/domains/schedules/definitions.ts)). |
| Batch | `listDueRuns(now, 50)` — oldest deadline first, **no tenant filter**. |
| Execution | A `for` loop over the batch, `await advance(run)` **sequentially** inside one job. One slow step (a slow audience query) stalls the whole tick. |
| Worker | BullMQ schedule worker, `concurrency: 2` by default (`SCHEDULE_CONCURRENCY`), shared with the other schedule definitions. |
| State | All in Postgres; any replica can resume any run. Nothing is held in memory between ticks. |
| Index | `workflow_runs_due (status, next_step_at)` — the sweep query is indexed. |
| Per step | ~3 writes: `step_started` event, `step_completed` event, `saveRun`. |

## 3. The arithmetic (the pre-hardening mechanism, kept as the argument)

- **Ceiling:** 50 runs/minute × 1 440 minutes = **72 000 run-advances per day**.
- A run with one `wait` needs **two** advances (start, resume) → about **36 000 such runs/day**.
- A **simultaneous burst** of N due runs drains at 50/min: 10 000 → **3.3 hours**; 100 000 → **33 hours**.
- RFC-001 §10 already names the revisit trigger: **~10 000 concurrent parked instances**. The pre-fix design was near
  its documented limit, not far below it.

**After the claim + parallel drain**, the cap is `workers × concurrency / advance-latency`; the connection pool and
Postgres write throughput become the first real limits, and the number is a deployment decision rather than a constant
in a loop.

## 4. What breaks first — in order

1. **Event fan-out (correctness, not load).** [`listWaitingForEvent`](../../packages/server/src/domains/workflows/store.ts)
   matches `awaited_event->>'event' = $1` for the org. Fifty runs waiting on `payment.succeeded` all resolve from the
   first webhook; the other forty-nine payments may not have happened. This gets worse as concurrency grows.
2. **Double advance (correctness under concurrency).** `resumeRun` is an HTTP route and the sweep is a job; both can
   load the same `waiting` row and advance it. `saveRun` is an unconditional `UPDATE` guarded only against reviving a
   terminal run, so a second writer overwrites the first. The send key protects the *email*, not the *run*.
3. **Sweep throughput and head-of-line blocking.** 50/minute, sequential; one slow `resolve` stalls everything behind it.
4. **Tenant starvation.** The batch has no per-tenant share; one tenant with a backfill of due runs takes every slot,
   every minute.
5. **Storage.** `workflow_run_events` is append-only with no retention or partitioning; at 10 k runs/day × ~8 events it
   is ~30 M rows/year. Manageable, but nothing prunes it.
6. **Inline driver at checkout.** A synchronous run writes ~3 rows per step inside the commerce request. At high
   checkout QPS this is the latency risk RFC-001 §6 already flags, and why the in-process path is kept as an option.

## 5. What scaling up actually requires, in order

| # | Change | Why | Est. | Status |
|---|---|---|---|---|
| 1 | **Correlation on `await`**: add `correlationKey` (an expression over facts/input) to the grammar, store it, match `(event, correlationKey)` on intake | the fan-out bug above; without it, more concurrency means more wrong runs | 0.5 d | **done 2026-11-26** |
| 2 | **Claim rows, don't read-then-write**: `SELECT … FOR UPDATE SKIP LOCKED` a batch, set `status='running'` with a lease, and make `saveRun` CAS on `(id, status, lease)` | makes the sweep safe with N replicas and with a manual resume racing it | 0.5 d | **done 2026-11-26** |
| 3 | **Bounded parallelism in the sweep**: claim 500, run 8–16 advances concurrently, per-run timeout | turns 50/min into thousands/min with the same primitives | 1 d | **mechanism done** (claim + 8-way drain); per-run timeout is not yet explicit |
| 4 | **Per-tenant fairness**: round-robin or per-org cap in the claim query | stops one tenant owning the tick | 0.5 d | **done 2026-11-26** (per-tenant claim cap, verified live) |
| 5 | **Retention**: delete/compact events after N days; partition by month if it grows | keeps the audit table from becoming the database | 0.5 d | **done 2026-11-26** (deletion; compaction still open) |
| 6 | **Operational knobs**: enable the schedule per tenant, alarm on `waiting` backlog age, expose p95 tick duration | the runner is inert until enabled; that must be visible, not a surprise | 0.5 d | **partial**: per-run timeout done; backlog alarm open |

Items 1–3 are what "will it scale?" turns into concretely; 4–6 are hygiene. None needs a new dependency or a new
architecture — the definition-plus-row model is already the right shape for this load.

## 6. When the model itself stops fitting

Per RFC-001 §10, reopen the decision if any of these become true:

- **> ~10 k concurrent parked runs** with minute granularity — the scanner's batch and the index are still fine, but
  per-tenant fairness and burst draining start to matter;
- **timers accurate to seconds** — a one-minute sweep cannot deliver that; you need a timer store with sub-minute keys
  or a delay queue (SQS-style) and the sweep becomes a safety net;
- **cross-region execution with residency** — a single Postgres is the timer store today;
- **compensating transactions (sagas)** — that is a model change, not a tuning exercise.

Until two of those are true, buying Temporal or a cluster would not remove a bottleneck we have; it would move it.

## 7. The one-line answer

**It scaled to the design's stated limit and no further, and before that limit was reached the missing correlation key
produced wrong runs under concurrency. Both are now fixed — correlation, claim/lease and a parallel drain — so "add
workers" is a real answer, bounded by the connection pool and Postgres, with fairness and retention still open.**
