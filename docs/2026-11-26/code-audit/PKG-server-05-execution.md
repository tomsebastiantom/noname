> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# `@noname/server` — area 5: execution (workflows, machines, agent, capabilities) — audit

> **Scope:** 84 non-test files, 9,953 lines — `workflows` (10/3,283), `machines` (12/1,714), `agent` (56/4,457),
> `capabilities` (6/499); `ai-generation`/`eval` only as consumed by execution. **Date:** 2026-11-26.
> **Status:** analysis only; no code changed.
> Read with: [rubric](01-SEVERITY-RUBRIC-AND-TAXONOMY.md) · [root causes](02-SYSTEMIC-ROOT-CAUSES.md)

## 1. Contract — what this area is for

One question: **a long-running thing was started — who owns its state, and what happens when the process
dies?** Five surfaces answer it, each with its own record:

| Surface | Record | Driver | Reads its own state back? |
|---|---|---|---|
| `domains/workflows` | `workflow_runs` + `workflow_run_events` | inline or durable (`service.ts:281`) | yes, pinned definition version |
| `domains/machines` | `machine_instances` + `machine_transitions` | synchronous HTTP | yes, `currentState` + `context` |
| `domains/agent` | `agent_tasks` | BullMQ queue | yes, `status`/`output` |
| `domains/capabilities` | `capability_idempotency` | synchronous HTTP | only the idempotency outcome |
| `domains/eval` | eval run rows, `queue.add("eval.run")` (`eval/api.ts:146`) | BullMQ queue | yes |

It must never execute tenant logic without a bounded, recorded run; send an effect that cannot survive
replay; or report progress from in-process memory alone — and never become a code host (RFC-WORKFLOW-001 §1.1).

### 1.1 The nine questions, and where each is answered

| Q | Finding(s) | One-line answer |
|---|---|---|
| 1 — one engine or three? | `SRV-EX-01`, `02`, `11` | **Six entry points, five run records, zero shared run abstraction.** |
| 2 — `document.ts` vs `runner.ts` | `SRV-EX-11` | Grammar+validator+runtime in one 858-line file; the runner is a 10-key registry, not a switch. |
| 3 — durability | `SRV-EX-03` | Per-step, per-event, lease-CAS — **except** the `workflow` step, which mints a new child run on every replay. |
| 4 — retries/timeouts/cancel | `SRV-EX-04`, `05`, `06` | 11 queue retry declarations + 3 hand-rolled loops; one timeout that does not abort; cancel is a flag. |
| 5 — machines vs XState v5 | `SRV-EX-10` | Not a custom engine: a flat-subset XState adapter, losing entry/exit/actions. |
| 6 — three executors | `SRV-EX-02`, `08`, `09` | Composite-by-string, live at `bootstrap.ts:497`; per-tool auth is 7 of 9; `human_approval` is dead. |
| 7 — capabilities duplication | `SRV-EX-01` | **Not duplication today**; the real duplication is three idempotency mechanisms. |
| 8 — blocking routes | `SRV-EX-12` | 8 POST routes execute tenant logic inline; 2 surfaces enqueue. |
| 9 — run observability | `SRV-EX-12` | Workflows have a timeline and no trace; the run id reaches 1 of 3 effects. |

## 2. Findings

| ID | Sev | Class | Smell | Evidence | Root cause |
|---|---|---|---|---|---|
| `SRV-EX-01` | S1 | AX | Duplicated source of truth | `workflows/ports.ts:32`; `machines/ports.ts:27`; `agent/ports.ts:25`; `capabilities/schema.ts:12` | RC-EX-1 |
| `SRV-EX-02` | S1 | AX | Long `switch` on a type tag | `agent/composite-executor.ts:10-15`; `legacy-executor.ts:51`; `bootstrap.ts:497` | RC-EX-1 |
| `SRV-EX-03` | S2 | OPS | Ambiguous ownership | `workflows/service.ts:179`; `runner.ts:595,469` | RC-EX-2 |
| `SRV-EX-04` | S1 | OPS | Hidden temporal coupling | `workflows/service.ts:107-117,354-361` | RC-EX-2 |
| `SRV-EX-05` | S2 | OPS | Event after the fact | `workflows/service.ts:408-431`; `store.ts:147-155` | RC-EX-2 |
| `SRV-EX-06` | S2 | SM | Duplicated code | `agent/service.ts:43` + 10 queue files; `runner.ts:201,699` | RC-EX-3 |
| `SRV-EX-07` | S2 | SCALE | Magic number in a caller | `bootstrap.ts:872`; `service.ts:336`; `schedules/worker.ts:56` | RC-EX-3 |
| `SRV-EX-08` | S2 | SEC | Leaky abstraction | `mastra/tools/nango-trigger.ts:17`; `mastra/guards.ts:34` | RC-EX-4 |
| `SRV-EX-09` | S2 | SCALE | Missing value object | `mastra/executor.ts:122-123`; `routes/tasks.ts:69-101` | RC-EX-4 |
| `SRV-EX-10` | S2 | SM | Comments as deodorant | `machines/engine.ts:415-477` vs `ports.ts:9-20` | RC-EX-5 |
| `SRV-EX-11` | S3 | SM | Divergent change | `document.ts:24-36,249-275,288-330`; `runner.ts:383-541` | RC-EX-5 |
| `SRV-EX-12` | S3 | OPS | Unbounded fan-out | `workflows/api.ts:169-193`; `bootstrap.ts:533` | RC-EX-1 |

**Severity counts: S1 = 3, S2 = 7, S3 = 2, S4 = 0.**

Root causes (package-local; `RC-EX-1/2` are candidates for promotion to `02-SYSTEMIC-ROOT-CAUSES.md`):
**RC-EX-1** no execution kernel — a run is a per-domain table plus a per-domain status enum. **RC-EX-2** no
effect ledger or cancellation token — replay safety is each executor's convention. **RC-EX-3** no
`RetryPolicy`/budget value object — numbers are declared at call sites. **RC-EX-4** the agent run has no
resource envelope and its tool contract has no required authorize step. **RC-EX-5** a definition type wider
than its executable subset, mirrored across parallel lists.

## 3. Findings in detail

### `SRV-EX-01` — six entry points, five run records, no execution kernel
- **Symptom:** "does it survive a deploy?", "can I cancel it?", "where is its trace?", "what are its retry rules?"
  have five answers depending on which subsystem started the work; one feature review spans five models.
- **Evidence:** unrelated record types with unrelated status vocabularies —
  `pending|running|waiting|done|failed|cancelled` (`workflows/ports.ts:4`),
  `pending|running|completed|failed|approved|rejected` (`agent/ports.ts:17-23`), a free-form `text` state name
  (`machines/schema.ts:80`), an untyped `text` status (`capabilities/schema.ts:21`). **Shared run abstraction
  across the four: 0.** The only cross-surface primitive is `eventBus`, used by `machines` alone
  (`engine.ts:113,132,171,202`); `domains/workflows` contains no `eventBus` or tracer import. Entry points
  executing operator/tenant-authored logic: 6 inline (`POST /api/workflows/runs`, `/runs/:id/resume`, `/events`,
  `POST /api/machines/start`, `/machines/:id/:event`, `/api/capabilities/:capability`) + 2 queued
  (`/api/agents/tasks`, `/api/eval/runs`).
  **Q7 verdict — capabilities is not duplication today**, and the
  [DOMAIN-BOUNDARIES](../../2026-11-14/DOMAIN-BOUNDARIES.md) watch item is correctly rated "fine today": the
  capability record is the only one carrying a *policy* (permission, extension, resource authorizer,
  `capabilities/registry.ts:15-24`) and a *replayable outcome*. What is duplicated is narrower and worse —
  **three idempotency mechanisms**: capability `claim/complete` (`capabilities/idempotency.ts:57-149`),
  workflow send keys (`runner.ts:595-597`), workflow export keys (`runner.ts:469`).
- **Root cause:** RC-EX-1 — "a run" is a per-domain table, not one durable-run port
  (`create/claim/checkpoint/park/finish/cancel`) with per-domain adapters.
- **Impact now:** no shared cancellation, retry policy or trace; each long-running feature adds a table and a
  status enum — it has happened 5×.
- **Impact at 10×:** "everything mid-flight in this org" becomes five queries in five shapes; every admin path multiplies.
- **Fix:** one `DurableRun` port and one table shape — `run(id, kind, definition_ref, state jsonb, status,
  lease, next_at, attempts, trace_id)` with `claim()/checkpoint()/park()/finish()/cancel()`;
  `workflow_runs`, `machine_instances` and the task lifecycle become **adapters**
  (`kind = workflow | machine | agent_task | capability`). The step vocabulary stays per-kind; only the
  lifecycle is shared. Invariant: *every long-running thing can be listed, cancelled, inspected and traced by
  one query, and no new subsystem may invent a status enum.*
- **OSS precedent:** Temporal owns `Run`/`WorkflowExecution` uniformly while the definition is per-workflow —
  the engine's lifecycle is not the author's concern. Trigger.dev v3 gives one run entity for every task type.
- **Effort / risk:** L / high; **Depends on:** `SRV-EX-02`.
- **Do not:** add a sixth table for the next feature "because it is only one table".

### `SRV-EX-02` — three executors behind a string compare; the composite drops the options object
- **Symptom:** orchestrate tasks stream progress to the UI; every other task silently does not, in both executors.
- **Evidence:** live wiring `bootstrap.ts:497-514` — `createCompositeAgentExecutor({ legacy, mastra })`. Routing
  is one compare, `if (type === "orchestrate")` (`composite-executor.ts:11`), and the composite's
  `execute(orgId, type, prompt, input)` **omits the fifth parameter**, so `options?.onProgress` is discarded
  for both branches (`composite-executor.ts:10` vs the port at `agent/tools.ts:12-18`); `worker.ts:89-94`
  passes it. `type` is not validated at the route — `body.type as AgentTaskType` (`routes/tasks.ts:95`); the
  only runtime gate is the Postgres enum (`agent/schema.ts:14-20`), so a bad type is a 500, not a 400. The
  legacy fall-through returns **success with empty output** (`legacy-executor.ts:51-52`).
- **Root cause:** RC-EX-1 — no single "task type → {executor, capability}" table, so routing is hand-written
  per call site and the port's shape is not enforced by any implementation.
- **Impact now:** progress reporting is dead for non-orchestrate tasks and for orchestrate called through the
  composite; one interface is wider than one of its three implementations.
- **Impact at 10×:** a fourth executor adds a fourth `if` and inherits the options-drop bug.
- **Fix:** a `Record<AgentTaskType, AgentExecutor>` table built in bootstrap, with the port taking one request
  object (`{orgId, type, prompt, input, options}`) so a missing option is a type error; delete
  `composite-executor.ts`; parse `type` in the route from the same tuple the table is keyed by.
- **OSS precedent:** Mastra/Trigger.dev register handlers in a map keyed by task id — the map *is* the
  validation, so an unregistered id cannot silently succeed.
- **Effort / risk:** S / low; **Depends on:** none. **Do not:** add `if (type === "orchestrate" && options)`.

### `SRV-EX-03` — durability is per step, except the one step that creates a run
- **Symptom:** a crash between a `workflow` step's child finishing and the parent's checkpoint creates a **second
  child run** — a second set of sends under fresh keys that dedupe nothing.
- **Evidence:** the checkpoint discipline itself is good and must be kept — `currentStep` advances only after
  the effect and its event (`runner.ts:279-320`, `saveRun` at `:319`), the send key is stable across a
  crash-retry (`idempotencyKey: ${runId}:${stepId}:${stepCount}`, `:595-597`), the export key is
  `${runId}:${stepId}` (`:469`). But `runSubWorkflow` calls `deps.store.createRun({… parentRunId …})`
  **unconditionally** (`service.ts:179-189`): no lookup for an existing child by `(parentRunId, parentStepId)`,
  no key derived from the parent step, then advances the fresh child inline (`:190`).
- **Root cause:** RC-EX-2 — replay safety is asserted per *effect* ("every effect carries an idempotency key",
  `runner.ts:26-30`) but there is **no effect ledger**, so identity is a convention inside each executor and
  any executor creating a row with a new primary key silently opts out.
- **Impact now:** duplicate child runs and duplicate downstream messages in a narrow crash window; the parent's
  `facts[step]` records whichever child won.
- **Impact at 10×:** every new step type that creates a resource must remember the convention; the first that forgets sends twice.
- **Fix:** the ledger the runner already implies — `workflow_step_effects(run_id, step_id, step_count,
  attempt, effect_key, result jsonb)` written with the step's `step_completed` event; every executor receives
  `context.effectKey` and must pass it to its effect. The child run's identity becomes `effectKey`, so a replay
  finds the existing child. Invariant: *a step's effect is addressed by a key the runner owns, never one the
  executor invents.*
- **OSS precedent:** Inngest `step.run()` memoization — each step's result is persisted under a deterministic
  id derived from the run and step position, so a replay returns the memo instead of re-executing.
- **Effort / risk:** M / medium; **Depends on:** `SRV-EX-04`. **Do not:** wrap `runSubWorkflow` in a
  `try/catch` that swallows the duplicate.

### `SRV-EX-04` — the run timeout does not stop the run
- **Symptom:** after 30 s the sweep reports the advance failed, but the advance is **still executing** — calling
  effects while another worker reclaims the lease and advances the same run.
- **Evidence:** `withTimeout` races a promise and clears the timer (`service.ts:107-117`): no `AbortSignal`, no
  way to stop the loser. The sweep uses it and states the recovery path is a second advance — "the lease is
  left in place; when it expires, reclaim + another tick retries the run" (`:354-361`) — and
  `reclaimExpiredLeases` (`store.ts:220-230`) plus `claimDueRuns` (`:169-203`) do exactly that. No
  `AbortSignal`/`AbortController` exists in `domains/workflows`, `domains/machines` or `domains/agent` (3
  occurrences server-wide: `webhooks/outbound-worker.ts:54`, `integrations/extension-dispatcher.ts:140`,
  `auth/edge-assertion.ts:113`). The CAS in `saveRun` (`store.ts:147-155`) protects the *row*, not the
  *effect*; the send key is the only thing between this and double mail.
- **Root cause:** RC-EX-2 — a timeout means "stop waiting", not "stop working", because the effect port has no
  cancellation token (`workflows/ports.ts:158-172`: `notify` takes an idempotencyKey and no signal) and no
  fencing token a late effect could check.
- **Impact now:** every slow step is a duplicate-advance window; the abandoned advance's events can collide on
  `(run_id, seq)` and surface as logged errors (`store.ts:297-305`).
- **Impact at 10×:** slow steps become steady-state, so "the run advanced twice" becomes a duplicate-message ticket class.
- **Fix:** thread an `AbortSignal` through `AdvanceDeps` → `StepContext` → every port call, abort it in
  `withTimeout`, and use the lease token the run already has as a **fencing token** that `appendEvent`/
  `saveRun` check, so an abandoned advance fails fast instead of half-succeeding. Invariant: *a timed-out
  advance can no longer perform a recorded action.*
- **OSS precedent:** Temporal `CancellationScope` + activity heartbeat fences late writes; Zeebe's
  `timeout` + `failJob(retries)` gives the same guarantee at the job boundary.
- **Effort / risk:** M / medium; **Depends on:** none; **blocks** `SRV-EX-03`.
  **Do not:** raise `SWEEP_ITEM_TIMEOUT_MS` — that widens the window.

### `SRV-EX-05` — cancellation is a status write, not an interruption
- **Symptom:** `POST /runs/:id/cancel` returns `ok` with the step's HTTP effect in flight; the effect lands anyway.
- **Evidence:** `cancelRun` reads with `getRun` (no claim), builds a `cancelled` row, saves it (`service.ts:408-431`).
  `TERMINAL` excludes `running` (`:96`), so a run a sweep is advancing is cancellable; and because `saveRun` writes
  only while `lease_token` matches (`store.ts:147-155`) while `cancelRun` passes whatever token it read, a cancel can
  be silently dropped after a reclaim rotates it. RFC-WORKFLOW-002 §9.2 recommends "cancel after the call returns",
  but the API does not say so, and acceptance item 5 in §7 ("a cancelled run sends nothing further") holds only for
  *subsequent* steps.
- **Root cause:** RC-EX-2 — cancellation has no representation in the execution path (no token, no between-step
  check); it is a row update the in-flight advance never observes.
- **Impact now:** cancelling a 50-recipient `foreach` stops it after the current item; the response does not say.
- **Impact at 10×:** the same, at the scale where cancel is the main lever for a runaway send.
- **Fix:** `cancelRun` claims first (409 when it cannot), writes `cancelled`, the runner checks `run.status`
  before each step and carries the abort signal from `SRV-EX-04`; the response reports
  `{cancelledAt, inFlightStep, effectOutcome}`. Invariant: *the API's cancellation answer is derived from where
  the run actually was.*
- **OSS precedent:** Inngest `cancelOn` and Temporal cancellation both document the guarantee at the effect
  boundary, so the caller knows what "cancelled" excludes.
- **Effort / risk:** S / low; **Depends on:** `SRV-EX-04`. **Do not:** delete acceptance item 5.

### `SRV-EX-06` — retry policy is declared eleven times and hand-rolled three more
- **Symptom:** the same failure gets a different attempt count and delay depending on which subsystem it passed
  through, and the one a tenant configures — workflow `retry` — has no backoff at all.
- **Evidence:** BullMQ `attempts`, **11 sites, 3 values, 5 delays**: `agent/service.ts:43` (`orchestrate` → 1,
  others 3, delay 2000), `analytics/queue.ts:63` (5, 1000), `webhooks/service.ts:139,194` and
  `webhooks/queue.ts:8` (5, 5000), `tenant/service.ts:39` (3, 5000), `tenant-registry/provisioning/queue.ts:31`
  (3, 2000), `integrations/provider-event-queue.ts:12` (5, 2000), `integrations/extension-dispatcher.ts:67`
  (5, 2000), `notifications/broadcast-queue.ts:13` (3, 10000), `notifications/delivery/queue.ts:31` (5, 5000).
  Hand-rolled loops: `runner.ts:198-204` (immediate, no delay, no jitter), the same loop again inside `foreach`
  (`runner.ts:689-702`), and `analytics/adapters/clickhouse.ts:157`. The tenant grammar caps attempts at 5
  (`document.ts:55,187-189`) and the manifest states the limitation honestly (`workflows/capabilities.ts:131`) —
  the code is not lying, it is the third policy.
- **Root cause:** RC-EX-3 — no shared `RetryPolicy` value object (attempts, backoff, jitter, retryable
  predicate) and no shared deadline, so each surface grows numbers; BullMQ's options are the reachable default
  for queued work, which is why that half looks consistent.
- **Impact now:** "will this retry?" needs the owning queue opened; a transient provider failure in a `foreach`
  burns all attempts within one tick.
- **Impact at 10×:** 11 uncoordinated policies against one downstream provider is how an outage becomes a self-inflicted overload.
- **Fix:** one `shared/retry.ts` `RetryPolicy` (`attempts`, `backoff`, `baseMs`, `maxMs`, `jitter`,
  `retryable`), used by the runner — which must **park** between attempts via the existing `next_step_at` sweep,
  no new mechanism — and mapped onto BullMQ options by every producer. Invariant: *attempts, delays and
  retryability are one object; no call site picks numbers.*
- **OSS precedent:** Step Functions `Retry` (`MaxAttempts`/`IntervalSeconds`/`BackoffRate`) is a
  definition-level object, which is the shape a tenant-authored workflow needs.
- **Effort / risk:** M / medium (11 producers); **Depends on:** none. **Do not:** `sleep()` inside `advance()`
  — it holds a worker slot and a lease.

### `SRV-EX-07` — the sweep ceiling was moved into a caller argument
- **Symptom:** [ANALYSIS-WORKFLOW-SCALE](../ANALYSIS-WORKFLOW-SCALE.md) §1 says "the ceiling is now a deployment
  number, not a loop", and RFC-002 H2 says the sweep drains batches until empty so N workers take disjoint
  runs. The only caller passes `50`, so a tick processes **one batch of 50** — the same 72 000
  run-advances/day the analysis called the old ceiling.
- **Evidence:** `bootstrap.ts:869-874` — `await workflows.service.resumeDue(50)`. `resumeDue(limit = 500)` loops
  `while (processed < limit)` (`service.ts:336-348`), so `limit` is the hard per-tick cap and `SWEEP_BATCH = 100`
  (`:101`) is never reached. The schedule is **one repeatable job per schedule id** (`schedules/worker.ts:16-35`),
  executed by one worker at `SCHEDULE_CONCURRENCY` 2 (`:56`) — adding replicas does not add sweeps: H2's missing half.
- **Root cause:** RC-EX-3 — the throughput budget is an argument at a call site rather than a property of the
  scheduler, so the documented design and the deployed behaviour diverge with no code looking wrong.
- **Impact now:** the design record is wrong where the next capacity decision will quote it; the backlog
  endpoint (`api.ts:141-146`) will show a growing `oldestWaitingAt` while the claim machinery is idle.
- **Impact at 10×:** a 10 000-run burst drains in 3.3 h with the database idle, whatever the worker count.
- **Fix:** make the tick contract explicit — `resumeDue({ untilEmpty: true, budgetMs })`, the schedule handler
  passing a *time* budget, the sweep looping until the claim is empty or the budget is spent, `SWEEP_BUDGET_MS`
  exposed beside `SWEEP_CONCURRENCY`. Invariant: *capacity is bounded by time and pool size, not a closure literal.*
- **OSS precedent:** Sidekiq/GoodJob-style schedulers bound a poll cycle by duration and re-enqueue at once when
  work remains — what makes "add workers" meaningful for a sweep.
- **Effort / risk:** S / low; **Depends on:** `SRV-EX-04` (draining harder widens the duplicate-advance window).
  **Do not:** change the analysis's number to 72 000 — fix the caller.

### `SRV-EX-08` — two of nine agent tools have no subject check, and the approval guard is dead
- **Symptom:** an agent can call any connected OAuth integration and read the org's analytics, while a
  `human_approval` classification on five other tools is never consulted; nothing fails when a tool omits
  authorization entirely.
- **Evidence:** `nango_trigger` is constructed with only `integrations` and `orgId`
  (`mastra/tools/nango-trigger.ts:5-8`) and calls `integrations.triggerOAuthAction(orgId, …)` with no subject
  (`:18-23`); `readAnalytics` likewise (`mastra/tools/read-analytics.ts:5-8`). Both factories therefore *cannot*
  check a subject — the dependency is absent by construction. Contrast `patchLayoutDraft`, which resolves the agent
  and calls `agentCanEditDocument` (`patch-layout-draft.ts:69-79`) before writing the live document (including
  published layouts, per its description at `:35`). `TOOL_GUARDS` classifies five tools `human_approval`
  (`mastra/guards.ts:8-12`) but the only consumer reads `=== "denied"` (`:34-36`) and `resolveActiveTools` filters
  on `!isToolDenied` alone (`:39-43`) — the label changes no behaviour, and the write happens before any approval.
  The only human control is post-hoc task approve/reject (`routes/tasks.ts:137-186`) with layout revert as
  compensation (`revert-layout-patch.ts`).
- **Root cause:** RC-EX-4 — the tool contract (`createTool` + a guard map keyed by string) has no **required**
  authorize step, so authorization is an optional argument a factory may not receive and a classification
  nothing enforces.
- **Impact now:** the trust boundary is per-tool by convention; `nango_trigger` reaches every connected
  integration with no `onBehalfOf` scoping and no draft gate.
- **Impact at 10×:** every new tool is a fresh chance to omit the check, and the fifth `human_approval` label implies a gate.
- **Fix:** put authorization in the factory's *type* — `guardedTool({ id, kind: "read"|"draft"|"external",
  authorize, execute })` that cannot be constructed without `authorize`; delete `TOOL_GUARDS` and derive the
  deny list from the wrapper; external side-effect tools require an explicit per-org allowlist, not a default.
  Invariant: *a tool that does not state its authorization cannot be registered.*
- **OSS precedent:** Mastra/LangChain register tools in a map, so the wrapper is the registration point — the
  same shape makes the check mandatory. The Zanzibar-style checks this repo already uses for documents are the
  semantics to keep.
- **Effort / risk:** M / medium; **Depends on:** `SRV-EX-02`. **Do not:** add `if (tool === "nango_trigger")`
  in the executor.

### `SRV-EX-09` — agent runs are bounded in steps, unbounded in prompt and cost
- **Symptom:** the loop is bounded; the input and the spend are not — a 400 KB prompt is accepted, no per-org token
  ceiling exists, and tokens are recorded after the money is spent.
- **Evidence:** `maxSteps` = `input.maxSteps ?? process.env.AGENT_MAX_STEPS ?? "10"` (`mastra/executor.ts:122`)
  passed to `agent.generate` (`:290-293`) — a bounded loop. Prompt: `POST /tasks` reads `body.prompt` with no
  length bound (`routes/tasks.ts:69-101`); the only size limits are on *history*
  (`MAX_HISTORY_TURNS` 24, `MAX_TURN_CHARS` 2 000, `orchestrate-prompt.ts:6-7`) while the latest message is
  concatenated unbounded (`:34-43`). Cost: `totalUsage.totalTokens` is summed into `tokens`
  (`executor.ts:323-324`) and stored on the task (`worker.ts:95-98` → `entity.ts:74-85`); a search for
  `budget|quota|maxTokens|costUsd` over `packages/server/src` finds no per-org or per-agent ceiling — only
  `ai-generation`'s per-call `max_tokens: 2000` (`providers.ts:57,86`).
- **Root cause:** RC-EX-4 — the run has no resource envelope: limits are per-call env defaults, not a per-tenant
  allowance attached to the run, so there is nothing to enforce against or report.
- **Impact now:** one task can spend without limit; the operator sees `tokens` only afterwards.
- **Impact at 10×:** cost becomes the binding constraint, found on an invoice; an oversized prompt breaks reliability first.
- **Fix:** a `RunBudget` value object on the task row — `{maxInputChars, maxSteps, maxTokens, maxCostUsd,
  spentTokens}` — parsed at `POST /tasks` (reject over-size with 422, never truncate), decremented by the
  executor, checked before each `generate`, and persisted so the ceiling is inspectable while live. Invariant:
  *no model call without remaining budget.*
- **OSS precedent:** Trigger.dev and LangSmith-style run metadata attach usage limits to the run, making the
  bill attributable per run and enforceable per tenant.
- **Effort / risk:** S / low; **Depends on:** `SRV-EX-01`. **Do not:** treat `AGENT_MAX_STEPS` as cost control —
  it bounds calls, not payloads.

### `SRV-EX-10` — the machine engine accepts a definition surface it does not execute
- **Symptom:** a definition declaring `entry`/`exit` actions or named transition `actions` validates, persists,
  then does nothing at run time — the failure mode `document.ts:8-10` forbids for workflows ("nothing may accept
  a step this file rejects… never silent").
- **Evidence:** `MachineState` declares `entry?`/`exit?` and `MachineTransition.actions?`
  (`machines/ports.ts:11,19`), and `normalizeMachineDefinition` normalizes all three
  (`machine-config.ts:53-54,71-73`). `startActor` builds states with only `{ type: state.final ? …, on: … }`
  (`engine.ts:415-421`) and transitions with only `target`, `guard`, `assign(...)` (`:421-471`) — `entry`,
  `exit` and `actions` are never read. **Q5:** this is not a custom engine — it is XState v5
  (`import { assign, createActor, createMachine } from "xstate"`, `:1`) used as a flat-subset interpreter: a new
  actor is constructed and stopped per call (`:405-489`, `stop()` at `:135,:243`), hierarchy is rejected at run
  time (`stateValue` throws "Only flat XState states are supported", `:491-494`), `entry`/`exit`/invoked/delayed
  transitions are not wired, and inspection is impossible because the actor never outlives the call. No-op
  transitions are detected by `JSON.stringify` context equality (`:496-498`) and reported as a 422, so a
  legitimate self-transition cannot be distinguished from a refused event. XState appears in exactly **1** file
  (`grep -l 'from "xstate"' packages` → `machines/engine.ts`) and 1 dependency (`package.json:77`): one engine,
  but **two definition languages** with overlapping semantics (`MachineTransition.target` vs `WorkflowStep.next`,
  `guard` vs `switch.when`).
- **Root cause:** RC-EX-5 — the persisted definition type is wider than the executable subset; the gap is
  closed only in prose (`machine-config.ts:17-20` says "the XState-shaped subset consumed by the ephemeral
  actor builder") while the type still exposes the rest.
- **Impact now:** `generateMachineDraft` writes live definitions (dependency-map item 6), so a generated
  definition can carry inert fields: successful publish, silent no-op.
- **Impact at 10×:** a migration concern, not a load one — an inert-field definition cannot be translated faithfully.
- **Fix:** either implement `entry`/`exit`/`actions` as real actions (one callback per registered name, using
  the same `guards` registry idiom) **or** narrow the types and reject those keys in `normalizeMachineDefinition`.
  No third option. Invariant: *the definition type is the executable subset, so "validated" means "runs".*
- **OSS precedent:** XState v5 persists actors with `getPersistedSnapshot`/`createActor(snapshot)` and supports
  `entry`/`exit`/`invoke`/`after`; keeping *whole* semantics is why a flat interpreter is the thing to avoid.
- **Effort / risk:** S (narrow) / M (implement) · low/medium; **Depends on:** the deletion decision in
  [ANALYSIS-XSTATE-DEPENDENCY-MAP](../ANALYSIS-XSTATE-DEPENDENCY-MAP.md). **Do not:** implement `entry` in the
  agent's draft tool only — the gap is in the engine.

### `SRV-EX-11` — the grammar file is four files, and the step registry is mirrored ten times
- **Symptom:** adding a step type is a six-file edit where five are lists that must stay in lockstep, and
  missing one fails at run time ("unknown step") rather than at compile time.
- **Evidence on Q2 — what is `document.ts`?** Not execution: 858 lines holding (a) the zod grammar and limits
  (`document.ts:24-282`), (b) human summaries (`:314-330`), (c) the validator with cross-step checks (`:577-858`),
  and (d) **a runtime primitive** — the JSONata compiler the runner imports (`compileTransformExpression`,
  `:373-375`, used at `runner.ts:395`). The (a)+(c) vs `runner.ts` split is clean; (d) leaks execution into the
  contract module. **Is the runner a long switch?** No — dispatch is `Record<WorkflowStepType, StepExecutor>` with
  10 entries (`runner.ts:383-541`), the right shape. The cost is **10 duplicated narrowing guards**
  (`if (!("send" in step))` at `:385,389,393,411,415,456,490,494,503,538`) repeating what the union already knows,
  plus **five parallel 10-element lists** that must be edited together: `WORKFLOW_STEP_TYPES`
  (`document.ts:24-35`), `stepSchemas` (`:249-260`), the `workflowStepSchema` union (`:264-275`),
  `stepParametersSchema` with 10 `case`s (`:288-311`), `WORKFLOW_STEP_SUMMARIES` (`:314-330`) — and `EXECUTORS`
  (`runner.ts:383`). `advance()` itself is 245 lines with **11 return points** across 5 result kinds (`:92-336`).
- **Root cause:** RC-EX-5 — "one source of truth" holds for the *manifest* (`capabilities.ts` derives from
  `document.ts`) but not for the *union*: TypeScript already encodes type→shape, yet the code re-lists it in five
  arrays and re-narrows it ten times because the type is a *key* on the step rather than a `kind` field.
- **Impact now:** a new step compiles after five edits and fails as "unknown step" if the sixth is missed
  (`runner.ts:548-550`); review cost is 6 files per vocabulary change.
- **Impact at 10×:** the vocabulary grows (RFC-001 §14: `call`, `task`, `fork`); the fan-out repeats, and the `in step` guards hide a wrong narrowing.
- **Fix:** give each step a discriminant (`{id, kind: "send", retry?, next?, params}`) so one `switch
  (step.kind)` narrows for free; build `stepSchemas` as `Record<WorkflowStepType, ZodType>` and derive
  `WORKFLOW_STEP_TYPES` from `Object.keys(...)` (deleting two lists and the 10 `case`s); move
  `compileTransformExpression` to `runtime/expression.ts`, leaving `document.ts` a pure contract. Invariant:
  *one list, one discriminant; a step type missing an executor is a type error.*
- **OSS precedent:** ASL types state kinds with a discriminant and generates the state registry from the type
  definition; Camunda's element types are one enum with one handler map.
- **Effort / risk:** M / medium (touches every definition fixture); **Depends on:** none.
  **Do not:** keep the `in step` guards "for safety" — `stepKind()` (`runner.ts:552-556`) already narrows.

### `SRV-EX-12` — two of eight executing routes can exceed any proxy timeout, and a run has no trace id
- **Symptom (Q8):** `POST /api/workflows/events` advances up to 50 waiting runs **sequentially** in the request,
  each up to 20 steps with effects — up to 1 000 step executions with no deadline and no async handoff;
  `POST /api/workflows/runs` advances up to 20 steps inline. Both can exceed a 30–60 s proxy timeout.
- **Evidence:** `api.ts:169-193` → `service.deliverEvent(…, limit = 50)` (`service.ts:377`) with a `for` loop of
  `claimRun` + `advanceAndView` (`:383-394`) and **no** `withTimeout`, unlike the sweep (`:354`); `api.ts:109-124`
  → `startRun` → `advanceAndView` (`service.ts:305`), also untimed. The two surfaces that do it right enqueue:
  `POST /api/agents/tasks` (`agent/service.ts:31-46`) and `POST /api/eval/runs` (`eval/api.ts:135-146`).
  Count: **8 inline-executing POST routes** (3 workflows, 4 machines at `routes/instances.ts:72,112,157,172`,
  1 capabilities) vs **2 queued**.
  **Q9:** the run id reaches 1 of 3 effects — `notify` gets `trigger/to/idempotencyKey/userId/variables/locale`
  and **no run id** (`workflows/ports.ts:158-169`, call site `bootstrap.ts:470-478`), while the export handler does
  get `workflowRunId` (`ports.ts:197-203`). No span exists anywhere in `domains/workflows` (no
  `eventBus|startSpan|startActiveSpan` match), so a run cannot be joined to the request or provider trace that
  caused it; machines publish Redis events (`engine.ts:202`) with no spans; only the agent propagates context
  (`agent/service.ts:40` → `worker.ts:49-56`). Related: the completion notify key is
  `agent-task:${type}:${notify.userId}` (`bootstrap.ts:533`) — not per task, so two completed tasks of the same
  type share a key (whether that suppresses the notice depends on `notify` — **not verified**).
- **Root cause:** RC-EX-1 — "start a run" has no uniform async handoff and no correlation identity, so each route
  picks its own synchronicity and each subsystem invents its own record of "what happened" (event table vs Redis
  events vs OTel spans).
- **Impact now:** an event burst holds an HTTP and a DB connection for its duration; `GET /runs/:id` explains what
  happened but nothing links it to the trace that caused it.
- **Impact at 10×:** the event route is the seam for every provider (P3) and its work scales with fan-out — the first to time out, retries amplifying it.
- **Fix:** (a) make both workflow routes **202 + enqueue** (`kind: "workflow.advance"`), moving
  `resumeRun`/`deliverEvent` into the worker and keeping the inline driver only for callers declaring a latency
  budget; (b) add `runId` to `notify`'s port, start one span per advance (`run.id`/`step.id` attributes), and add
  `traceparent` to the run row so a resume is the *same* trace. Invariant: *every effect and resumed tick is
  attributable to one run id, and no HTTP request performs unbounded tenant work.*
- **OSS precedent:** Inngest and Trigger.dev never execute a run inside the inbound HTTP call — the webhook returns
  202 and the run id rides into every step span; this repo already accepted that split for agents and eval.
- **Effort / risk:** M / medium; **Depends on:** `SRV-EX-04`. **Do not:** raise the HTTP server timeout — the request
  would then hold a database connection for minutes.

## 4. What is already right (protect it)

- **The per-step checkpoint and its rationale** — `currentStep` advances only after the effect and its event
  (`runner.ts:279-320`); keying on `stepCount` rather than `attempt` is documented and correct (RFC-002 §10 dev. 1).
- **Leased rows with a CAS write** — `saveRun` refuses a stale token and cannot revive a terminal run
  (`store.ts:147-155`); `claimDueRuns` is one atomic `FOR UPDATE SKIP LOCKED` statement with a per-tenant cap
  (`:169-203`); `reclaimExpiredLeases` exists (`:220-230`). `SRV-EX-01`'s port must *become* this, not replace it.
- **The append-only timeline with store-assigned `seq`** (`store.ts:297-305`, unique `(run_id, seq)` at
  `workflows/schema.ts:97`) — the basis for `SRV-EX-03`'s ledger.
- **The grammar's refusal to be silent** — unknown step type / parameter with "did you mean", `switch` without a
  default, `wait` inside `foreach` all fail at publish (`document.ts:602-663,776-836`); the drift test
  (`runner.ts:543-546`) and the honest `notYet` list (`workflows/capabilities.ts:65-101`) keep it that way, and the
  run-time refusals (`runner.ts:441-446`, `:648-651`) are the habit the findings above extend.
- **Machines' outbox relay** (`transition-relay.ts:100`, marker at `engine.ts:218-227`): a committed transition
  whose publish was lost is re-published from the log — the strongest durability idea here.

## 5. Enforcement (make it stay fixed)

1. **Every effect handler is replay-safe — a test.** In `workflows/runner.test.ts`, a table-driven case per step
   type feeds the *same* `StepContext` (same `runId`, `stepCount`, `iteration`) through the executor twice with a
   counting port and asserts the identical `idempotencyKey` and a no-op second call. It passes today for
   `send`/`export` and **fails for `workflow`** (`service.ts:179`) — that failure is `SRV-EX-03`'s acceptance
   criterion, and it fails again for any executor that invents its own key.
2. **One retry policy — a lint rule.** `no-restricted-syntax` fails on a property named `attempts` or `backoff`
   outside `shared/retry.ts`: all 11 BullMQ sites and the hand-rolled loop must import it. Same shape as
   `ANALYSIS-XSTATE-DEPENDENCY-MAP` §4.1's "no new imports" rule.
3. **A run survives the process — an integration test that disposes the store.** In `workflows/service.test.ts`,
   drive `send → wait → send` against Postgres, dispose the store mid-run (the `scripts/workflow-smoke.ts`
   pattern), re-create, sweep, and assert one send before, one after, monotonic `stepCount`, ordered timeline.
   Then interrupt a `workflow` step between child completion and parent checkpoint and assert **one** child run.
4. **Timeout and cancel semantics — assert the negative.** After the per-run timeout fires, assert the counting
   port receives **no** further calls, and that a cancel during in-flight execution reports the effect outcome.
   The assertion that fails today is "no effect after `withTimeout` resolves" (`service.ts:107-117`).
5. **Tool authorization is mandatory — a compile-time check.** A wrapper whose parameter type requires
   `authorize`, plus a `satisfies` clause over the tool map, makes a tool without it a type error; delete the
   `human_approval` entries (`mastra/guards.ts:8-12`).
6. **Definition ⊆ execution — a drift test per engine.** Mirror the workflow drift test for machines: every key
   `normalizeMachineDefinition` accepts must influence a transition, so an `entry` definition must change state or
   be rejected. It fails today (`SRV-EX-10`).
7. **Route class — one annotation.** Mark each executing route `inline: true | queued` in a table the API tests
   iterate, and fail CI if a route calling `advance`/`deliverEvent`/a capability handler is unmarked and untimed.

## 6. Not verified

- **Whether `notify()` dedupes on `idempotencyKey`** — `SRV-EX-03/04/12` lean on it, RFC-002 §10 hands
  delivery-layer dedupe to COMMS-005/P3 and it is unproven here. This also settles the `agent-task:${type}:${userId}`
  key's consequence (`bootstrap.ts:533`: suppressed second notice vs no dedupe at all). Check:
  `rg -n "idempotencyKey" packages/server/src/domains/notifications` plus a two-call test on the delivery table.
- **Whether two replicas can run `workflows-resume` at once.** Verified one repeatable scheduler key per schedule
  (`schedules/worker.ts:16-35`) and a single-job worker; BullMQ lock expiry was not exercised. `static-only`.
- **`POST /api/workflows/events` latency** — the 50 × 20 count is from code; no load test and no proxy timeout
  value in this repository were read. **`eval` as an execution surface:** verified it enqueues
  (`eval/api.ts:146`) with its own `runId` (`eval/job.ts:155`), but its job semantics, retries and worker were not
  read, so it is excluded from `SRV-EX-06`'s retry counts and `SRV-EX-03`'s durability claims.
- **`AGENT_ORCHESTRATE_ENABLED` in deployed environments** — `orchestrateEnabled()` is true unless explicitly
  `false`/`0` (`mastra/executor.ts:40-43`). `static-only`.
- **Whether any real machine definition uses `entry`/`exit`/`actions`** — the code path is proven, seeded and
  tenant-authored data were not inspected. Check: `select org_id, name from machine_definitions where
  definition::text ~ '"(entry|exit|actions)"'`. **Cost figures:** none available; `SRV-EX-09` is structural.
