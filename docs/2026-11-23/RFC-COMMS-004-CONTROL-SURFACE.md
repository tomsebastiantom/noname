# RFC — COMMS-004: the control surface (broadcast, inbox depth)

**Status:** **Implemented — broadcast, inbox depth and the preference centre**
**Date:** 2026-11-24
**Baseline:** `a486e35` (RFC-003 closed)
**Part of:** [RFC-COMMS-000](RFC-COMMS-000-PROGRAM.md)
**Depends on:** [RFC-COMMS-001](RFC-COMMS-001-FOUNDATION.md) (gate, contacts) · `domains/audiences` (definitions, membership)

---

## 1. The decision

The layer can already message one person well. This RFC adds the two things an operator does that a
developer never would: **"message everyone in this audience"** and **"what needs my attention?"**.

Both are compositions of what exists — a membership query and an inbox query — not new subsystems.

---

## 2. Scope

| In | Out (and where) |
|---|---|
| audience → recipients reverse index | scheduling a broadcast (003 exists; the endpoint takes no `sendAt` yet) |
| `POST /notifications/broadcast` | a broadcast composer UI (a json-render panel, later) |
| per-recipient idempotency + counts | per-recipient **frequency cap** (003b with digest) |
| `GET /inbox/unread-count`, `POST /inbox/read-all` | inbox tabs/archive (a UI concern) |
| — | preference centre + timezone capture (below) |

---

## 3. Broadcast

```
POST /notifications/broadcast { audienceKey, trigger, variables?, limit? }
  → listActiveMemberUserIds(orgId, audienceKey, now, limit)     // the reverse index
  → for each member: contact → notify({ userId, to, phone, idempotencyKey })
  → { broadcastId, recipients, sent, skipped, failed }
```

Design decisions, and why:

| Decision | Reason |
|---|---|
| **One `notify()` per member**, not a bulk insert | every recipient gets the same gate, preferences, suppression and quiet-hours treatment as a single send. A bulk path would be a second, weaker gate. |
| **Per-recipient idempotency** `broadcast:{id}:{userId}` | a retried request cannot double-send; the delivery row's unique `(org_id, idempotency_key)` enforces it. |
| **Counts, not rows, in the response** | 500 delivery rows are not an API response. The operator gets `sent/skipped/failed`; the detail is the delivery log, filterable by trigger. |
| **A member with no address is `skipped`**, not `failed` | "no email yet" is a data fact, not an error. |
| **A failure does not stop the loop** | one broken recipient must not abandon the other 499. |
| **`limit` defaults to 500, caps at 5,000** | a synchronous request must not fan out 50k sends; larger audiences belong to a queued broadcast (below). |

**Synchronous and bounded — with a queued path above the bound.** Up to **200 recipients** the request
loops in-process and answers with real counts. Above that it snapshots the member list into
`comms_broadcasts`, enqueues a job, and answers `{ status: "queued", broadcastId }`; `GET
/broadcasts/:id` reports progress.

The queued path is what makes tens of thousands possible without a request timeout:

| Decision | Reason |
|---|---|
| **Snapshot the recipients at creation** | a broadcast is a point-in-time action; growing the list mid-run would make the counts meaningless |
| **Cursor, not offsets** | resumable after a crash; the worker continues where it stopped |
| **Per-recipient idempotency** `broadcast:{id}:{user}` | re-processing the current batch after a crash cannot double-send |
| **Batches of 200, at most 100 batches per job** | one huge broadcast cannot monopolise a worker; it finishes across jobs |
| **Counts accumulate on the row** | `sent/skipped/failed` is the operator's answer; the delivery log is the detail |

The reverse index is `listActiveMemberUserIds(orgId, key, asOf, limit)`: active, not revoked, not
expired, de-duplicated. It is the audience side of the "segment once, use it for content, message and
measurement" argument.

---

## 4. Inbox depth

| Endpoint | Returns |
|---|---|
| `GET /inbox/unread-count` | `{ unread }` — one indexed count, for the bell badge |
| `POST /inbox/read-all` | `{ marked }` — the "archive everything" the inbox panel lacked |

Both are scoped to the signed-in user; neither can see another user's inbox.

---

## 5. Acceptance

1. Broadcast to a 2-person audience with known addresses → `sent: 2`, two jobs.
2. A member with no email or phone → `skipped: 1`, the rest still send.
3. Retrying the same broadcast request does not double-send (idempotency key per recipient).
4. Unread count reflects the inbox; `read-all` returns how many it marked and the count becomes 0.
5. A broadcast to an unknown audience key → `recipients: 0`, not an error.
6. Audiences not wired (a deployment without the domain) → `ServiceUnavailable`, not a silent zero.

---

## 6. Preference centre (implemented after all)

The account preferences page now writes the **timezone** quiet hours reads, and offers a **push**
switch beside email, SMS and in-app. `PUT /notifications/preferences` accepts an IANA zone (or null to
clear) and validates it against the runtime's own list, so the UI cannot offer a value the API
rejects; `GET` returns it with the rest of the preferences.

### 6.1 Unsubscribe (RFC 8058)

The previous implementation was **not compliant**, for every recipient, not only guests: the
`List-Unsubscribe` header pointed at the account page (login-walled), there was no endpoint that
accepted the `POST` that `List-Unsubscribe-Post: One-Click` promises, and the URL was shared across
recipients. Gmail/Yahoo bulk-sender rules (since February 2024) require a per-recipient URL that
unsubscribes on POST without login.

Now:

| Piece | Behaviour |
|---|---|
| Token | HMAC-SHA256 over `{org, contact, exp}`, one year, self-contained; the token **is** the recipient identity |
| `GET /api/notifications/unsubscribe/:token` | a small HTML page that **asks** with a POST form — a link-prefetching scanner must never unsubscribe someone |
| `POST /api/notifications/unsubscribe/:token` | performs the unsubscribe and returns a page; reached from Gmail's one-click with no session |
| What it writes | **marketing consent withdrawal** only, recorded in the ledger with source `email-unsubscribe` |
| What it does **not** write | a channel suppression — that means "never again, any purpose" and would stop receipts. "Stop all email" is a separate action |
| Headers | `List-Unsubscribe` + `List-Unsubscribe-Post` only when a per-recipient URL exists; without a contact we omit the one-click promise rather than break it |
| Edge | both methods added to `PUBLIC_ROUTES` — an email client never carries a session |

### 6.2 Guest timezone (captured, not asked)

A guest has no account to visit, so the zone is **detected** instead of requested:

| Source | Where | Notes |
|---|---|---|
| Cloudflare request metadata | edge sets `x-timezone` from `request.cf.timezone` | never copied from the client, same rule as `x-client-address`; a scheduling hint, not identity |
| The checkout page | `POST /api/notifications/contact/timezone` with the publishable key | body `{ email, timezone }`; no account, no session; the zone comes from `Intl.DateTimeFormat().resolvedOptions().timeZone` |

The endpoint validates the zone against the runtime's IANA list and the address before upserting a
contact with `source: "storefront"`. The **last write wins**: a person who moves is allowed to move.

Known limit, stated plainly: in the **Stripe Checkout** flow the browser leaves us before the email
exists, so the guest's checkout page must post the zone it can read. Server-rendered forms are the
other natural integration point. Until either calls the endpoint, a guest's quiet hours do not apply
and the caller should pass `sendAt` explicitly.

### 6.3 Frequency cap (per person, per day)

Admission control (RFC-001 §5.2) protects the **platform** from one busy tenant. This protects a
**person** from one busy tenant: no more than **3 marketing messages a day**, however many triggers
fire.

| Decision | Reason |
|---|---|
| Enforced in `notify()`, once per message, before channels fan out | a message using email + SMS + push must count **once**, not three times |
| Marketing only | a receipt is not marketing; capping it would be a bug, not a courtesy |
| Per `(org, contact, category, UTC day)` in Redis, 48h TTL | a key dated at UTC keeps counting across the day boundary without a cron |
| Default 3, `COMMS_MARKETING_DAILY_CAP` | a number, not a policy debate; per-tenant override is a settings change when someone asks |
| Observe mode records `would_skip` and sends | the same rollout rule as suppression and consent — `fatigued` was added to the override list |
| Fails open | a Redis outage must not silently stop marketing for everyone |
| A digest counts once | it is one message, which is the point of batching |

## 7. Deferred (with the trigger written down)

- **Broadcast in the UI** — a json-render panel over the endpoint and `GET /broadcasts/:id`.
- **"Stop all email"** — a deliberate suppression action, distinct from the one-click marketing
  opt-out above.
- **Checkout wiring for 6.2** — the endpoint exists; the native cart still has to call it.

---

## 8. Risks

| Risk | Mitigation |
|---|---|
| Slow request on a large audience | bounded `limit`, per-recipient isolation, and the queued-broadcast trigger written down |
| Partial failure looks like success | the response splits `sent/skipped/failed`; a non-zero `failed` is the signal |
| Retry storm doubles sends | idempotency per recipient; the delivery row is the arbiter |
| Audience index drift (membership changed mid-loop) | the member list is resolved once, at request time — a broadcast is a point-in-time action, and the counts say how many it saw |

---

## 9. Open questions

1. **Should a broadcast be blocked while a previous one to the same audience is running?** (Recommendation:
   no — the idempotency key makes a retry harmless, and an operator may legitimately send twice.)
2. **Where does `broadcastId` live?** Today only in the response and the idempotency key; grouping rows
   by it needs a column (or a prefix filter). (Recommendation: add the column when the UI needs it.)
3. **Should skipped-with-no-address members be reported per person?** (Recommendation: yes, in the
   People panel — "unreachable" is already visible there.)
