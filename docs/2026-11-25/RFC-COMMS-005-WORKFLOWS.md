# RFC — COMMS-005: comms workflows (the operator's step list)

**Status:** **Design — depends on [RFC-WORKFLOW-001](RFC-WORKFLOW-001-EXECUTION-MODEL.md)**
**Date:** 2026-11-25
**Depends on:** [RFC-COMMS-001](2026-11-23/RFC-COMMS-001-FOUNDATION.md) (gate, lanes) · [RFC-COMMS-003](2026-11-23/RFC-COMMS-003-TIME.md) (time) · [RFC-COMMS-004](2026-11-23/RFC-COMMS-004-CONTROL-SURFACE.md) (audiences, broadcast) · **RFC-WORKFLOW-001** (execution model)
**Series:** [RFC-COMMS-000](2026-11-23/RFC-COMMS-000-PROGRAM.md)

---

## 1. What this RFC owns, and what it does not

The execution model — steps, drivers, durability, migration — is **RFC-WORKFLOW-001**, because it
applies beyond comms (cart recovery, reservation expiry, payment awaits). This RFC is the **comms
consumer** of that model: which steps an operator can use, what they mean for messaging, and how they
reuse the layers COMMS-001…004 already built.

Keeping them apart matters: the engine decision affects commerce, and a comms RFC that contained it
would be read by the wrong people at the wrong time.

## 2. The operator's model

```
When [order paid]
  → Send [receipt]
  → Wait [2 days]
  → If [in audience: repeat buyers] → Send [SMS]
  → Wait [7 days]
  → Await [review submitted, timeout 14 days] → Send [thank-you]
```

A workflow is a **step list**, authored as data, run by the platform under the tenant's permissions.
No code, no deploy, no per-tenant runtime.

## 3. Steps available to comms

The engine defines `send` / `wait` / `await` / `resolve` / `switch` / `end`. Comms pins their meaning:

| Step | Comms meaning |
|---|---|
| `send` | `notify(orgId, { trigger, userId, variables, channel? })` — the whole gate applies: suppression, consent, quiet hours, frequency cap, sandbox |
| `wait` | a delay; quiet hours still apply at send time, not at step time |
| `await` | wait for an external event (e.g. `review.submitted`) with a timeout; timeout is itself a branch |
| `resolve` | fetch a fact: `audience` membership, remaining credit, order status |
| `switch` | branch on `facts` — pure, recorded |
| `end` | terminate; the run log keeps the reason |

**A `send` that the gate skips does not fail the workflow.** It records the skip (`marketing:fatigued`,
`no_consent`, `suppressed`) and the run continues to the next step. That is the difference between a
workflow and a mail-merge: the workflow's job is to decide, the gate's job is to refuse.

## 4. What is reused (nothing is rebuilt)

| Need | Existing piece |
|---|---|
| Sending with all policy | `notifications/service.ts` `notify()` (COMMS-001…004) |
| Delay until a time | the scheduled row + one-minute scanner (COMMS-003) — now serving a step, not only a send |
| Branch on a segment | `audiences` membership + `listActiveMemberUserIds` (COMMS-004) |
| Why a message was refused | gate reasons + `comms_contact_events` |
| Per-run cost control | frequency cap (COMMS-004 §6.3), admission (COMMS-001 §5.2) |
| Broadcast at scale | `comms_broadcasts` worker (COMMS-004 §3) for "send to everyone in this audience" |

## 5. Acceptance

1. A two-step workflow (send → wait 2 days → send) resumes after an API restart, within 60 s of its
   deadline, exactly once.
2. A `switch` on a live audience takes the right path, and the run shows the `facts` it decided on.
3. A gate skip does not stop the run, and the run shows the gate's reason.
4. Quiet hours apply to the `send` step, not to the `wait` step.
5. A workflow authored by an agent cannot send until a human publishes it.
6. Every run can answer "which step, since when, facts, branch taken, skips" without another query.

## 6. Phases

| Phase | Scope | Depends on |
|---|---|---|
| 1 | runner + `send` / `wait` / `end`, scheduled step resume | WORKFLOW-001 phase 1 |
| 2 | `resolve` + `switch` (audience branch) | phase 1, audiences |
| 3 | draft → publish for workflow documents | WORKFLOW-001 §7.3 |
| 4 | step-list builder (json-render form), then run history | phases 1–3 |

## 7. Non-goals for v1

- Parallel branches and joins (the engine can add `fork`/`join` later; operators do not need it yet).
- Arbitrary HTTP calls from a workflow — that is Nango's job, behind a `resolve`/action step, and it
  widens the trust surface.
- Per-tenant code execution. Never.
- A canvas editor: v1 is a step list; a node graph is a later, separate surface over the same document.

## 8. Open questions

1. **Does a `wait` count against the frequency cap?** Recommend no — only `send` does.
2. **Should a workflow be able to cancel its own run** (e.g. "cart paid" ends the recovery flow)?
   Recommend yes via `await` + `switch`, not a special verb.
3. **Run retention for customers:** how long does a tenant see run history? (Engine RFC §7.2.)
4. **Cost visibility:** should the builder show "this will send ~N messages"? Recommend yes, from the
   audience count, before publish.

---

## Appendix — where the engine decisions live

- Steps, drivers, durability, migration: [RFC-WORKFLOW-001](RFC-WORKFLOW-001-EXECUTION-MODEL.md)
- The original gap analysis and the reversal from statecharts: RFC-COMMS-005 §11–13 in git history
  (`48de4f7`, `80780fe`), now absorbed by the engine RFC.
