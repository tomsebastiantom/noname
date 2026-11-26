# RFC — WORKFLOW-001: the execution model for long-running processes

**Status:** **Proposed — decisions in §7**
**Date:** 2026-11-25
**Consumers:** [RFC-COMMS-005](RFC-COMMS-005-WORKFLOWS.md) (first), commerce automation, 006 agent comms
**Supersedes:** the statechart model proposed in the first draft of RFC-COMMS-005

---

## 1. The decision

The platform runs **tenant-authored processes**, not developer-deployed code. Therefore:

> **One model: a workflow document of steps. Two execution drivers: inline and durable.**
> XState is retained as a *legacy execution class* for commerce's synchronous rules, with a translator
> and a deletion criterion — not as a second architecture.

The model is deliberately close to AWS Step Functions / Logic Apps / the Open Workflow DSL, because
those are the engines built for exactly this shape: JSON authored by someone who is not deploying code.

## 2. Why not XState as the engine

XState is a statechart library for systems whose states are the system's own. Two of our needs are
outside that model, and they are structural, not fixable:

| Need | XState | Evidence |
|---|---|---|
| Branch on data that must be fetched (an audience) | guards "should be pure, synchronous functions" | [Stately guards](https://stately.ai/docs/xstate/v5/guards) |
| Wait days, then resume after a restart | `after` timers live in the actor, cancelled on state exit, lost on rehydration | [Stately `after`](https://stately.ai/docs/xstate/v5/delayed-transitions), [xstate#1334](https://github.com/statelyai/xstate/issues/1334) |

The first draft of RFC-COMMS-005 treated both as *gaps to engineer around* (an enricher for facts, a
`kind` on the scheduler for waits). That is a signal the model is wrong: every engine that does
workflows has `wait` and `switch` as **definition primitives**.

## 3. The three durability models, and why B

| Model | How durability works | Examples | Verdict |
|---|---|---|---|
| **A. Replay-based orchestrator** | code in a deterministic loop; timers and step results are stored messages; crash replays history | Temporal, Azure Durable Functions, Restate | **No** — requires deploying code. Tenants author data; we will not run their code |
| **B. Definition + engine** | definition is data; the engine owns the run record, timers, history | Step Functions, Logic Apps, Camunda, Serverless Workflow | **Yes** |
| **C. Library + our rows** | statechart in-process plus bolted-on timers and fact resolution | XState + our scheduler | works, but every primitive is a gap |

B is also what the rest of the platform already does: **tenants author data, the platform executes it
under their permissions** (layouts, content, audiences). XState is the one library-model row.

## 4. The vocabulary

```json
{
  "name": "cart-recovery",
  "trigger": { "event": "cart.abandoned" },
  "steps": [
    { "id": "wait1",   "wait":  { "hours": 1 } },
    { "id": "alive",   "resolve": { "cart": { "id": "$.cartId", "exists": true } } },
    { "id": "branch",  "switch": [
        { "when": { "cart.exists": true }, "then": "email" },
        { "then": "end" }
    ]},
    { "id": "email",   "send": { "trigger": "cart.recovery", "channel": "email" } },
    { "id": "wait2",   "wait":  { "hours": 24 } },
    { "id": "pay",     "await": { "event": "payment.succeeded", "timeout": { "days": 5 } } }
  ]
}
```

| Step | Meaning |
|---|---|
| `send` | perform a comms send (the comms layer owns what that means) |
| `wait` | time passes; nothing may arrive |
| `await` | time passes **and** an external event may arrive first; `timeout` decides what happens if not |
| `resolve` | fetch a fact into `facts` (audience membership, cart exists, order status) |
| `switch` | pure branch over `facts` — no I/O, no callbacks |
| `end` | terminate the run |

`wait` vs `await` is the distinction every durable engine draws (`Wait` state vs callback; timer vs
message-catch event), and it is not cosmetic: a cart payment is an await, a recovery mail is a wait.

## 5. Two drivers, one model

| Driver | Behaviour | Used by |
|---|---|---|
| **inline** | advance synchronously until a blocking step (`wait`, `await`, external event); return the final state in the same request | cart add/apply-discount, checkout validation |
| **durable** | advance one step, persist the run row, park on `next_step_at`; a worker resumes | recovery mail, reservation expiry, payment awaits, comms workflows |

Same steps, same validation, same audit; the second driver is a loop around the first. This mirrors
Step Functions Standard vs Express. The inline driver is a **phase-1 requirement**, not an
optimisation — it is what makes the single model true for the cart.

## 6. Migration, and how the split closes

1. Build the runner with inline mode first-class.
2. Ship a mechanical translator `machine definition → workflow document` (states → steps, guards →
   `switch`, `initial` → first step).
3. **No new timed behaviour may be added to `domains/machines`.** Abandoned-cart recovery, reservation
   expiry and payment awaits are runner features. This is what stops the debt growing while the runner
   matures.
4. Delete `domains/machines` when commerce's synchronous rules run on the inline driver and the load
   harness shows no regression.

**Exception, stated up front:** if inline mode cannot hold checkout latency (a row write per
transition at peak), commerce keeps its in-process path and the position becomes "one definition
language, two storage engines" — documented, not discovered.

## 7. Open decisions

1. **Schema:** ours now, with a one-way exporter to the Open Workflow DSL (recommended) — or the DSL
   subset immediately.
2. **Run retention:** how long a finished run is kept for audit (recommend 90 days, and a compacted
   timeline after 30).
3. **Who publishes a definition** in a tenant: `MACHINES_DEFINE`-equivalent permission only, never an
   agent's own grant.
4. **Step budget:** max steps and max wait per run (recommend 100 steps, 30 days), so a bad definition
   cannot park 100k runs forever.

## 8. Observability is part of the model

A run must answer, without querying anything else:

- which step it is on, and since when;
- the `facts` it acted on (segments, cart existence, payment result);
- why it took a branch (`switch` result);
- why a `send` was skipped (the comms gate's reason, if the consumer is comms);
- every `wait`/`await` with its deadline.

A workflow system that cannot explain a missed message will not be trusted with anything that matters.

---

## Appendix — evidence

- Guards are pure and synchronous: [Stately guards](https://stately.ai/docs/xstate/v5/guards)
- `after` timers are actor-local and lost on rehydration: [Stately delayed transitions](https://stately.ai/docs/xstate/v5/delayed-transitions), [xstate#1334](https://github.com/statelyai/xstate/issues/1334)
- Declarative engines: [ASL `Wait`](https://docs.aws.amazon.com/step-functions/latest/dg/state-wait.html), [ASL `Choice`](https://docs.aws.amazon.com/step-functions/latest/dg/state-choice.html), [Open Workflow DSL `wait`/`switch`](https://github.com/open-workflow-specification/specification/blob/main/dsl-reference.md#wait)
- Orchestrator engines need deployed code: [Upstash comparison, 2026](https://upstash.com/blog/durable-workflow-engines-compared-every-major-option-in-2026)
