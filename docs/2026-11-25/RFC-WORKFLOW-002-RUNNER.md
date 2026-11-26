# RFC — WORKFLOW-002: the runner

**Status:** **Partially implemented — P1 core shipped 2026-11-26.** Tables, `advance()`, both drivers, the
resume sweep and the timeline exist; **four acceptance items are open** (see §10). The register carries the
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

1. **Run retention** — 90 days, then compact the timeline to a summary (001 §7.2).
2. **Cancellation semantics for in-flight `call`** — recommend "cancel after the call returns", never
   mid-request.
3. **Per-tenant run concurrency** — reuse the admission counter or a separate one? Recommend separate,
   so a busy workflow tenant cannot starve comms sends.

---

## 10. Implementation record (P1, 2026-11-26)

**Shipped.** `domains/workflows/{schema,ports,store,memory-store,runner,service,api}.ts`; migration
`0023_workflow_runs.sql`; the `workflows-resume` schedule definition; 50 domain tests plus a live Postgres
smoke ([`scripts/workflow-smoke.ts`](../../scripts/workflow-smoke.ts)).

Live evidence, against the dev database:

```
linear:  run done, events 1:run_started 2:step_started:send 3:step_completed:send
         4:step_started:branch 5:step_completed:branch 6:step_started:done 7:finished:done
durable: waiting → done via the sweep, events parked:pause → resumed:done → finished:done
second sweep: resumed 0 (terminal runs are immutable)
idempotency key: <runId>:send:0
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

**Open acceptance items (from §7) — this is why the RFC is "partially implemented":**

| # | Item | State |
|---|---|---|
| 1 | send → wait → send survives an API restart and fires within 60 s, once | DB-backed and swept, but **not proven across a real process restart** |
| 2 | a resumed run does not send twice | key is stable; **real `notify()` dedupe not exercised** |
| 3 | an `await` timeout takes the timeout branch | **not implemented** — intake has no event resolver, so a timeout simply resumes to the next step |
| 4 | a looping definition stops at the step budget and reports `failed` | implemented (100-step cap); only the per-tick budget parking is tested |
| 5 | a cancelled run sends nothing further | implemented (terminal status) |
| 6 | the timeline answers with one query | implemented (`GET /runs/:id` returns run + ordered events) |
| 7 | an inline run that hits `wait` is rejected at validation | implemented (tested at document and service level) |

**Still open from §9:** retention/compaction, awaited-event intake, per-tenant concurrency, and an
operator-visible "why skipped" projection beyond the raw event payload.
