# The communication layer — what noti adds, what noname already has

**Date:** 2026-11-23 · **Question:** does integrating [`noti`](https://github.com/tomsebastiantom/noti) into noname make it a
system "where any communication" works — and how does that connect to json-render and the Kajabi-style mobile app?

---

## 1. What noti is (read from the repo, 2026-11-23)

A Go service — *"Unified Notification Service … multi-tenant notification delivery across various communication channels"*:
SMS (Twilio), email (SES), **push**, **voice calls**, per-tenant credential storage with Vault, SSE streaming, webhook
delivery with retries, a **cron scheduler**, per-user notification preferences, templates, a workflow engine, and
per-tenant databases. 78 commits, last commit June 2025.

That is a serious piece of work — and it is the *same shape* as what a platform needs.

## 2. What Knock sells, and why it matters

[Knock](https://knock.app/) is the commercial version of the same idea, now positioned as "agentic customer engagement":
workflows (trigger → delay → branch → channel), broadcasts to audiences, **in-app feed and in-app guides**, templates,
preferences, email/SMS/push/chat integrations, and an MCP server so agents can build flows from a prompt. Customers on
its site include **Vercel, Webflow, Medium, Clay, Gorgias, Discogs, Headway**
([comparison with Novu](https://knock.app/comparisons/novu)).

**Read it two ways.** The category is real and engineers pay for it — but the buyers are *product teams of SaaS
companies*, not creators or clubs. For us it is not a product to sell; it is part of the **operating layer** the verticals
inherit (see [MOAT-AND-EXECUTION](../2026-11-21/MOAT-AND-EXECUTION.md)). "Any communication" is a promise the platform
must be able to keep, not a line item.

## 3. What noname already has (verified in this repo, line by line)

The notification layer is **built and wired**, not missing. `packages/server/src/domains/notifications/`:

| Piece | Where | State |
|---|---|---|
| Email providers | `adapters/email/*` | **6 adapters** — Resend, Postmark, SendGrid, SES, Mailgun, Brevo — each with a delivery webhook |
| SMS | `adapters/sms/twilio*.ts` | Twilio adapter + webhook; queued through the outbound worker, which branches on `row.channel === "sms"` (`worker.ts:47`) |
| Delivery records | `comms_deliveries` (`schema.ts`) | per-message row with provider, status, attempts, idempotency key; retry endpoint `POST /deliveries/:id/retry` |
| Delivery events | `comms_delivery_events`, `delivery-events.ts` | provider webhooks → status timeline (delivered, bounced, opened…) |
| Per-user preferences | `notificationPreferences` table, `preferences.ts` | **channels: email / sms / in_app**; categories: transactional / operational / marketing; per-trigger overrides |
| **In-app inbox** | `comms_inbox_items`, `routes` | **exists**: `GET /inbox`, `POST /inbox/:itemId/read`, SSE `comms.inbox` event on insert |
| Orchestration | `service.ts → notify()` | one call fans out to email + sms + in_app according to preferences; emits `CommsEvents` |
| Templates | `email-template.ts` | content-type backed, **per-locale** resolution |
| Queue + worker | `queue.ts`, `worker.ts` | BullMQ `EMAIL_OUTBOUND` with 5 attempts + exponential backoff, traces per send |
| Event triggers | `transition-notify.ts` | state-machine transitions fire notifications declaratively |
| Compliance | `marketing-compliance.ts` | consent / unsubscribe handling for marketing category |
| Live updates | `stream-ticket.ts`, `routes/stream.ts` | SSE with tickets |

**So roughly 80–85% of noti's surface already exists** — including the two things I previously listed as gaps (in-app inbox
is built; SMS is queued and retried like email). It lives inside the platform's tenancy model (shared Postgres, `org_id`
scoping), queue, tracing and release story.

## 4. The real gaps — three, and only one of them is a channel

| Gap | Why it matters | Effort |
|---|---|---|
| **Push (APNs + FCM) + device-token registry** | the mobile app (path A) is useless without it; branded apps too. There is **no push adapter, no device-token table, no `push` preference key** | 1 week |
| **Digests and batching** | today one job per message; "one email per thread", weekly summaries and quiet hours need an aggregation step in the outbound worker | 3–5 days |
| **Broadcast fan-out to an audience** | Knock sells "broadcasts"; we have audiences but no "send to this audience on these channels" API | 3–5 days |
| *(later)* in-app banners/guides as json-render components | inbox items are messages; banners/guides are UI — the renderer makes them cheap | 1 week |
| *(optional)* voice calls | noti has it; almost no vertical needs it at launch | defer |


## 5. Verdict: absorb it, don't bolt it on

**Do not run noti as a second service.** It would mean a second Go service to operate, per-tenant databases that duplicate
the platform's tenancy (and contradict [D1](../2026-11-21/DECISIONS-AND-SCOPE.md)'s single-deployment model), a second
credential store next to Vault, and a second scheduler next to `domains/schedules`. For a 1–3 person team that is
operational weight with no customer-visible benefit.

**Instead, port the three missing capabilities into the existing notifications domain**, using noti as the reference for
the provider matrix and the preference model:

1. **Push**: `adapters/push/` with APNs + FCM, a `device_tokens` table keyed by `org_id` + user + platform, and a `push`
   key in `NotificationChannelPrefs`. The worker already branches on channel — add a third branch. This is the first
   thing the mobile app needs.
2. **Digests/batching**: a per-category, per-window aggregation step before enqueue (reusing `preferences` and
   `audiences`), so "3 unread orders" is one message instead of three.
3. **Broadcast fan-out**: `POST /notifications/broadcast { audienceKey, channels, template }` that resolves an audience
   through `domains/audiences` and enqueues per recipient — Knock's "broadcasts" without a new system.

**Then, later:** in-app banners/guides rendered with json-render (the inbox already stores the message; the renderer gives
you the card), and voice via Twilio if a vertical ever asks.

**Where noti's code is genuinely worth taking:** the provider interface shape, the retry/circuit-breaker semantics, the
preference matrix, and the voice-call adapter. Its multi-tenant-per-database architecture is the part *not* to copy.

## 6. Why this matters for the mobile app and the verticals

- **Mobile app (path A)**: push is the feature that makes an app worth installing. Device tokens + APNs/FCM is a one-week
  build and unblocks both the shared app and the branded-app add-on ([NEXT-LAYER](NEXT-LAYER.md)).
- **Verticals**: booking reminders, order confirmations, dues notices, creator broadcasts — every vertical needs
  "message the right person on the right channel at the right time". That is the operating-layer promise.
- **Knock's own positioning proves the demand**: Vercel, Webflow and Medium buy this rather than build it. We cannot buy
  it for our tenants — one platform, many tenants, one phone bill — so we build the thin version.

## 7. Two-week plan

| Week | Work |
|---|---|
| 1 | Push adapter (APNs + FCM) + `device_tokens` + `push` preference + worker branch; send a test push from a state-machine transition |
| 1 | Wire mobile app (path A) to register tokens and receive a push |
| 2 | Digest/batching step in the outbound worker (one "3 unread orders" email, not three) |
| 2 | Broadcast fan-out endpoint over `audiences`; one vertical uses it (e.g. "message all members with a past-due invoice") |

**Pass bar:** a customer gets a push, an in-app message and an email about the same order, can turn any of the three off
from one preference screen, and the operator can send one broadcast to a saved audience without a developer.

---

## Sources

- [noti repo](https://github.com/tomsebastiantom/noti) — README, read 2026-11-23 (Go, DDD, multi-tenant, SMS/email/push/
  voice, Vault, SSE, webhooks, cron, preferences, workflow engine).
- [Knock](https://knock.app/) — workflows, broadcasts, in-app guides, channels, MCP/CLI; customers Vercel, Webflow, Medium,
  Clay, Gorgias, Discogs, Headway; [Knock vs Novu](https://knock.app/comparisons/novu).
- Repo verification: `packages/server/src/domains/notifications/` file inventory (6 email adapters, Twilio SMS, preferences,
  delivery events, SSE, marketing compliance, transition notifications), 2026-11-23.
