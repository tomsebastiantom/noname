# RFC — WORKFLOW-003: the cloud landscape, and the feature set it implies

**Status:** **Proposed — reference document**
**Date:** 2026-11-25
**Epic:** [EPIC-WORKFLOW-ENGINE](EPIC-WORKFLOW-ENGINE.md)
**Depends on:** [RFC-WORKFLOW-001](RFC-WORKFLOW-001-EXECUTION-MODEL.md) (model) · [RFC-WORKFLOW-002](RFC-WORKFLOW-002-RUNNER.md) (runner)

---

## 1. Why this RFC exists

The model is decided (001) and the runner designed (002). What is still unproven is the **feature
set**: are we shipping the things every comparable product has, and are we adding the things only we
can? This RFC compares ten products across the dimensions that matter, then derives the list we must
ship — for the workflow engine **and** for comms workflows specifically.

## 2. The comparison

| Product | Authoring | Durable wait | Await external / human | Branch | Loops | Reuse | Error handling |
|---|---|---|---|---|---|---|---|
| **AWS Step Functions (Standard)** | JSON (ASL) | `Wait` state, up to **1 year**, exactly-once ([docs](https://docs.aws.amazon.com/step-functions/latest/dg/choosing-workflow-type.html)) | task token callback | `Choice` over input | `Map` | child executions | `Retry`/`Catch` |
| **AWS Step Functions (Express)** | same ASL | **5 min** max, at-least-once | callback | same | `Map` | — | same |
| **Azure Logic Apps** | JSON workflow definition | `Delay`/`Until`, long-running | approvals, HTTP callbacks | `Switch`/conditions | `For each` | child workflows | scopes + retry policy |
| **Power Automate** | visual | `Delay` up to **30 days per run** ([limits](https://learn.microsoft.com/en-us/power-automate/limits-and-config#duration-limits)) | approvals (30-day cap; long ones need a two-flow pattern) | conditions/switch | apply-to-each | child flows | configure run-after |
| **Google Workflows** | YAML/JSON steps | step + sleep | **callbacks**: `create_callback_endpoint` + `await_callback` ([docs](https://docs.cloud.google.com/workflows/docs/creating-callback-endpoints)) | switch | for/parallel | **subworkflows** | retry/try-except |
| **Camunda 8** | BPMN (visual + XML) | timer events, durable jobs | **user tasks** | gateways | multi-instance | call activities | boundary events |
| **Temporal** | **code** | durable timers | signals | code | code | child workflows | retries |
| **Inngest** | **code** (step functions) | `step.sleep` | `step.waitForEvent` with `timeout` + `match` ([docs](https://www.inngest.com/docs/durable-execution/primitives/step-waitforevent)) | code | code | invoke | retries |
| **Trigger.dev** | **code** | `wait.for` | `wait.forToken` (approval tokens, idempotency key) ([docs](https://trigger.dev/docs/wait-for-token)) | code | code | trigger child task | retries |
| **n8n** | visual | Wait node | webhook wait | IF/switch | split-in-batches | sub-workflows | error workflow |
| **Windmill** | flows + scripts | sleep/suspend | approval steps | branch | for-loop | flows | retries |

Two lessons jump out:

1. **Data-defined products (ASL, Logic Apps, Workflows, Camunda) all have `Wait` and a
   switch-over-data as first-class primitives.** Code-defined products (Temporal, Inngest, Trigger.dev)
   get the same behaviour from the runtime's replay. Both families converge on *the same two features*.
2. **Human-in-the-loop is a token, not a special feature.** Trigger.dev's `wait.forToken` and Google's
   `await_callback` are the same idea: park, hand out a capability URL, resume on completion.

## 3. Table stakes — we cannot ship without these

| Feature | Why it is table stakes | Where it lands |
|---|---|---|
| Durable `wait` | every product has it | 001 §4, 002 |
| `await` external event with timeout | every product has it; timeout is a branch | 001 §4, 002 |
| Branch over data (`switch`) | every product has it; the whole reason XState failed | 001 §4 |
| Loop over items (`foreach`) with a cap | `Map`, `For each`, `apply-to-each` | 003 (vocabulary) |
| Sub-workflow reuse | child workflow in 5 of 11 products | 003 |
| Retry + error branch | every product has it | 003 |
| Run history, inspect, cancel | every product has it | 002 §8 |
| Version pinning of definitions | required to change a running process safely | 004 |
| Concurrency limits | otherwise one workflow drains the tenant | 002 §6 |
| Trigger types: event, schedule, manual | every product has all three | 005 |

## 4. Where only we can win

| Ours | Why no competitor can copy it |
|---|---|
| **Branch on a live audience** | the segment store is the platform's, not the workflow's; vendors store contacts, not operable segments |
| **Sends that respect the gate** | one `send` step inherits suppression, consent, quiet hours, frequency cap, sandbox — a workflow cannot accidentally bypass policy |
| **Approvals delivered over comms** | an approval step is `send` (with a token link) + `await` (token completed) — Trigger.dev has tokens but no inbox/email/SMS delivery; comms suites have delivery but no workflow engine |
| **One run explains itself** | gate skip reasons and segment membership are recorded per run, so "why didn't Jane get it" is answered in one place |

The third row is the product idea worth naming: **human-in-the-loop where the human is already a
contact**. That is a genuine gap in every product in the table.

## 5. Deliberately not table stakes

| Feature | Why we skip it |
|---|---|
| Connector catalog (hundreds) | Nango owns reach; duplicating it would be a second integration platform |
| Code step / inline scripts | becomes the default path and rots the safe one (n8n's Code node, Logic Apps inline code) |
| Arbitrary computation | `call` to the tenant's endpoint |
| Visual canvas in v1 | a step list covers the flows; canvas is a view, not the model |

## 6. The feature set, derived

**v1 (epic definition of done)**

`send` · `wait` · `await` · `resolve` · `switch` · `end`, inline + durable drivers, publish, run history,
capability manifest.

**v1.1 (closes the Logic Apps gap — §14 of 001)**

`transform` (JSONata) · `foreach` with concurrency cap · `retry` + `catch` · sub-workflows.

*(`transform`, `retry`/`catch`, `foreach` and sub-workflows shipped 2026-11-26 — RFC-WORKFLOW-004. Two deliberate
follow-ups remain: a wait inside a loop, and a sub-workflow that parks.)*

**v1.2 (comms superpowers)**

Approval steps (`send` token link + `await`), digest-aware sends, audience-targeted fan-out via the
broadcast worker.

**Later**

`fork`/`join`, canvas editor, tenant code ([007](RFC-WORKFLOW-007-TENANT-CODE-SANDBOX.md), on demand).

## 7. Comms workflows specifically

The engine is generic; comms is the first consumer. What comms must add on top:

| Comms need | Already exists | Workflows add |
|---|---|---|
| One message, policy-checked | RFC-COMMS-001 gate | a `send` **step** with the same gate |
| Time-based sequences | RFC-COMMS-003 delay/quiet hours | ordering, branches, follow-ups |
| Batch fan-out | RFC-COMMS-004 broadcast worker | targeted sequences per segment |
| Segment targeting | audiences | branching **on** membership |
| Explain a skip | gate reasons, contact events | the skip shown in the run timeline |
| Human approval | — | approval link delivered by comms, resumed by token |

**Acceptance for comms parity:** any sequence a competitor's "journey/automation" builder can express
with send, wait, branch-on-segment and stop-on-event must be expressible here — and additionally be
able to show *why* any single message was skipped.

## 8. Risks

| Risk | Mitigation |
|---|---|
| Chasing feature parity with 11 products forever | the list in §3 is closed; new items need a named customer flow |
| Waiting for the "right" vocabulary before shipping | v1 ships six steps; §6 additions are sequenced, not gated |
| Approval flow scope creep (delegation, escalation chains) | v1 approval = token link + timeout branch; escalation is a `wait` + resend |
| Comms policy bypass through workflows | every send goes through `notify()`; no workflow-level channel or suppression logic |

---

## Appendix — sources

- Step Functions Standard vs Express duration and guarantees: [AWS docs](https://docs.aws.amazon.com/step-functions/latest/dg/choosing-workflow-type.html)
- Google Workflows callbacks: [await_callback](https://docs.cloud.google.com/workflows/docs/creating-callback-endpoints)
- Inngest event waits with timeout and match: [step.waitForEvent](https://www.inngest.com/docs/durable-execution/primitives/step-waitforevent)
- Trigger.dev token waits and idempotency: [wait.forToken](https://trigger.dev/docs/wait-for-token)
- Power Automate 30-day run limit: [limits and config](https://learn.microsoft.com/en-us/power-automate/limits-and-config#duration-limits)
- Step Functions languages and `Choice`: [ASL](https://docs.aws.amazon.com/step-functions/latest/dg/concepts-amazon-states-language.html)
