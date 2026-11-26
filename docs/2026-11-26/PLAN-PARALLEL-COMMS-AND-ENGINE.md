# PLAN — comms and the workflow engine in parallel

**Date:** 2026-11-26
**Answers:** "can we keep building the comms layer while the workflow engine is not built?"
**Maps:** [ANALYSIS-XSTATE-DEPENDENCY-MAP](ANALYSIS-XSTATE-DEPENDENCY-MAP.md) · [EPIC-WORKFLOW-ENGINE](../2026-11-25/EPIC-WORKFLOW-ENGINE.md)

---

## 1. The short answer

**Yes.** The dependency runs one way:

```
workflow engine  ──►  notify()          (a step calls comms)
comms layer      ──►  nothing in the engine
```

Verified: no file under `domains/notifications` imports `machines` or anything from the planned
`workflows` domain. Comms already exposes the seam — `notify(orgId, input)` — and the engine will
consume it. Comms needs no change to be consumable, and no comms work is blocked on the runner.

The only shared piece is the **scheduler**, and even that is separable (§4).

## 2. Two tracks, one constraint

| Track | Can start now | Must wait for the engine |
|---|---|---|
| **A — comms** | everything in §3 | sequences, journeys, approvals |
| **B — workflow engine** | runner (`send`/`wait`), inline + durable drivers | comms steps are its first consumer |

The constraint is not technical, it is **review bandwidth**: both tracks want the same pair of eyes.
Recommendation: comms takes the smaller items while the runner's skeleton lands, then comms provides
the first real consumer for the runner.

## 3. Comms work that does not need the engine

| Item | Why it is independent | Size |
|---|---|---|
| **Broadcast UI** (panel over `POST /notifications/broadcast` + `GET /broadcasts/:id`) | endpoint exists, no orchestration | 1–2 d |
| **Cart → guest timezone wiring** (call `POST /notifications/contact/timezone` at checkout) | the endpoint exists; this closes the quiet-hours guest gap | 0.5–1 d |
| **Live push verification** (real APNs/FCM credentials + a device) | proves the adapters built in COMMS-002 | 0.5 d + credentials |
| **Scheduled-send dry-run → enforce rollout** (turn on the scanner per tenant) | `comms_scheduled` exists and is tested | 0.5 d |
| **Delivery webhook coverage** (provider events → status) | independent of orchestration | 1 d |
| **Inbox depth** (tabs, archive, unread badge edge cases) | the inbox API is done | 1 d |
| **Load test at the 5M target** (enqueue, gate, digest, broadcast) | harness exists | 1 d |
| **Preference centre polish** (per-trigger toggles surfaced, timezone edge cases) | route exists | 1 d |
| **Docs: operator guide for the People panel + broadcast** | no code dependency | 0.5 d |

These are the deferred items and loose ends from COMMS-001…004 — real customer value, zero engine
dependency.

## 4. The one shared thing: the scheduler

Both comms and the engine need "run something at a time". Today that is one table plus one
one-minute scanner. Two options:

| Option | Shape | Verdict |
|---|---|---|
| **A. Separate ticks** | `comms_scheduled` (comms) and `workflow_runs.next_step_at` (engine) each scanned by their own handler in the same cron | **recommended now** — zero coupling, each owns its query |
| B. Shared scheduler service | one dispatcher, pluggable job types | later, when there are three consumers |

Option A keeps the tracks independent: comms never waits for the engine's schema, and vice versa. The
cron already exists; adding a second handler is additive.

## 5. What the comms layer must *not* do while waiting

- Do not import the engine "just in case". The CI import rule (§4 of the dependency map) covers
  `domains/machines`; add the same for `domains/workflows` from comms.
- Do not put sequence logic into comms (e.g. a "send after 2 days" flag on a template). That is the
  engine's job; duplicating it creates the second model we spent this week removing.
- Do not block the broadcast UI on workflows. Broadcast is fan-out now; sequences are later and
  separately visible.

## 6. Suggested order over the next two weeks

| Week | Track A (comms) | Track B (engine) |
|---|---|---|
| 1 | broadcast UI; cart timezone wiring; live push verification | runner skeleton: schema, `advance()`, `send`/`wait`, restart test |
| 2 | scheduled rollout on; webhook coverage; load test | inline driver + the first comms `send` step behind a flag |

By the end of week 2 the engine has a real consumer and comms has shipped four deferred items. Neither
track blocked the other at any point.

## 7. Risks

| Risk | Mitigation |
|---|---|
| Two schedulers diverge (retry semantics, at-least-once) | both use the same rule: mark after success, idempotency key on the effect |
| Comms ships a sequence feature "temporarily" | rule in §5, enforced in review |
| Engine needs a comms change (e.g. a new send shape) | comms commits to `notify()` as the seam; additive params only |
| Review contention | size the items (all ≤ 2 d) so neither track blocks on a big review |
