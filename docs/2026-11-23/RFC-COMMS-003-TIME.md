# RFC — COMMS-003: time (delay, cancel, quiet hours)

**Status:** **Implemented — delay, cancel, quiet hours, digest**
**Date:** 2026-11-24
**Baseline:** `f933e76` (RFC-002 closed)
**Part of:** [RFC-COMMS-000](RFC-COMMS-000-PROGRAM.md)
**Depends on:** [RFC-COMMS-001](RFC-COMMS-001-FOUNDATION.md) (gate, lanes, contacts) · [RFC-COMMS-002](RFC-COMMS-002-CHANNELS.md) (channels)

---

## 1. The decision

A send may happen **later**, and "later" means a row, not a sleeping process.

```
notify({ trigger, userId, sendAt | delayMs, cancellationKey })
  → comms_scheduled(deliverAt, payload, cancellationKey)
  → `comms-scheduled-scan` (once a minute) replays notify() when due
  → processedAt marks it done
```

Three properties come from that shape and are the reason it is a table rather than a delayed
BullMQ job:

1. **Queryable.** "What is queued for this tenant?" is a `SELECT`, not an inspection of Redis.
2. **Cancellable.** A business key (`invoice:42:reminder`) cancels the row; a delayed job id cannot
   be found without remembering it.
3. **Survives a flush.** A Redis restart loses delayed jobs; it does not lose rows.

The cost: **one minute of granularity** and a scanner to operate. Both are acceptable for
reminders, which is the only thing this is for.

---

## 2. Scope

| In | Out (and where) |
|---|---|
| `comms_scheduled`, `scheduleSend`, `cancelScheduled` | digest/batching (003b — see §6) |
| `notify({ sendAt / delayMs / cancellationKey })` | per-recipient fatigue cap (003b with digest) |
| `comms-scheduled-scan` platform schedule (1 min) | timezone-aware *digest windows* (003b) |
| quiet hours per recipient timezone, transactional bypass | business-hours calendars, holidays |
| `GET /notifications/scheduled`, `POST /notifications/scheduled/:key/cancel` | a scheduling UI (004) |

---

## 3. Quiet hours

A 03:00 reminder is a reminder that gets reported as spam.

| Rule | Why |
|---|---|
| Non-transactional sends outside **08:00–20:00 local** are deferred to the next window | the recipient's morning, not ours |
| **Transactional mail ignores the window** | a receipt at midnight is expected; at 08:00 it is late |
| No timezone on the contact → send as requested | a guess is worse than the caller's intent |
| The window is configurable per call; the default is a constant | one place to change the policy |
| Deferral advances **hour by hour**, not by date arithmetic | stays correct across a DST transition; at most 23 comparisons |
| A window that can never match (start = end) → send as requested | never silently drop a message |

Deferral happens **at scheduling time**, not at send time: the row stores the final `deliverAt`, so
what the operator sees in `GET /scheduled` is what will happen.

---

## 4. The scanner

`comms-scheduled-scan` is a normal platform schedule — defined in code
(`domains/schedules/definitions.ts`), **dry-run by default** like every other schedule. Until an
operator enables it, scheduled sends queue and do not fire; that is the platform's rule that a new
schedule must not act merely by being deployed.

- Bounded: **50 rows per tick**, so a backlog drains across ticks instead of one long transaction.
- **At-least-once**: the row is marked processed *after* `notify()` succeeds. A crash in between
  re-sends rather than drops — the right direction for a reminder.
- Cancelled and processed rows are excluded by the query, not by deleting them, so the history of
  "was it queued and did it fire?" survives.

---

## 5. Acceptance

1. `notify({ delayMs: 3 days })` returns `scheduled: true`; the row appears in `GET /scheduled`.
2. Cancelling by key before the scan → the row is never processed; the cancel endpoint returns
   `cancelled: 1`, and `0` for an unknown key (normal, not an error).
3. A non-transactional send requested at 03:00 local is stored for 08:00 local.
4. A transactional send requested at 03:00 is stored for 03:00.
5. The scanner respects dry-run: enabled but dry → rows stay due and nothing sends.
6. Processing a due row calls `notify()` with the original payload and marks it processed; a second
   tick does not send it again.

---

## 6. Digest and batching (003b, implemented)

`notify({ digestKey, digestWindowMs })` appends a **row per event** instead of sending; a flush groups
the rows whose window has closed and sends **one** message per `(tenant, person, key)`.

The four questions this section used to leave open, now decided:

| Question | Decision |
|---|---|
| Which template? | The **first item's trigger** — a digest is "more of the same message", not a second template to maintain. A dedicated digest template is a later option, not a v1 need. |
| What does the template receive? | `count` and `itemsText` (newline-joined titles), plus the first item's variables. Strings only, so no template-language change. |
| Who owns the window? | The **caller** (`digestWindowMs`, default 15 min). The row's `dueAt` is set at insert, so changing the window later does not rewrite buffered items. |
| Transactional or marketing? | Whatever the trigger's template says. A digest of receipts is still transactional; a digest of mentions is operational. |

Shape:

```
comms_digest_buffer(org, user, digest_key, due_at, item jsonb, flushed_at)
notify({ digestKey, digestWindowMs })      → append row, return { buffered: true }
comms-digest-flush (once a minute, dry-run by default, 50 groups/tick)
  → group by (org, user, key) where flushed_at is null and due_at <= now
  → notify once with count + itemsText
  → mark the rows flushed        (at-least-once: a crash re-sends)
```

The group query is one SQL statement per tick, not one per person; a count in Redis would lose the
items on restart and could not answer "what is in this digest?".

**Still deferred:** a per-recipient frequency cap ("no more than 3 marketing messages a day"). It
belongs with digest because both answer "how often", but it needs a policy decision — cap per
category, per channel, or both — that should not be guessed here.

---

## 7. Risks

| Risk | Mitigation |
|---|---|
| Scanner stopped → reminders never fire | it is a platform schedule with run history and a dry-run flag; add an alert on "due rows older than 15 min" |
| Double send when a crash lands between notify and mark | at-least-once, and the payload carries the caller's `idempotencyKey`, so the delivery row dedupes |
| Quiet-hour deferral hides a "send now" expectation | transactional bypass; the API returns `deliverAt` |
| Timezone wrong on the contact | deferral uses the contact's zone; no zone means no deferral, never a guess |
| DST | hour-by-hour advance, tested across a winter/summer boundary |

---

## 8. Open questions

1. **Who sets the timezone?** Today it comes from the contact (written at creation, often null).
   Should the account page ask for it? (Recommendation: yes, in 004 with the preference centre.)
2. **Per-tenant window** — the org may want 07:00–21:00. (Recommendation: `tenant_settings.comms.window`
   in 004; the code already takes a window parameter.)
3. **Scan cadence** — one minute is 1,440 runs/day. Acceptable for a Postgres query on an indexed
   `deliver_at`; revisit if the schedule table grows past ~100k pending rows.
