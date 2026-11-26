# RFC series — COMMS: building the communication layer in slices

**Status:** **Program index** — this document allocates scope; it is not itself an RFC to approve
**Date:** 2026-11-23
**Baseline:** `43d4a6e`
**Supersedes for planning:** [RFC-COMMUNICATION-LAYER](RFC-COMMUNICATION-LAYER.md) §6–§8 (the single six-week wave)
**Retains as evidence:** [RFC-COMMUNICATION-LAYER](RFC-COMMUNICATION-LAYER.md) §3–§5 (what we have, what the field sells, the gap table)

---

## 1. The correction

The first RFC tried to do three jobs at once: compare us to six vendors, decide build-vs-buy, **and** plan a six-week
build. That is too much for one document to be reviewed, approved, sequenced and shipped — and it produced a plan whose
pieces have different risks, different owners and different definitions of done.

Novu and Knock took years and a team. We are not rebuilding them. We are building **the primitives our operator needs**,
each one independently shippable, each with a pass bar an operator can perform without a developer.

Two corrections from the first split are now folded in:

- **The foundation is one RFC, not two.** Contact/consent/suppression and the delivery pipe are the same invariant
  (addressable + permitted + inside a per-tenant budget). Splitting them let the pipe ship against a record it could not
  identify.
- **"Base layer" means both halves.** [RFC-COMMS-001](RFC-COMMS-001-FOUNDATION.md) is the record *and* the pipe.

So: **one program, six RFCs, one at a time.**

---

## 2. The series

| # | RFC | Owns | Does **not** own | Depends on | Est. |
|---|---|---|---|---|---|
| **001** | **The foundation** — the record and the pipe | contacts, consent ledger, suppression, one gate, test mode, two-lane queues, fairness, failover, body storage, People page | push/chat, per-channel content, time, the builder | — | **5–6 w** |
| **002** | **Channels** — reach without leaking email into SMS | push (APNs/FCM) + device tokens, per-channel templates, deep links, chat adapters later | scheduling, control surface | 001 | 2–3 w |
| **003** | **Time** — delay, digest, quiet hours | a cancellable scheduled-send primitive, digest windows, send windows/timezones | the builder UI | 001 | 2–3 w |
| **004** | **The control surface** — what the operator touches | broadcasts over audiences, inbox depth (unread, mark-all, tabs), preference centre | automation logic | 001 | 2 w |
| **005** | **Automations for operators** — the differentiator | the step-list builder over `machines`, audience guards, variant selection | a freeform canvas | 001–004 | 3 w |
| **006** | **Agent comms** — MCP, two-way | agent-authored messages, inbound reply routing | the agent platform | 001–004, [RFC-AGENTIC](RFC-AGENTIC-OPERATING-LAYER.md) | 2–3 w |

```
001 foundation ──┬── 002 channels ──┐
                 ├── 003 time ──────┼── 005 automations
                 └── 004 control ───┴── 006 agent comms
```

**Read the graph as "cannot start before", not "must finish before".** 002, 003 and 004 can run in parallel once 001
lands: they touch different tables, different workers and different UI.

---

## 3. Why 001 is first, and why it is the expensive one

Everything after it writes to the record or reads the pipe:

| Later RFC | What it needs from 001 |
|---|---|
| 002 channels | a place to hang device tokens, a `push` consent state, per-channel templates through the same gate |
| 003 time | `timezone` on the contact, a cancellable job, the bulk lane for digests |
| 004 broadcast | audience → **addresses**, per-recipient suppression/consent filtering, the bulk lane |
| 005 automations | "message the person in this segment" — recipient resolution and a lane per step |
| 006 agent comms | the same gate, so an agent cannot message a suppressed address |

Skipping it and going straight to push or broadcast is the trap the code is already in: `to` is a string, the phone comes
from `variables.phone`, a bounced address keeps receiving, and a 50k broadcast shares a queue with password resets.

**001 is the expensive one on purpose** (≈34 days). It is the only RFC that changes *how every message leaves the
platform*. Everything after it adds a channel, a time primitive or a surface — additive work against a stable base.

---

## 4. The scale target (shared by the series)

Every RFC designs against these numbers, so we do not re-litigate them per document. They are a **design target**, not a
forecast — the architecture should not need a rewrite at 10×.

| Dimension | Launch target | Design ceiling (no re-architecture) | Consequence |
|---|---|---|---|
| tenants | 100 | 1,000 | every table carries `org_id`; isolation by predicate, not by database |
| contacts | 250k | 5M | "is this address suppressed" must be one indexed probe |
| messages / month | 250k | 5M | avg ~2/s, peak ~200/s |
| enqueue latency (p99) | 50 ms | 50 ms | no scans on the send path; no per-send audience resolution |
| per-tenant fairness | one tenant at 100/s cannot slow the other 999 | same | admission control in the planner (001 §5.2) |
| transactional isolation | a 50k broadcast never delays a receipt | same | two lanes, two worker pools (001 §5.1) |

**The hard rule this imposes:** the send path performs **O(1) indexed lookups** — contact by id, suppression by
`(org_id, channel, address)`, consent by `(contact_id, purpose)` — and the queue carries an **id, not a body**.

---

## 5. Rules for every RFC in the series

1. **Operator-level pass bar.** Every acceptance test is something the operator does in the admin, not something a
   developer does with curl. If it needs a developer, the RFC is not done.
2. **One choke point.** Messages leave through one gate. A path that bypasses it is a review defect, not a shortcut.
3. **Ship alone.** Each RFC is deployable behind its own flag, with no dependency on a later RFC being finished.
4. **Evidence or it did not happen.** Every "we have" claim cites a path; every "we shipped" claim cites a test.
5. **No new noun without a table.** If two RFCs need it, it belongs in the earlier one.
6. **Non-goals are part of the RFC.** The vendor's feature list is not our backlog
   ([RFC-COMMUNICATION-LAYER](RFC-COMMUNICATION-LAYER.md) §1.1).
7. **No developer surface for the customer.** The operator is the user of this layer; anything that only an engineer can
   drive belongs in a later RFC or nowhere.

---

## 6. What happens to the existing documents

| Document | New role |
|---|---|
| [RFC-COMMUNICATION-LAYER](RFC-COMMUNICATION-LAYER.md) | **evidence base** — the field comparison, the code-verified inventory, the gap table. Its §6–§8 plan is superseded by this series and marked so. |
| [COMMUNICATION-LAYER](COMMUNICATION-LAYER.md) | early note; still the best short statement of "we already have 80% of noti" |
| [WORKFLOW-BUILDER](WORKFLOW-BUILDER.md) | stays as the product argument for 005; its `schedules`-as-delay claim is corrected in 001 and 003 |
| [RFC-FORMS-LAYER](RFC-FORMS-LAYER.md) | the **input** half of 001 — a form submission is the main way a contact is created |
| [RFC-AGENTIC-OPERATING-LAYER](RFC-AGENTIC-OPERATING-LAYER.md) | owns 006's agent platform context |

---

## 7. Program-level decisions requested

- **P1 — Approve the split.** Six RFCs, 001 first, each shipped and accepted on its own.
- **P2 — Approve the scale target** in §4 (adjust the numbers once, here, rather than per RFC).
- **P3 — Approve the one-gate rule.** No message path may bypass the contact gate, including agents and one-off admin
  sends.
- **P4 — Approve the two-lane topology.** Transactional and bulk never share a queue or a worker pool.

Once P1–P4 are accepted, the only document to review next is **001**.

---

## 8. The RFCs

- [RFC-COMMS-001 — The foundation](RFC-COMMS-001-FOUNDATION.md) — **closed**
- [RFC-COMMS-002 — Channels](RFC-COMMS-002-CHANNELS.md) — **closed**
- [RFC-COMMS-003 — Time](RFC-COMMS-003-TIME.md) — **closed** (delay, cancel, quiet hours, digest)
- [RFC-COMMS-004 — Control surface](RFC-COMMS-004-CONTROL-SURFACE.md) — **closed** (broadcast, inbox, preferences, unsubscribe, frequency cap)
- [RFC-COMMS-005 — Comms workflows](../2026-11-25/RFC-COMMS-005-WORKFLOWS.md) — **design, depends on the engine RFC**
- [RFC-WORKFLOW-001 — The execution model](../2026-11-25/RFC-WORKFLOW-001-EXECUTION-MODEL.md) — **proposed** (platform-level; affects commerce too)
- 006 — not written yet, on purpose: agent-authored comms should wait until 005 proves the operator surface.
