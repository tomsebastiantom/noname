# RFC — COMMS-005: workflows (design, gap analysis, engine choice)

**Status:** **Design — decisions in §8 open**
**Date:** 2026-11-25
**Depends on:** [RFC-COMMS-001](2026-11-23/RFC-COMMS-001-FOUNDATION.md) (notify, gate, lanes) · `domains/machines` · `domains/audiences`
**Supersedes:** the one-paragraph sketch in [RFC-COMMS-000](2026-11-23/RFC-COMMS-000-PROGRAM.md) §7

---

## 1. What we mean by a workflow

An operator describes a sequence; the platform runs it per recipient:

```
When [order paid] → Send [receipt] → Wait [2 days] → If [in audience: repeat buyers] → Send [SMS]
```

The value is not "another automation builder". It is that the bar for a branch can be **an audience**
(a live segment), not a hand-maintained flag list — the same definition that powers content targeting
and measurement. No vendor in the RFC-002 comparison can copy that, because they do not have the
segment store.

## 2. What already exists (verified, not assumed)

| Piece | Evidence | Reusable for 005 |
|---|---|---|
| Machine engine | `domains/machines/engine.ts` — states, transitions, guards, CAS, transition log + relay | yes |
| Guard registry | `registerGuard(name, fn)` (`engine.ts:19`), wired in `bootstrap.ts` via `createCommerceMachineGuards` | yes, pattern for an audience guard |
| Versioned definitions | `machine_definitions` + `machine_definition_versions`; instances pin `definitionVersion` | yes |
| Send step | `domains/machines/transition-notify.ts` — a transition carrying `params.notify` calls `notify()` | yes |
| Audience store | `domains/audiences` — definitions, versions, membership, rule evaluator | the branch condition |
| Capabilities | `domains/capabilities` — permission-checked, idempotent, tenant-scoped | the define/start surface |
| Agent drafting | `agent/mastra/tools/generate-machine-draft.ts` — description → definition → `machines.define` | partially, see §5 |
| Definition API | `POST /api/machines/definitions` (`MACHINES_DEFINE`) | human editing |

## 3. The four gaps, and how to close each

### Gap 1 — there is no durable "wait"

**Evidence.** `comms_scheduled` replays a `notify` payload (`domains/notifications/scheduled.ts`);
there is no way to schedule a *machine transition*. `machines` has no timer of its own.

**Why it matters.** Every useful workflow has a delay. Without one, only "send now, send now" exists —
which is a broadcast, not a workflow.

**Options.**

| Option | Shape | Verdict |
|---|---|---|
| **A. Generalise the existing scheduler** | `comms_scheduled` gains `kind: "notify" \| "machine"`; the one-minute scanner dispatches either `notify()` or `machines.transition(orgId, instanceId, "RESUME")` | **recommended** — one scanner, one table, one at-least-once story, already load-tested |
| B. New `machine_scheduled_events` table | A second scanner and a second "did it run?" question | no — duplicates what A already proves |
| C. XState `after` transitions | Built into the language | no — see §4: timers are in-memory actor state, cancelled on exit, and lost on rehydration ([xstate#1334](https://github.com/statelyai/xstate/issues/1334)) |

**Effort.** 3–4 d (payload widening, scanner branch, idempotency on replay, tests).
**Acceptance.** A workflow parked in `wait_2d` survives an API restart and resumes within 60 s of its
`deliverAt`, exactly once.

### Gap 2 — guards are synchronous, and an audience is a query

**Evidence.** `engine.ts` throws `"Asynchronous guards are not supported by XState transitions"` when a
guard returns a promise. XState agrees: guards "should be pure, synchronous functions"
([Stately guards](https://stately.ai/docs/xstate/v5/guards)).

**Why it matters.** "If in audience X" is a database query. A naive implementation fails at runtime,
not at design time.

**Options.**

| Option | Shape | Verdict |
|---|---|---|
| **A. Resolve on entry, guard the snapshot** | The step's entry resolves membership and writes `context.segments = ["repeat-buyers", …]`; the guard is a pure lookup in context | **recommended** — synchronous, and the decision is recorded in the instance for audit |
| B. Async pre-transition resolver | Engine gains `beforeTransition` hook; guards stay sync | heavier, and the value must be cached somewhere anyway |
| C. `invoke` a service | XState-native (`fromPromise`), but it makes each transition an actor with its own lifecycle — a rewrite of our stateless `transition()` model | not for v1 |

**Effort.** 2–3 d including the audience guard, cached resolution and a stale-context rule.
**Acceptance.** A branch on a live audience takes the right path, and the instance shows *why*
(`segments` in context, guard result in the transition log).

### Gap 3 — definitions publish on write, so "agent drafts, human approves" does not exist

**Evidence.** `saveDefinition` creates a version and makes it current in the same call
(`adapters/postgres.ts`); `POST /definitions` goes straight to `define`. The agent tool
`generateMachineDraft` calls `machines.define` too — **agent output is live on arrival**. The review
that exists (`task-review-guard`, artifacts) reviews the *task*, not the definition.

**Why it matters.** This is the difference between "an agent edits your production automations" and
"an agent proposes, a human publishes". For anything that messages customers, it must be the second.

**Options.**

| Option | Shape | Verdict |
|---|---|---|
| **A. Add `status: draft \| published` to `machine_definition_versions`** | `define` writes a draft; `publish` promotes; runtimes load the latest **published** | **recommended** — the CMS already has exactly this pattern; small and additive |
| B. Reuse documents/versions wholesale | definitions become documents | wrong abstraction: machines are runtime state, not content |
| C. Leave it, review after the fact | — | unacceptable for customer-facing sends |

**Effort.** 4–5 d (migration + `publish` endpoint + `load` semantics + UI affordance + tests).
**Acceptance.** An agent-created workflow cannot send anything until a human with `MACHINES_DEFINE`
publishes it; the draft is editable by both.

### Gap 4 — no collaborative editing of definitions

**Evidence.** Layouts and content are Yjs documents; machines are plain JSON over HTTP
(`routes/definitions.ts`). Two people editing one workflow overwrite each other.

**Why it matters.** It matters when a team edits the same workflow — less than gaps 1–3, more than
"never".

**Options.** (a) last-write-wins with optimistic concurrency (`expectedVersion`), **recommended for v1**;
(b) Yjs over the JSON, only if simultaneous editing is a real user request; (c) a lock/check-out model,
worse than both.

**Effort.** v1: 1 d (conditional update, 409 on stale). Collaborative: 1 week, later.

## 4. What XState actually gives us (checked against the docs)

| Question | Answer | Consequence |
|---|---|---|
| Async guards? | No — "pure, synchronous functions" ([docs](https://stately.ai/docs/xstate/v5/guards)) | Gap 2 is real, and XState will not close it |
| Delays? | Yes, `after` ([docs](https://stately.ai/docs/xstate/v5/delayed-transitions)) | but timers are actor-local and cancelled on state exit; rehydrating from a persisted snapshot loses them ([#1334](https://github.com/statelyai/xstate/issues/1334)) → our scheduler is the durable answer |
| Eventless chaining? | Yes, `always` | useful for "send → next step" without a dispatcher, but our engine applies one event per call, so a chain must be drained in a bounded loop |
| Persistence? | Snapshot + `restore` | we already do the equivalent with state + revision in Postgres; no change needed |
| Services/`invoke`? | Yes | would make each workflow an actor; that is a different runtime than our stateless transition function |

**Verdict: stay on XState**, and stop trying to make it durable. Our durable layer is Postgres +
the scheduler; XState is the pure transition function over a definition. That division is already
why the engine works.

## 5. Events: what dispatches them?

The definitions declare `on: { EVENT: … }`, and today transitions arrive from the API
(`POST /machines/:name/:id/transition`) or provider webhooks. A workflow has no operator typing events,
so **something must dispatch its internal ones**. Three kinds, three answers:

| Kind | Emitted by | Notes |
|---|---|---|
| **Automatic chaining** (send → next) | the runner, via `always` or a `STEP_DONE` event drained in a bounded loop | must be bounded (a self-loop is a hang) |
| **Resume after a wait** | the scheduler (`RESUME`) | Gap 1 |
| **External trigger** (order paid, form submitted) | provider events / capabilities | already exists |

Without a runner, a compiled workflow stops at the first step — this is the part a step-list compiler
must generate, and why "just write a definition" is not enough.

## 6. OSS options, compared honestly

| Engine | Model | Fit for our problem |
|---|---|---|
| **Temporal** | durable execution of *code*; long waits, retries, signals | excellent durability, wrong shape: our workflows are **tenant-authored data**, not deployed code. Running per-tenant task queues to execute JSON would be fighting the model |
| **Inngest** | event-driven functions, hosted or self-hosted | good ergonomics, still code-deploy per function; same mismatch |
| **Trigger.dev** | code tasks on their infra | same |
| **Restate** | durable execution, lightweight | same class as Temporal |
| **Upstash Workflow** | HTTP-step durability (`context.call`, sleeps) | interesting for "wait" but ties workflow length to HTTP ceilings ([comparison](https://upstash.com/blog/durable-workflow-engines-compared-every-major-option-in-2026)) |
| **Windmill** | self-hosted scripting + flows | strong for internal ops, not embeddable as a per-tenant customer feature |
| **n8n** | node integrations | integration breadth, not a multi-tenant primitive |

The recurring reason to say no: those engines execute **developer-authored code with a deploy**;
we need **customer-authored JSON executed under a tenant's permissions**, with our gate, consent,
frequency cap and audiences. Adopting any of them means running a second tenancy model alongside ours.

What we should steal from them instead: **at-least-once with idempotency keys** (we have: transition
log relay, `broadcast:{id}:{user}`, `comms_scheduled`), **bounded batches** (we have), and
**draft/promote for definitions** (gap 3 — they all have versioned deploys).

## 7. Visual editor: yes, but not first, and not one canvas

The runtime is a machine definition; the editor is a **separate surface over it**.

| Phase | Editor | Spec |
|---|---|---|
| v1 | **step list** (send / wait / if-audience), plain form controls | new json-render spec (`workflowBuilder`), because it is a form, not a canvas |
| v2 | node graph with branches | **canvas exception** — the documented case where json-render cannot express the surface; a bespoke editor over the same definition |
| storage | the machine definition is the source of truth; the editor layout is a document pointing at it | no second model |

A new spec is therefore needed for v1 (a form spec) and *not* for the definition format — changing
the definition to suit a UI would couple the runtime to the editor.

## 8. Plan and open decisions

**Phases (server-only until phase 4):**

1. **Compiler + send/wait** (gap 1): step list → definition, runner drains automatic steps, scheduler resumes. ~1 week.
2. **Audience branch** (gap 2): segment resolution on entry, pure guard, audit trail. ~1 week.
3. **Draft/publish** (gap 3): draft versions, publish endpoint, agent output lands as draft. ~1 week.
4. **Builder UI** (gap 7): step-list spec, then optionally canvas.

**Open decisions for the product owner:**

1. **Who may publish?** Recommend `MACHINES_DEFINE` only, not the agent's own token grant.
2. **Can a tenant edit a workflow that has running instances?** Recommend yes, and instances finish on
   their pinned version — already true; the question is whether the UI says so.
3. **Branch on audience: snapshot or live?** Recommend snapshot at entry, because it is auditable and
   because a sync guard cannot query.
4. **Wait limits.** Recommend 30 days and a visible "parked" count, so one bad workflow cannot quietly
   hold 100 k instances forever.

**Effort:** 3 weeks of runtime before any screen; 4–5 with the step-list builder.

## 9. What to borrow, from whom, and what copying is legal

We are **not** adopting any of these runtimes. The question is what to take from them. Patterns are
free; **code is not**, and the licences differ sharply:

| Project | Licence | May we copy code? |
|---|---|---|
| **Temporal** | MIT ([LICENSE](https://github.com/temporalio/temporal/blob/main/LICENSE)) | yes, with notice |
| **Trigger.dev** | Apache-2.0 ([trigger.dev](https://trigger.dev/)) | yes, with notice |
| **XState** (already a dependency) | MIT | yes |
| **BullMQ** (already a dependency) | MIT | yes |
| **Inngest** | server + CLI under **SSPL**, delayed Apache-2.0 publication | **no** — SSPL is not a permissive licence for a hosted product |
| **Restate** | **BSL 1.1**, converts to Apache-2.0 after four years | **no** (until the conversion date) |
| **Windmill** | AGPL-3.0 | **no** — copyleft would reach our service |
| **n8n** | Sustainable Use License | **no** |

Recommendation: **copy no code, copy four designs.** Each is small in our stack, and vendoring a
runtime would drag a second execution model in beside ours.

| Pattern | Where it comes from | What it becomes here |
|---|---|---|
| **Durable timers stored with the workflow state** | Temporal | Gap 1: `comms_scheduled` gains `kind`; the scanner resumes the instance. The timer is a row, so it survives a restart and a Redis flush |
| **Step-result memoization** (`step.run` stores its result; a retry skips it) | Inngest | A resumed workflow must not re-send. We already have per-recipient idempotency; the missing piece is a per-step marker in `context.steps` |
| **History compaction** (`continue-as-new`) | Temporal | Instances accumulate a transition row per step. After N transitions, compact to a snapshot row and keep the timeline for display, not replay |
| **Run metadata + concurrency limits** | Trigger.dev | A per-workflow concurrency cap via the existing admission counter, so one workflow cannot drain a lane |
| **Run history as a first-class screen** | Windmill / n8n | Phase 4 UI: a list of runs and a per-instance timeline. Operators trust what they can inspect |

**On "strengthen XState":** don't. Its docs are explicit that guards are pure and synchronous and
that `after` timers live in the actor ([guards](https://stately.ai/docs/xstate/v5/guards),
[delayed transitions](https://stately.ai/docs/xstate/v5/delayed-transitions)). Making it durable means
building a supervisor and a timer store — i.e. rebuilding what Postgres + the scanner already do.
Keep XState as the pure transition function, and strengthen **our** durable layer instead: scheduler
dispatch, step memo, compaction, run history.

## 10. Design principles (the ideas, before any code)

These are the ideas that make the limitations stop mattering. They improve what exists rather than
replacing it: three additions, the rest is reuse.

**1. XState is a compiler target, not a runtime.**
The operator authors a step list; the compiler emits a machine definition; the machine is a pure
routing table. Nothing durable lives in XState. Durability lives in Postgres rows. This single
framing explains every limitation and makes each one a design decision instead of a blocker.

**2. Resolve facts before the transition, never inside it.**
Audience membership, contact, consent, quiet hours: resolved into `context.facts` by an enricher
*before* the event is applied. Guards then stay pure and cheap, and every decision is recorded — so
"why did this person get the SMS" has an answer that is not "ask the database again".

**3. Time is a row, not a timer.**
A wait is a scheduled event. The scanner resumes it. It survives restarts and Redis flushes, it is
visible to operators ("47 parked"), and it can be cancelled by a business key — none of which an
in-memory timer can promise.

**4. Events are the contract; steps are the vocabulary.**
Operators never see `on: { STEP_DONE: … }`. They see send / wait / branch. The runtime speaks
events, and the run log *is* the event log — which is why the compiled definition must declare its
internal events explicitly instead of hiding them.

**5. At-least-once execution, exactly-once effects.**
Duplicate delivery is normal; duplicate *visible* action is the bug. Every step carries a key, every
resume checks the step memo, and every send already has an idempotency key. The goal is not "never
run twice", it is "running twice changes nothing".

**6. Bound everything.**
Max steps per run, max wait duration, cycle detection at compile time, per-workflow concurrency.
A workflow that can loop forever is a liability in a multi-tenant system long before it is a bug.

**7. The agent proposes, the human publishes, both edit one draft.**
The shared model is the definition and its draft state — not two copies. An agent writing to a draft
and a person editing the same draft is one code path with one approval gate.

**8. The run history is the product.**
Operators trust what they can inspect: a per-run timeline, which branch was taken and why, and why a
message was skipped (gate reason). A workflow system that cannot explain a missed message will not be
used for anything that matters.

**What this changes in what we have:** a `kind` on the scheduler (time), a fact resolver (async at the
boundary), and draft/publish versions (governance). Everything else — the engine, the gate, the
audiences, the transition log, the relay — is reused as-is.

## 11. Reversal: the model should be a workflow DSL, not a statechart

Sections 3–10 assumed we compile workflows into XState machines. That assumption is the source of
both "gaps" — and on inspection it is the wrong model. This section records the correction.

**What the engines that do this look like:**

| Engine | Wait | Branch | Time lives in |
|---|---|---|---|
| AWS Step Functions (ASL) | `Wait` is a **state type**, relative or absolute ([docs](https://docs.aws.amazon.com/step-functions/latest/dg/state-wait.html)) | `Choice` evaluates **the state input** (JSONPath/JSONata), not a callback ([docs](https://docs.aws.amazon.com/step-functions/latest/dg/state-choice.html)) | the engine's execution record |
| Azure Logic Apps | `Delay`/`Until` actions | `Switch`/conditions over run data | the engine |
| CNCF Serverless Workflow / Open Workflow DSL | `wait: { seconds }` is a task ([DSL ref](https://github.com/open-workflow-specification/specification/blob/main/dsl-reference.md#wait)) | `switch: case → when → then` | the runtime |
| Camunda 8 | timer events, durable jobs | expressions over variables | job/timer store |
| **XState** | `after` timer in the actor; lost on rehydration | guard = function, therefore **sync only** | the process |

The pattern is consistent: **workflow engines model steps and time; statechart libraries model states
of a system.** We chose the second for a job that needs the first. That is why "wait" and "audience
branch" arrived as *gaps* instead of as ordinary features.

**Proposed model** — a small workflow document with first-class steps, close to ASL's semantics but
narrower:

```json
{
  "name": "order-followup",
  "trigger": { "event": "order.paid" },
  "steps": [
    { "id": "receipt", "send": { "trigger": "order.receipt" } },
    { "id": "pause",   "wait": { "days": 2 } },
    { "id": "segment", "resolve": { "audience": "repeat-buyers" } },
    { "id": "branch",  "switch": [
        { "when": { "audience": "repeat-buyers" }, "then": "sms" },
        { "then": "end" }
    ]},
    { "id": "sms", "send": { "trigger": "order.followup", "channel": "sms" } }
  ]
}
```

Run state is a row: current step, `facts` (resolved segments), `runKey`, `next_step_at`. A worker
advances it. Consequences, compared with §3:

| Gap | Under the statechart model | Under the workflow model |
|---|---|---|
| Durable wait | new `kind` on a scheduler table, scanner dispatches a transition | `wait` sets `next_step_at`; the worker picks it up. **No gap** — it is a normal step |
| Async fact (audience) | forbidden in a guard; needs an enricher + pure lookup | `resolve` is a **step**; `switch` reads `facts`. **No gap** |
| Agent drafting | generate a machine definition | generate the same JSON a human edits |
| Visual editor | canvas over states that do not match the mental model | nodes = steps, edges = order — 1:1 |

**What we keep.** The decorative layer is unchanged and still reused: `notify()` with its gate, consent,
frequency cap and quiet hours; the scheduler/scanner; the audience store; the event relay; idempotency
keys; the run history. Nothing in COMMS-001..004 is thrown away.

**What changes.** `domains/machines` stays for what it is good at — cart/checkout, where the states are
legitimate and in-process. Workflows get their own small runner (`domains/workflows`), not a compiler
into XState.

**Effort.** ~2 weeks for the runner + steps (send / wait / resolve / switch / end) with tests, versus
~3 weeks for the statechart detour — and the result has fewer concepts, not more.

**Open decision.** Own schema (recommended now) or the Open Workflow DSL subset for portability. Own
schema first; an exporter is a later, one-way convenience.

## 12. Where this sits in the platform (and why not deployed functions)

There are exactly three ways to make a two-day wait survive a restart:

| Model | How durability works | Examples | Fit for us |
|---|---|---|---|
| **A. Replay-based orchestrator** | Your code runs in a deterministic loop; timers and step results are messages in a store; a crash replays history | Azure Durable Functions, Temporal, Restate | **no** — requires *deploying code*. Our tenants author workflows; they do not ship functions, and we will not run their code |
| **B. Declarative definition + engine** | The definition is data; the engine owns the execution record (current step, timers, history) | AWS Step Functions, Azure Logic Apps, Camunda, Serverless Workflow | **yes** — this is exactly our shape: tenant-authored JSON, platform-owned execution |
| **C. Library + our own rows** | A statechart library in-process, plus bolted-on timers and fact resolution | what §3 proposed with XState | works, but every primitive is a gap because the library does not model time or I/O |

So: "solved by functions that are deployed" is model **A**, and it is the one model we cannot use. What
we actually need is model **B** — which is also what the platform already does everywhere else.

### The platform's invariant

Every operator-facing capability here follows the same pattern:

> **Tenants author data. The platform executes it under their permissions.**

| Layer | Authored by tenants | Executed by | Model |
|---|---|---|---|
| Layouts | yes (layout document) | `<Renderer>` via the edge schema | data |
| Content | yes (content types, entries) | content service | data |
| Audiences | yes (rules) | membership projection | data |
| Commerce machines | seeded / vertical | `machines` engine | **library** (in-process, states are real) |
| **Comms workflows** | yes | *this RFC* | should be **data** |
| Integrations | credentials + syncs | **Nango** | data |

XState is the one row where a library model sits inside a data platform. For cart and checkout that is
correct — the states are the system's own and short-lived. For workflows it is the mismatch: the
"state" is a tenant's authored process, and its life is days.

**Nango's role is not this one.** Nango holds credentials and runs syncs/actions against external APIs
(commerce providers, payments). A workflow's **`call` step** would use it as the action layer — that is
a natural fit — but Nango is not a scheduler, not a run store, and not a branch evaluator. Conflating
the two would put external-credential machinery in the position of owning execution state.

### What "mimicking it with XState" taught us

The intent was right: explicit states, explicit transitions, nothing implicit. The mechanic was wrong:
timers and external facts live in the process under model C, so both had to be invented as platform
features. Under model B they are ordinary definition features (`wait`, `switch`), and the runner is
small because it only advances a row.

**Architecture verdict.** One layer changes — workflow orchestration moves from "library" to
"definition + runner". Everything else (edge, specs, content, audiences, comms gate, scheduler, event
relay, Nango) is unchanged and is reused by the runner as services.

## 13. One model, two execution classes — not two models

The objection is correct: two orchestration models is a cost with no upside. The answer is not "keep
XState forever", and not "rewrite commerce now" — it is **one definition model with two execution
classes**, the way AWS ships Step Functions Standard and Express over the same state language.

### Why cart and a workflow look different

| | Cart / checkout (today: XState) | Workflow (this RFC) |
|---|---|---|
| Lifetime | seconds, inside a request | days |
| Who authors it | us (vertical / seed) | the tenant |
| Latency budget | the HTTP response | minutes are fine |
| Branch source | context already in the request | data that must be fetched |
| Failure mode | retry the request | resume a parked run |

Those differences are **execution properties**, not model properties. A step list with `send` /
`switch` can describe a cart perfectly well — the cart simply has no `wait`, and must finish before
the response is written.

### The shape that removes the duplication

One runner, one definition format, two classes:

| Class | Behaviour | Used by |
|---|---|---|
| **inline** | advance steps synchronously until a blocking step (a `wait` or an external event); return the final state in the same request | cart, checkout, anything the browser is waiting on |
| **durable** | advance one step, persist the run row, park on `next_step_at`; a worker resumes | workflows, waits, approvals |

Same steps, same validation, same audit — only the *driver* differs. So "two ways" is really
"one model, two drivers", and the second driver is a loop around the first.

### Migration path (and why not today)

1. Build the runner with **inline** as a first-class mode, not an afterthought.
2. Ship a **mechanical translator** `machine definition → workflow definition` (states → steps,
   guards → `switch`, `initial` → first step). It is a small function because both are explicit.
3. Move cart/checkout when **either** a change is needed there anyway, **or** inline mode matches the
   current p99 on the load harness. Not before: it is production money-path code with no functional
   gain today.

**Exit criterion for the split** (so it does not become permanent by accident): the statechart engine
is deleted when the commerce machines run on the inline class and the load harness shows no
regression. Until then, `domains/machines` is a **legacy execution class**, not a second architecture.

**What would make us keep two forever:** if inline mode cannot hold the checkout latency budget
(a row write per transition may be too much at peak). Then commerce keeps its in-process path, and the
honest position is "one definition language, two storage engines" — still one model, still one
vocabulary, and the split is documented rather than discovered.

### 13.1 Correction: the cart is not short-lived either

§13 justified keeping two execution classes by "carts live for seconds". That is false, and the
exception matters:

| Cart reality | Duration | What it is |
|---|---|---|
| Payment pending (bank transfer, Boleto, async methods) | hours to days | **await an external event**, then branch on the result |
| Stock reservation expiry | 15–60 minutes | a **wait** that releases inventory |
| Abandoned-cart recovery | 1 hour, then 24 hours | a **wait** that sends, with a branch on whether the cart still exists |
| Post-purchase guarantee reminder | days | a **wait** then a send |

So lifecycle does not separate cart from workflow. **The cart is a workflow.** What separates them is
who authored it and how much migration risk it carries today.

This also adds a step the vocabulary was missing:

```json
{ "id": "payment", "await": { "event": "payment.succeeded", "timeout": { "days": 5 } } }
```

`wait` is "time passes"; `await` is "time passes *and* something may arrive first". Every durable engine
has both (`Wait` vs `Task`/callback; timer vs message catch event); we need both because the cart's
hardest case is exactly the second one.

**Consequence for the split.** Since both classes need timers and event waits, the durable runner is
the *general* engine, and the statechart is the special case. That inverts §13's phrasing: the split is
now justified **only** by migration cost — so:

1. **No new timed behaviour goes into `domains/machines`.** Abandoned-cart recovery, reservation expiry
   and payment awaits are built on the runner, in the cart's own repository of workflow definitions.
   Adding them to XState would deepen the debt for no benefit.
2. The cart's in-request transitions (add item, apply discount) stay on the current engine until the
   inline driver carries them; those are genuinely synchronous and have no timer.
3. The translator (`machine → workflow`) is what eventually removes the second class; each cart
   transition migrated deletes a statechart state rather than maintaining two copies.

So the exit criterion in §13 stands, but it is now a **plan**, not a preference: the statechart is
where the cart's *synchronous* rules live, and its remaining life is measured by how many of those
rules the inline driver can take.

---

## Appendix — evidence index

- Guards sync: [Stately guard docs](https://stately.ai/docs/xstate/v5/guards)
- Delayed transitions + lifecycle: [Stately `after` docs](https://stately.ai/docs/xstate/v5/delayed-transitions), rehydration defect [xstate#1334](https://github.com/statelyai/xstate/issues/1334)
- Durable engine landscape: [Upstash comparison, 2026](https://upstash.com/blog/durable-workflow-engines-compared-every-major-option-in-2026)
- Code in this repo: `domains/machines/{engine,ports,adapters/postgres,routes/definitions}.ts`, `domains/machines/transition-notify.ts`, `domains/notifications/{scheduled,service}.ts`, `agent/mastra/tools/generate-machine-draft.ts`
