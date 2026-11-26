# RFC — WORKFLOW-002: the runner

**Status:** **Implemented — P1 (gate met at the runner level), 2026-11-26.** Tables, `advance()`, both drivers, event
intake, the `await` deadline branch, the resume sweep and the timeline exist; §10 records the evidence, the five
deviations, and the one guarantee that belongs to the consumer (delivery-layer dedupe). The register carries the
exact split: [`BUILD-STATUS`](../2026-11-26/BUILD-STATUS.md).
**Date:** 2026-11-25
**Depends on:** [RFC-WORKFLOW-001](RFC-WORKFLOW-001-EXECUTION-MODEL.md) (vocabulary, drivers)
**Epic:** [EPIC-WORKFLOW-ENGINE](EPIC-WORKFLOW-ENGINE.md)

---

## 1. What this ships

One function — `advance(run, driver)` — that takes a workflow document and a run row and moves it
forward until it blocks, finishes or fails. Everything else in this RFC exists to make that function
safe to call twice.

## 2. Data model

| Table | Columns | Notes |
|---|---|---|
| `workflow_definitions` | `org_id, name, version, status, document jsonb, created_by, created_at` | `status` is draft or published; one row per version, and only published definitions run |
| `workflow_runs` | `id, org_id, name, version, status, current_step, facts jsonb, input jsonb, next_step_at, attempt, started_at, finished_at, error` | the durable state; `version` pins the definition |
| `workflow_run_events` | `id, run_id, seq, step_id, type, payload jsonb, created_at` | append-only timeline: the explanation |

`run.status` ∈ `pending | running | waiting | done | failed | cancelled`. `waiting` means "parked on
`next_step_at` or an awaited event"; it is the only state the scheduler looks at.

## 3. The algorithm

```
advance(run, { now, budget = 20 }):
  for i in 1..budget:
    step = doc.steps[run.current_step]           # by id, not index, so edits are explicit
    if step is gone: fail("definition changed under the run")   # version pin mismatch

    case step:
      send:      notify(org, { trigger, userId, variables, channel })   # gate applies here
                 next(run, step.next ?? following(step))
      resolve:   facts[step.id] = await resolver(step)                   # audience, cart, order
                 next(run, ...)
      transform: facts[step.id] = jsonata(step.expr, { facts, input })   # pure
                 next(run, ...)
      switch:    taken = first case where when(facts) ; record "switch" event
                 next(run, branch(taken))
      wait:      status = waiting; next_step_at = now + duration; RETURN parked
      await:     status = waiting; next_step_at = now + timeout;
                 awaited_event = { name, correlationId }; RETURN parked
      call:      response = http(step) with retry + idempotency key; facts[step.id] = response
                 next(run, ...)
      task:      exec = executors[step.task.unit]          # js@1 only; unknown units rejected at publish
                 if exec is missing: fail("unit not implemented")   # publish already rejected it
                 facts = exec.execute(step.task, facts)          # same record shape for every unit
                 next(run, ...)
      end:       status = done; RETURN finished

  RETURN parked   # budget exhausted: a run cannot spin forever in one tick
```

**Two drivers, one algorithm.** `inline` forbids parking (a `wait`/`await` in an inline run is a
validation error, because the caller cannot wait); `durable` persists and returns `parked`. The
difference is a flag, not a second implementation.

## 4. Idempotency (the part that must not be guessed)

- **Step key**: `{run.id}:{step.id}:{run.attempt}`. A resume re-executes only the current step, and only
  if it did not complete.
- **Sends** pass `idempotencyKey` to `notify()`, so the delivery table — not the runner — is the arbiter
  of "already sent". A retried `send` is a no-op, not a second email.
- **Calls** carry the same key in a request header; a tenant endpoint that receives it twice should
  return the same response.
- **Transitions** are recorded in `workflow_run_events` *after* the effect completes, so a crash between
  effect and record re-runs the step — which is safe for the three reasons above.

## 5. Resume and scheduling

- The existing one-minute scanner gets one more query: runs where `status = 'waiting' and next_step_at <= now()`.
- `await` stores the awaited event name + correlation id; an incoming event (a transition, a webhook, a
  comms callback) resolves the run by that pair. `timeout` becomes `next_step_at`, so a timeout and a
  real event are the same mechanism with different outcomes.
- Bounded per tick (50 runs), oldest deadline first, so a backlog drains predictably.

## 6. Failure and limits

| Rule | Value | Why |
|---|---|---|
| Max steps per `advance` | 20 | a definition that loops cannot spin a worker |
| Max steps per run | 100 | a workflow is a process, not a program |
| Max wait | 30 days | a parked run must be a decision, not an accident |
| Retries per step | 3, exponential | transient HTTP/Nango failures |
| After retries | `failed` + `error`, timeline kept | an operator can see where it died |

A `failed` run does **not** roll back earlier sends. That is stated in the docs rather than pretended:
a workflow is at-least-once with recorded effects, not a transaction.

## 7. Acceptance

1. `send → wait 2 days → send` survives an API restart and fires the second send within 60 s of the
   deadline, **once** (asserted on delivery count).
2. A resumed run whose current step already succeeded does not send twice.
3. An `await` that times out takes the timeout branch and records it.
4. A run with a looping definition stops at the step budget and reports `failed`, not a hang.
5. A cancelled run sends nothing further.
6. The timeline answers "which step, since when, which facts, which branch, why skipped" with one query.
7. An inline run that hits a `wait` is rejected at validation, not at execution.

## 8. Files

```
domains/workflows/
  document.ts        # zod schema + capability manifest (shared with 003)
  runner.ts          # advance(), drivers, budget
  steps/             # send.ts, resolve.ts, transform.ts, switch.ts, call.ts
  executors/         # task units: js.ts (js@1); oci.ts added when compute is adopted
  adapters/postgres.ts
  index.ts
  api.ts             # /workflows/definitions, /runs/:id, /capabilities
```

`executors` is a registry keyed by `unit` (007 §10.4): adding a unit is one file plus one manifest
entry — `runner.ts` and the document schema do not change.

## 9. Open questions

1. **Run retention** — 90 days, then compact the timeline to a summary (001 §7.2). **Resolved as deletion (H9)**:
   `workflows-retention` removes terminal runs and their events past the window; *compaction to a summary* is not
   implemented — the run row keeps its facts and error, the timeline goes.
2. **Cancellation semantics for in-flight `call`** — recommend "cancel after the call returns", never
   mid-request.
3. **Per-tenant run concurrency** — reuse the admission counter or a separate one? Recommend separate,
   so a busy workflow tenant cannot starve comms sends.

---

## 10. Implementation record (P1, 2026-11-26)

**Shipped.** `domains/workflows/{schema,ports,store,memory-store,runner,service,api}.ts`; migration
`0023_workflow_runs.sql`; the `workflows-resume` schedule definition; **event intake** (`POST /api/workflows/events`
→ `deliverEvent`, matching waiting runs by event name); the **`await` deadline branch** (`onTimeout` in the grammar,
`timed_out` on the timeline); an **executor registry** whose keys the drift test compares against the manifest;
**73 domain tests** plus a live Postgres smoke ([`scripts/workflow-smoke.ts`](../../scripts/workflow-smoke.ts)).

Live evidence, against the dev database — note the restart line, where the script closes its connection:

```
linear:  done — 1:run_started 2:step_started:send 3:step_completed:send 4:step_started:branch
         5:step_completed:branch 6:step_started:done 7:finished:done

restart: 1 send before → [connection closed, reopened] → sweep → 1 send after, run done
         key <runId>:second:1 · second sweep resumed 0
         events 1:run_started 2:step_started:first 3:step_completed:first 4:step_started:pause
                5:parked:pause 6:resumed:second 7:step_started:second 8:step_completed:second
                9:finished:second

await:   park → deliverEvent(payment.succeeded) → event_received → paid → done
         redelivery delivered 0
timeout: park → deadline → timed_out → late → finished(late)
```

**Deviation 1 — the idempotency key uses `step_count`, not `attempt`.** §4 specifies
`{run.id}:{step.id}:{run.attempt}`. `attempt` increments on every advance tick, so a crash between the
effect and the record would make the retry present a *new* key and re-send — the opposite of the intent. The
shipped key is `{runId}:{stepId}:{stepCount}`: unchanged across a retry of the same step (nothing was
recorded), and different on a legitimate re-entry through a back-edge (a completed step incremented the count).

**Deviation 2 — a park advances `current_step` past the wait.** §3 parks with `current_step` still on the
`wait`; the first live resume then re-executed the wait and re-parked, forever. The parked row now records
the *following* step, so a wait completes by elapsing. The `parked` event names the wait step and the
next one.

**Deviation 3 — `resolve` ships with the audience source only.** `cart`, `order` and `contact` fail the run
with an explicit `not wired yet (P3)` instead of returning a falsey fact that would silently take the wrong
branch. `send` takes its recipient from `input.to`; the contact lookup arrives with the comms consumer.

**Deviation 4 — budget exhaustion parks for one second.** "Return parked" without a deadline would need an
external nudge; the run parks at `now + 1s` so the sweep continues it, which is the same mechanism as any
other deadline.

**P1b closed the four open items the same day.** Event intake (`POST /api/workflows/events`), the `await` deadline
branch (`onTimeout` in the grammar plus a `timed_out` event), the executor ↔ manifest drift test, a tested runaway
loop, and a restart-survival proof: the live smoke **closes its database connection, reconnects, and then sweeps**, so
the second send can only happen because the run state is in Postgres.

**Acceptance (from §7), now met at the runner level:**

| # | Item | State |
|---|---|---|
| 1 | send → wait → send survives a restart and fires within 60 s, once | **met** — connection closed and reopened in the live smoke; exactly one send after the restart, second sweep sends zero |
| 2 | a resumed run does not send twice | **met at the runner** — `current_step` advances only after the effect, and the key is stable across a retry. The *delivery-layer* dedupe (real `notify()` idempotency) is COMMS-005/P3's to prove |
| 3 | an `await` timeout takes the timeout branch | **met** — event intake resolves a waiting run (`event_received`), a deadline takes `onTimeout` (`timed_out`); both live |
| 4 | a looping definition stops at the step budget and reports `failed` | **met** — unit test drives the loop to the 100-step cap; the run fails with `step budget … exceeded` |
| 5 | a cancelled run sends nothing further | met (terminal status) |
| 6 | the timeline answers with one query | met (`GET /runs/:id` returns run + ordered events) |
| 7 | an inline run that hits `wait` is rejected at validation | met (document and service level) |

**Deviation 5 — the event wins over the deadline when both are pending.** Intake matches waiting runs by event name
and resolves them even if `next_step_at` has already passed but the sweep has not run. Wall-clock intent is "the
event arrived before we acted on the deadline", and the alternative would silently discard a real payment event in
the minute between the deadline and the tick.

**Still open from §9, and deliberately not P1:** retention/compaction, per-tenant run concurrency, and an
operator-visible "why skipped" projection beyond the raw event payload (the comms gate's reason is recorded on the
`send_skipped` event, but no view renders it yet).

---

## 11. Decision log — corrections made while building (2026-11-26)

This is the record the register requires: every decision and correction that changed the design, with the reason and
where it landed. Sections 3–5 above are the original design; these are the deltas.

| # | Decision / correction | Why it changed | Status |
|---|---|---|---|
| H1 | **A run claims a lease** (`lease_token`, `lease_expires_at`); `save_run` writes only while the token matches | the runner was "stateless" but two writers (the sweep and a manual resume) could load the same `waiting` row and both advance it. Without a claim, adding workers multiplies the bug rather than the throughput | **implemented** — migration `0024_workflow_leases.sql` |
| H2 | **The sweep claims atomically** (`FOR UPDATE SKIP LOCKED`) and drains batches until empty | the shipped sweep was a serial loop over 50 rows: extra workers idle, and the 50-row cap is a throughput ceiling regardless of worker count. The claim makes N workers take disjoint runs | **implemented** — `claimDueRuns` |
| H3 | **A claimed run is advanced in parallel**, bounded (8 by default) | the loop was sequential inside the job; one slow `resolve` stalled the tick. Bounded parallelism keeps the tick bounded | **implemented** — `resumeDue(limit, concurrency)` |
| H4 | **`await` carries a `correlationKey`** and intake matches `(event, key)` | event-name matching resolved **every** waiting run in the org from one event ("someone paid" treated as "this customer paid"). The blast radius grows with concurrency | **implemented** — grammar, runner, `POST /events` |
| H5 | **A keyed wait is never resolved by an unkeyed event** (and a key that resolves to nothing fails the step) | the safe direction: a run with an unresolvable key must not park with `null`, because `null` matches everything | **implemented** |
| H6 | **`workflows-resume` stays dry-run by default** | every schedule starts inert so a deployment cannot start moving runs (and sending) by itself. "Does it scale?" starts at zero until an operator enables it — a deliberate safety default, not a limitation to remove | **retained deliberately**; the backlog is visible as due-run count |
| H7 | The analysis that prompted H1–H4 is kept as [ANALYSIS-WORKFLOW-SCALE](../../2026-11-26/ANALYSIS-WORKFLOW-SCALE.md) | the question "can we just add workers?" deserved arithmetic, not adjectives, and the answer was "not until the claim exists" | **recorded** |
| H8 | **Per-tenant claim cap** in the claim query (`row_number() over (partition by org_id)`, 20 per batch) | one tenant's backfill could take every slot in a batch, starving every other tenant for that minute. Fairness is a query property, not a promise | **implemented** — verified live: 6 due runs org A + 2 org B, cap 3 → 3 + 2 claimed |
| H9 | **Retention** is a schedule (`workflows-retention`, daily, dry-run) that deletes terminal runs and their events past `WORKFLOW_RUN_RETENTION_DAYS` (default 90) | the timeline was append-only with no pruning; the audit trail should be bounded by policy, not by disk | **implemented** — `purgeFinishedBefore` in a transaction, events first; live check purged 1 run + 1 event and left 5 live runs |
| H10 | **Per-run advance timeout** (30 s) in the sweep | one slow step could hold a lease and a worker slot indefinitely. A timed-out advance is counted failed and the lease expires back into `waiting`, so another tick retries it | **implemented** |
| H11 | **Backlog is an endpoint** (`GET /api/workflows/backlog`: waiting, due, oldest deadline) | "add workers" needs a signal to say when. A growing `oldestWaitingAt` with a flat `due` means the sweep is not running, which is a different page than load. Alerting itself stays operator configuration, not code | **implemented** |

**Known limits after H1–H11, stated rather than implied:**

- **Delivery-layer exactly-once** is still COMMS-005/P3's: the runner does not re-execute a completed step, and the
  send key is stable, but `notify()`'s own dedupe is what makes "one email" true.
- **Capacity is a deployment number**: each worker drains `SWEEP_BATCH` (100) per claim at `SWEEP_CONCURRENCY` (8);
  the database connection pool (`max: 10` per process) is the first thing to raise when concurrency goes up.
