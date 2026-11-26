# RFC — The communication layer: what we have, what the field sells, what to build

**Status:** **Draft — three decisions requested** (D1 build-not-buy re-affirmed; D2 the 6–7 week absorption wave; D3 the non-goals)
**Date:** 2026-11-23
**Baseline:** `43d4a6e` — every "we have" claim below was read in source at this commit, not from earlier docs.
**Planning superseded by:** [RFC-COMMS-000 — the RFC series](RFC-COMMS-000-PROGRAM.md). This document is now the
**evidence base** (inventory, field comparison, gap table); its single-wave build plan (§6–§8) is split into seven
independently shippable RFCs, starting with [RFC-COMMS-001](RFC-COMMS-001-FOUNDATION.md).
**Supersedes:** nothing. It **extends** the 2026-08-04 decision in
[COMMUNICATIONS-PLATFORM-RFC](../2026-08-04/COMMUNICATIONS-PLATFORM-RFC.md) ("build communications 100% in noname; Novu,
Knock, noti are reference only") with the field evidence gathered on 2026-11-23, and corrects one claim in
[WORKFLOW-BUILDER](WORKFLOW-BUILDER.md) (§5.3).
**Related:** [COMMUNICATION-LAYER](COMMUNICATION-LAYER.md) · [WORKFLOW-BUILDER](WORKFLOW-BUILDER.md) ·
[RFC-AGENTIC-OPERATING-LAYER](RFC-AGENTIC-OPERATING-LAYER.md) ·
**the input half: [RFC-FORMS-LAYER](RFC-FORMS-LAYER.md)** ·
[AUDIT-PLATFORM-NOTIFICATIONS](../2026-09-14/AUDIT-PLATFORM-NOTIFICATIONS.md) ·
[WHAT-ARE-WE](WHAT-ARE-WE.md)

---

> **Positioning — read this before the matrix.** **We are not selling notification infrastructure.** Novu ($30),
> Knock ($250), Courier, SuprSend, MagicBell and OneSignal own that market, and [WHAT-ARE-WE](WHAT-ARE-WE.md) §2 lists
> "notification infrastructure" as one of the five things we are not. The comparison below exists for exactly one
> reason: **every vertical we ship inherits this layer**, so it has to be good enough that an operator never needs a
> vendor and a tenant never asks "can it text?". **Parity here is an internal quality bar, not a product line.** We need
> it in most places (§1.1), and we refuse it where matching would turn us into a vendor (§9).

---

## 1. The question, and the answer in one page

**Question.** Is the communication layer good enough to be the "messages" leg of the operating-layer promise — and if not,
what exactly do we build, in what order, and what do we refuse to build?

**Answer.** On **sending a message now**, we are at parity with the field, and ahead of most of it on two points that
matter: retries (Novu attempts a send once) and per-tenant credentials (five of the six share or ignore them). On the
three axes a customer actually experiences — **reach**, **time**, and **addressability** — we are behind every product in
this RFC. The gap is not "we lack notification infrastructure"; it is "we built a send-now pipeline and the field sells
*when*, *to whom*, and *on what device*".

| Axis | Where we are | What is missing | Scope |
|---|---|---|---|
| **Send now** (email, SMS, in-app) | **at parity** — 6 email providers, Twilio, inbox, preferences, retries, idempotency, delivery telemetry | per-channel content | small |
| **Reach** | email + SMS + in-app only | push (APNs/FCM), chat (Slack/Teams), web push | 1–2 weeks |
| **Time** | nothing | delay/wait, digest/batch, quiet hours, throttle | 2–3 weeks |
| **Addressability** | a `to` string per call | recipient/contact record, suppression list, device tokens | 1–2 weeks |
| **Control** | one recipient per `notify()` | broadcast to an audience, preference UI depth, inbox UX | 1–2 weeks |
| **Ops** | one queue, one provider per channel, no per-org limits | per-org rate limits, provider failover, body off Redis | 1–2 weeks |

**Three decisions are requested.**

- **D1 — Build, don't buy.** Re-affirm the 2026-08-04 decision. The field's own documentation now gives us the reasons
  (§4.4), and the structural blockers are decisive: no vendor supports per-tenant BYOK *and* tenant isolation *and*
  CMS-owned templates at once.
- **D2 — The absorption wave.** P0 recipient + suppression + test mode, P1 push, P2 broadcast, P3 time, P4 per-channel
  content (§8), ~6–7 weeks. This is the minimum that makes "message the right person on the right channel at the right
  time" true without turning us into a notification vendor.
- **D3 — The non-goals.** No public SDKs, no freeform canvas, no environments UI, no marketing-automation suite, no voice.
  Those are what make a notification *vendor*; they are not what makes a vertical *work* (§9).

**Honest label:** the send path is production-grade; the *orchestration* path is a v1. Calling this layer finished today
would be the same mistake as calling the CMS finished when it could only render one page type.

### 1.1 What "parity" means here — required vs refused

The matrix in §4 is a **capability checklist for our own platform**, not a roadmap to a competing product. The test for
which column something belongs in is one question: *would the operator need a developer to do this?*

| Side | Capability | Why it is on that side |
|---|---|---|
| **Required** — the promise breaks without it | recipient + suppression, push, delay, digest, quiet hours, broadcast, per-channel content, unread state, environment test mode | an operator cannot do these from the admin, and no vertical ships without them |
| **Refused** — it would make us a vendor | public SDKs, freeform canvas, environments UI, marketing journeys and A/B, voice, per-seat dashboards for product managers | only a developer or a marketing department asks for these; they are the vendor's product, not the operator's job |

**The rule in one line:** if an operator cannot do it without a developer, we build it; if only a developer would ask for
it, we link to Novu and move on. Everything in §5's gap table passes that test. Everything in §9 fails it.

---

## 2. Method and evidence

| Source | What was read |
|---|---|
| **This repo, `43d4a6e`** | `packages/server/src/domains/notifications/**` (every file), `domains/audiences/{service,membership,ports}.ts`, `domains/schedules/{service,definitions}.ts`, `bootstrap.ts` call sites, `domains/auth/service.ts`, client inbox components, `packages/client/src/auth/notification-settings.ts` |
| **Prior docs** | 2026-08-04 RFC + analytics + inbox SSE + templates; 2026-09-14 audit; 2026-11-23 communication-layer and workflow-builder notes |
| **Vendor pages, fetched 2026-11-23** | Novu (pricing, trigger/preferences/integrations/inbox/retries, `providers.ts`, MCP, licence), Knock (pricing, workflows, integrations, feeds, delay, batch, MCP, enterprise), Courier (pricing, inbox, preferences, tenants), SuprSend (pricing, inbox, preferences), MagicBell (pricing, inbox), OneSignal (pricing, journeys) |

Cells marked **UNVERIFIED** in §4 are features I could not confirm on a primary page; they are treated as unknown, not as
missing. Effort figures are one engineer working in this codebase, including tests.

---

## 3. What we already have

### 3.1 Inventory (code-verified)

| Piece | Where | State |
|---|---|---|
| Email providers | `notifications/adapters/email/` | **6** — Resend, Postmark, SendGrid, SES, Mailgun, Brevo; every one with a delivery webhook |
| SMS | `adapters/sms/twilio*.ts` | Twilio send + status callback, HMAC-verified |
| Delivery records | `comms_deliveries` (`schema.ts`) | per message: provider, status, attempts, trigger, template, idempotency key, stored body |
| Delivery events | `comms_delivery_events`, `delivery-events.ts` | **8 normalized types** — sent, delivered, opened, clicked, bounced, complained, delayed, failed — mapped from all 6 email providers + Twilio |
| Retry | `queue.ts`, `worker.ts`, `POST /deliveries/:id/retry` | **5 attempts, exponential from 5 s**; terminal `failed` with the error stored; manual retry only when failed |
| Idempotency | `comms_deliveries_org_idempotency_idx` | unique `(org_id, idempotency_key)`; SMS variants keyed `:sms` |
| Orchestration | `service.ts → notify()` | one call fans out to email + SMS + in-app by preference |
| Trigger routing | `outbound.ts → resolveTemplateId/resolveChannels` | `tenant_settings.integrations.comms.triggers`; **defaults to `["email"]`** |
| Templates | `email-template.ts` | CMS `notification_email` documents, json-render → React Email, **published + per-locale resolution** |
| Preferences | `notificationPreferences`, `preferences.ts` | channels `email/sms/in_app` × categories `marketing/operational` + per-trigger overrides |
| Marketing compliance | `marketing-compliance.ts` | footer + `List-Unsubscribe` + `List-Unsubscribe-Post` |
| In-app inbox | `comms_inbox_items`, `POST /inbox/:id/read`, SSE `comms.inbox` | stored per user, streamed on a **user-scoped** topic (ticket-auth) |
| Delivery admin | `integrations` admin UI | list, filter by status, retry |
| Callers | `bootstrap.ts` (machine transitions, agent task complete), `auth/service.ts` (invite) | three real call sites today |
| Credentials | `secrets.resolveCommsCredentials(orgId)` | **per-tenant BYOK in Vault**, platform fallback in dev |

### 3.2 Three structural facts that explain most of the gaps

These are not missing features; they are shape decisions that each missing feature collides with. They are cheap to
change now and expensive after a thousand tenants.

**(a) One template per trigger, authored as email, rendered to text for everything else.**
`notify()` loads a `notification_email` document once, renders it, then uses `rendered.text` as the **SMS body**
(`service.ts:191`) and as the **in-app body** (`service.ts:161`). So an SMS is an email with the HTML stripped, and an
inbox card is a paragraph. A 900-character email becomes a 9-segment SMS. This is the single biggest content gap and it
is invisible until someone reads the SMS.

**(b) `to` is a string; the domain has no recipient.**
`NotifyInput` requires `to: string` (`ports.ts:31`); the phone number comes from `input.phone ?? input.variables.phone`
(`service.ts:177`). There is **no contact/subscriber entity**, no verified email or phone, no locale or timezone per
person, and no table to join a `userId` to an address. Consequences: broadcast has nothing to iterate, digest has nothing
to group, push has no owner, and every caller must already know the address.

**(c) Preferences are channel-level, and transactional bypasses all of them.**
`shouldDeliverNotification` returns `true` unconditionally when `category === "transactional"`
(`preferences.ts:101–103`), *before* the channel checks. So a user cannot turn off transactional SMS, there is no
quiet-hours concept (a 03:00 reminder is sent at 03:00), no digest preference, and no per-category × per-channel matrix.

### 3.3 Where we are already ahead — say it plainly

| Dimension | Us | The field |
|---|---|---|
| **Retry semantics** | 5 attempts, exponential, terminal state with error | **Novu: one attempt.** Documented: `429`/`503` terminal, no failover between integrations, no DLQ, attempt count not configurable. Knock is the good one at 8 retries/30 min. |
| **Per-tenant BYOK** | every channel, per org, in Vault | **Courier: shared across tenants** (explicit in its tenant docs); MagicBell, OneSignal: none. Only SuprSend routes per tenant, as a paid add-on. |
| **Tenant isolation** | `org_id` + Keto + Vault in one DB | Courier nests tenants 4 levels; MagicBell "projects" are environments, not tenants; OneSignal has no tenant model. |
| **Templates** | CMS-owned, versioned, localized, permissioned, previewable | vendor design studio (Knock: Liquid+MJML, no React Email; i18n Enterprise-only). Copy lives in a second system → drift. |
| **Flow ownership** | `machines` + `audiences` + `eventBus` in the same process | a workflow engine you cannot query from your own code |

That table is why D1 is not close. The rest of this RFC is about the four rows we lose.

---

## 4. What the field actually sells

### 4.1 Six products, one line each

| Product | What it is | Entry price (2026-11-23) | Self-host |
|---|---|---|---|
| **Novu** | open-source notification infra + two-way agent comms ("Notify" + "Connect") | Free 10k runs; **Pro $30/mo** (30k runs, $1.20/1k) | ✅ MIT core |
| **Knock** | "agentic customer engagement": workflows, broadcasts, in-app feeds and guides | Free 10k msgs; **Starter $250/mo** (50k, $0.005/msg) | ❌ |
| **Courier** | one API for templates, routing, preferences, journeys, inbox | Free 10k sends; **$0.005/send** (50k ≈ $250) | ❌ |
| **SuprSend** | API-first workflow + inbox + preference engine, deepest multi-tenancy | Free 10k; **Essentials $100/mo**, Business $250 | ✅ Enterprise |
| **MagicBell** | drop-in real-time notification inbox + push router | Free 1k deliveries; **Startup $249/mo** (50k) | ❌ |
| **OneSignal** | push-first omnichannel campaigns: journeys, segments, A/B | Free 1k MAU push; **Growth from $19/mo** | ❌ |

### 4.2 Capability matrix

Legend: ✅ shipped · ⚠️ partial/gated · ❌ absent · **U** unverified.

| Capability | Us | Novu | Knock | Courier | SuprSend | MagicBell | OneSignal |
|---|---|---|---|---|---|---|---|
| Email | ✅ 6 | ✅ ~24 | ✅ 13 | ✅ | ✅ | ✅ | ✅ |
| SMS | ✅ Twilio | ✅ ~35 | ✅ 11 | ✅ | ✅ | ✅ | ✅ (sales) |
| Push (APNs/FCM) | ❌ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Web push | ❌ | ⚠️ via FCM | ⚠️ via FCM | ✅ | ✅ | ✅ | ✅ |
| Chat (Slack/Teams) | ❌ | ✅ 10+ | ✅ 4 | ✅ | ✅ | ✅ | ❌ |
| WhatsApp | ❌ | ✅ | ✅ | ❌ | ✅ | ❌ | ❌ |
| Voice | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| In-app inbox | ✅ | ✅ | ✅ feeds | ✅ | ✅ | ✅ | ❌ |
| Inbox SDKs (web+mobile) | ⚠️ our own UI | ✅ React/RN | ✅ React/RN/iOS | ✅ JS/RN/iOS/Flutter | ✅ React/RN/Flutter | ⚠️ web | ❌ |
| Unread counts / mark-all | ❌ | ✅ | ✅ | ✅ | ✅ | ✅ | n/a |
| Banners / guides | ❌ | ❌ | ✅ | ⚠️ toasts | ⚠️ | ⚠️ | ✅ in-app msgs |
| Templates | ✅ CMS | ✅ | ✅ | ✅ | ✅ | ⚠️ | ✅ |
| Per-channel templates | ❌ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Delay / wait | ❌ | ✅ | ✅ ≤365 d | ✅ | ✅ | ⚠️ | ✅ |
| Digest / batch | ❌ | ✅ | ✅ ≤90 d windows | ✅ | ✅ (Business) | **U** | **U** |
| Conditions / branching | ⚠️ via machines | ⚠️ skip conditions | ✅ branch+experiment | ✅ | ✅ | ❌ | ✅ |
| Throttle / rate limit | ❌ | ✅ | ✅ | ✅ | ✅ | ⚠️ | ✅ |
| Quiet hours / send windows | ❌ | ✅ | ✅ | **U** | ⚠️ work-hours | **U** | ❌ |
| Per-user preferences | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ⚠️ tags |
| Hosted preference UI | ⚠️ account page | ✅ `<Preferences/>` | ✅ + headless | ✅ | ✅ embeddable | **U** | ❌ |
| Broadcasts + audiences | ❌ | ⚠️ topics | ✅ | ✅ | ✅ lists | ⚠️ | ✅ |
| Recency/segment rules | ✅ audiences | ⚠️ contexts | ✅ dynamic | ⚠️ | ✅ | ❌ | ✅ |
| Delivery log | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Open/click analytics | ⚠️ events only | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Retries | ✅ 5 | ❌ 1 | ✅ 8/30 min | ✅ | ✅ | ✅ | **U** |
| Idempotency keys | ✅ | ✅ | ✅ trigger only | **U** | **U** | **U** | **U** |
| Tenant isolation | ✅ | ✅ | ✅ | ⚠️ shared providers | ✅ | ❌ | ❌ |
| **Per-tenant BYOK** | ✅ | ⚠️ per-env | ⚠️ per-env | ❌ | ✅ paid | ❌ | ❌ |
| Environments | ⚠️ platform-level | ✅ | ✅ branches | ✅ | ✅ | ⚠️ projects | ⚠️ |
| Self-host | ✅ is the product | ✅ | ❌ | ❌ | ✅ Ent | ❌ | ❌ |
| MCP / agent surface | ⚠️ agent can `notify()` | ✅ MCP + ACI | ✅ MCP + agent step | ⚠️ | ⚠️ | ❌ | ⚠️ |

**Read the matrix for what we do not have, not for what they do.** Twelve rows are ✅ for us, six partial, thirteen
absent — and **twelve of the thirteen absent are the same three ideas**: *time* (delay, digest, throttle, quiet hours),
*reach* (push, web push, chat, WhatsApp), and the *control surface* that depends on them (unread state, banners,
per-channel templates, broadcasts). The thirteenth is voice, which none of the six ships either. That is the whole RFC
in one sentence: we are not missing a product category, we are missing three primitives.

### 4.3 Pricing reality — why "just buy it" is not the answer for our buyer

The field prices per **run** (Novu), per **message per channel** (Knock), per **send** (Courier), per **delivery**
(MagicBell), or per **MAU** (OneSignal). For a vertical with 2,000 members, one order confirmation that fans out to
email + SMS + in-app costs 1 run on Novu, 3 messages on Knock, and 3 sends on Courier.

- The **cheap** anchor is Novu at **$30/mo**; the **real** anchor for a team is **$250/mo** (Knock Starter, SuprSend
  Business, Courier at 50k sends, MagicBell Startup).
- Every one of those fees lands on the operator as a **fixed cost per tenant**, on top of our subscription — and none of
  them includes the per-tenant provider credentials our model depends on.
- Our buyer's comparison is **Klaviyo at $20–25** or **nothing at all**, not Knock at $250
  ([WHAT-ARE-WE](WHAT-ARE-WE.md) §2). We cannot resell a $250 tool inside a $99–399 plan.

So the honest framing is the one already in [WORKFLOW-BUILDER](WORKFLOW-BUILDER.md): the field is a **spec sheet**, not a
competitor and not a supplier.

### 4.4 Where each is genuinely weak (and what that teaches)

- **Novu** — self-hosting is real but rough (open 2026 issues: 3.x images lagging a Node security release, HTTP-step
  responses empty in 3.19.0, OTel breaking body-parsed routes, WS gateway crashes); a send is **attempted once** with no
  failover and no DLQ. Lesson: *our worker is the more reliable half.*
- **Knock** — no self-hosting at all; templates cannot be shared across workflows *or channel steps* (duplication is
  structural); delay >365 days halts a run; batch windows >90 days error; i18n, audit logs, per-tenant branding are
  **Enterprise-only**. Lesson: *the features we would want most are the ones gated at the top.*
- **Courier** — per-tenant tenants exist, but **channels, providers and API keys are shared across them**. Lesson: *the
  multi-tenant model is spreadsheet-deep.*
- **SuprSend** — the good half (digest/batching, preferences) is **Business-only**; $0 → $3,000/yr cliff. Lesson: *depth
  is real and metered.*
- **MagicBell** — inbox + router, **no journeys**; $0 → $249 jump; no tenant isolation. Lesson: *an inbox is a component,
  not a platform.*
- **OneSignal** — push reach at $19, but **no inbox, no preference center, no tenant model**, SMS opaque. Lesson: *reach
  without records is a megaphone.*

### 4.5 What this section means

1. **Parity is not the goal.** Matching the matrix would take a year and produce a product we decided not to sell.
2. **The three ideas are separable.** Time, addressability and reach are independent workstreams with small surface each.
3. **The gap is not "infrastructure".** It is the four sentences our operator will say: *"message all members"*,
   *"remind them three days before"*, *"send it to their phone"*, *"stop emailing the address that bounced"*.

---

## 5. Gap analysis

### 5.1 The gap table

Classes: **A** addressability · **T** time · **R** reach · **C** content · **N** control · **O** ops.
Impact is against a promise we already sell, not against the matrix.

| # | Gap | Class | What it breaks today | Evidence | Effort |
|---|---|---|---|---|---|
| 1 | No recipient/contact record (email, phone, locale, timezone, verified) | A | every caller passes `to`; broadcast and digest have nothing to iterate | `ports.ts:31`, `service.ts:177` | 3–4 d |
| 2 | No suppression list (hard bounce, complaint, unsubscribe per channel) | A | we record a bounce, then keep sending to the same address | `delivery-events.ts` records; no check anywhere | 1–2 d |
| 3 | No device tokens | A | push has no destination | grep: zero hits for APNs/FCM/device token | (in P1) |
| 4 | No push adapter / `push` preference | R | mobile app (path A) is unusable; no lock-screen message | 3 channels only (`outbound.ts:12`) | 4–5 d |
| 5 | No chat channel (Slack/Teams) | R | "notify the board channel" is a manual step | — | 5–7 d |
| 6 | No delay / wait step | T | "remind 3 days before" needs an external cron | no delayed job path | 3–4 d |
| 7 | No digest / batch | T | "3 unread orders" is 3 emails | one job per message (`queue.ts`) | 3–5 d |
| 8 | No quiet hours / send windows | T | 03:00 reminder is sent at 03:00 | `preferences.ts` has no time concept | 1–2 d |
| 9 | No throttle / per-org rate limit | T/O | one noisy tenant delays the shared queue | single `EMAIL_OUTBOUND` queue | 2–3 d |
| 10 | One template per trigger; SMS/in-app reuse email text | C | 9-segment SMS; inbox cards are paragraphs | `service.ts:161,191` | 3–5 d |
| 11 | No conditions/branching inside comms | C | "if not opened, SMS" is not expressible | machines can, comms cannot | (with #6) |
| 12 | No broadcast endpoint | N | "message all members" is a developer task | `notify()` is one recipient | 3–5 d |
| 13 | Audiences cannot be listed | N | broadcast has no reverse index (membership is per-user lookup only) | `membership.ts:26–37` | 1–2 d |
| 14 | Preferences are channel-level; transactional bypasses everything | N | cannot turn off transactional SMS; no per-category × channel | `preferences.ts:101–121` | 2–3 d |
| 15 | Inbox has no unread count, tabs, mark-all-read, banners | N | the bell cannot show a badge; no "archive all" | `api.ts:98–133` | 2–3 d |
| 16 | No analytics rollups (sent/delivered/opened by trigger) | O | "did it go?" is answered by reading rows | events stored, never aggregated | 3–5 d |
| 17 | Provider failover: one provider per channel, no fallback | O | provider outage = outage | `getEmailSender(credentials.provider)` | 3–5 d |
| 18 | Rendered HTML lives in the Redis job | O | fine now; at volume it is a queue-size tax | `queue.ts` job payload | 2–3 d |
| 19 | **No environment / test mode** — staging resolves the same Vault credentials as production | O | a staging smoke test **emails real customers**; a promoted tenant sends for real before anyone intended it | `resolveCommsCredentials(orgId)` has no environment dimension; nothing greps for a sandbox flag | 2–3 d |

### 5.2 The three that actually block product promises

Ranked by *does the absence stop a vertical from shipping*, not by effort:

1. **Addressability (1, 2, 3).** Without a recipient record nothing else composes: broadcast cannot resolve, digest
   cannot group, push cannot deliver, and suppression cannot protect deliverability. This is the foundation, and it is
   one of the cheapest items in the table. **Do it first, even though nobody asks for it.**
2. **Push (4).** The mobile app is the one thing on the roadmap that is *useless* without this
   ([NEXT-LAYER](NEXT-LAYER.md) §6). One week, and it is also the retention feature verticals ask for.
3. **Time (6, 7, 8).** One of the four operator sentences in §4.5 is purely about *when* ("remind them three days
   before") and another needs suppression to be trustworthy ("stop emailing the address that bounced"). A send-now tool
   expresses neither without a human or an external cron.

Broadcast (12, 13) is fourth: it is the most *requested* feature and the least *structural* — three to five days once the
recipient record exists.

### 5.3 A correction to our own note

[WORKFLOW-BUILDER](WORKFLOW-BUILDER.md) §3–4 lists `schedules` as the delay mechanism. **That is not what `schedules` is.**
It is a registry of **cron-based platform jobs**, defined in code (`SCHEDULE_DEFINITIONS` — today exactly one:
`tenant-retention-purge`), executed by a handler with `{ dryRun }`, with pause/override/dry-run as operator knobs
(`schedules/definitions.ts:23–31`, `schedules/service.ts:34–45`). It has **no per-entity "run this in 3 days" primitive**
and intentionally so ("a schedule is behaviour, and behaviour belongs in review").

A delay step needs one of two things we do not have: **BullMQ delayed jobs** (cheap, but a job per scheduled message and
cancellation is a job-removal dance) or a **`comms_scheduled` table** scanned by a worker (queryable, cancellable,
auditable — the better fit for this platform, and it reuses the delivery record we already trust). Budget the delay work
as *new*, not as "wire up schedules".

---

## 6. What we can build

> **Superseded for planning (2026-11-23).** The single six-week wave below was too big for one reviewable RFC. It is now
> split into seven RFCs — contact → delivery → channels → time → control → automations → agent comms — starting with
> [RFC-COMMS-001](RFC-COMMS-001-FOUNDATION.md). Keep this section as the **origin of the split** and the source of the
> effort estimates; do not plan from it.

Five workstreams, each independently shippable, in dependency order. Each entry is the contract, not the diff.

### 6.1 P0 — Recipient and suppression (3–5 days)

The missing noun. Add `comms_contacts` (org-scoped, keyed by `userId` or address, with `email`, `phone`, `locale`, `timezone`,
`source`, `deleted_at`) — the final shape, including the consent ledger and the gate, is [RFC-COMMS-001](RFC-COMMS-001-FOUNDATION.md).

- `notify()` resolves `to` when it is omitted: `userId → recipient → channel address`. Existing callers that pass `to`
  keep working — the string becomes an override, not the contract.
- Every enqueue checks suppression first and returns `{ skipped: true, reason: "suppressed" }` — the shape already
  exists for preference skips (`service.ts:68`), so callers need no new branch.
- A provider `bounced`/`complained` event writes a suppression row in the same handler
  (`adapters/webhooks/apply-event.ts`), right where `bounced`/`failed` already flips the delivery to `failed` — one more
  write, no new plumbing.
- Backfill: recipients are created lazily on first send from the address the caller passed; no migration of existing
  users required to ship.
- **Test mode rides along (2–3 extra days).** A `comms_test_mode` flag (env var + per-org override) that rewrites the
  recipient to an allowlist address and marks the delivery row `sandbox` — so staging, demos and the E2E suite can prove
  the path without touching a real inbox. This is the cheapest insurance in the RFC: today a staging run has production
  credentials.

**Acceptance:** send to a user id with no `to`; a hard-bounce webhook causes the next send to that address to skip and say
why; `notify()` with an explicit `to` still sends.

### 6.2 P1 — Push (5–7 days)

- `comms_device_tokens` (`orgId`, `userId`, `platform` `ios|android|web`, `token`, `lastSeenAt`, unique on token).
- `adapters/push/apns.ts` and `adapters/push/fcm.ts` behind a `PushSenderPort` that mirrors `EmailSenderPort`.
- Worker: a third branch next to `row.channel === "sms"` (`worker.ts:47`). The queue and retry policy are already right.
- `push` threaded through the preference model — a type, a default, a normalizer, a delivery check and a zod field in
  `preferences.ts` (six small edits, no design work).
- Token registration endpoints: `POST /notifications/devices`, `DELETE /notifications/devices/:id`.

**Acceptance:** a state-machine transition sends a push to a registered device; a user who turned `push` off gets
nothing; a dead token is pruned on provider `410`.

### 6.3 P2 — Broadcast (3–5 days, after P0)

- `AudienceStorage.listMemberUserIds(orgId, audienceKey, asOf)` — the reverse index that does not exist today
  (`membership.ts` only answers "is this user in it").
- `POST /notifications/broadcast { audienceKey, templateId, channels, variables?, idempotencyKey? }` → resolve members →
  enqueue one delivery per recipient per channel with `broadcastId` on the row → return a job id, not a fan-out result.
- A `broadcastId` column makes the admin list "one broadcast, 412 recipients, 3 failed" instead of 412 rows.
- Idempotency key per recipient: `broadcast:{broadcastId}:{userId}:{channel}`, so a retried request cannot double-send.

**Acceptance:** broadcast to a 400-member audience; per-channel toggles respected; one retry of the same request does not
send twice; the admin screen shows one broadcast with counts.

### 6.4 P3 — Time (2–3 weeks total)

| Piece | Contract | Days |
|---|---|---|
| Delay / wait | `comms_scheduled` (`deliverAt`, `cancelledAt`, payload) + worker scan (60 s) + `cancel` by `cancellationKey`; `notify({ delayMs })` | 4 |
| Digest / batch | `comms_digest_buffer` (`orgId`,`userId`,`category`,`windowStart`) + flush job per window; template receives `items[]`; `notify({ digestKey, window })` appends instead of sending | 4 |
| Quiet hours | per-recipient `timezone` + org `sendWindow`; non-transactional messages **defer** to the window instead of dropping | 2 |
| Throttle | per-org token bucket in Redis at enqueue (`shared/redis` already exists) | 2 |

**Acceptance:** "remind 3 days before due date" fires once, at the right local hour, and cancels if the invoice is paid;
three unread order events produce one digest with three items; a 03:00 marketing send lands at 08:00.

### 6.5 P4 — Per-channel content (3–5 days)

Replace "render the email, reuse its text" with a **channel render map**: the template document may declare
`channels: { email: specId, sms: { body }, in_app: { title, body, deepLink }, push: { title, body } }`; when it does not,
the fallback is the current behaviour (so nothing breaks). This is also where the `deepLink` that push and inbox need
comes from, and where the 900-character SMS stops existing.

**Acceptance:** one trigger produces an email, a 160-character SMS, a two-line inbox card with a link, and a push with a
title — from one published document.

### 6.6 P5 — Deferred, but designed for now

| Item | Why deferred | Trigger to build |
|---|---|---|
| Chat (Slack/Teams) | no vertical has asked; 5–7 days | an association wants board-channel alerts |
| In-app banners/guides (json-render) | inbox stores the message; the renderer makes the card cheap (~1 week) | first onboarding-checklist ask |
| Analytics rollups | events are stored; a rollup is a query job | first "did my broadcast work?" support ticket |
| Agent comms (MCP, two-way) | [RFC-AGENTIC](RFC-AGENTIC-OPERATING-LAYER.md) owns it | after the agent budget/capability work |
| Provider failover | single-provider outages are rare at our volume | first outage that costs a customer a send |

### 6.7 The part only we can build

Absorbing the field's primitives makes us *equal*. Three joins make us *different*, and none of the six products can
copy them because none of them has an audience that also controls what a visitor sees
([WORKFLOW-BUILDER](WORKFLOW-BUILDER.md) §6):

1. **Audience → recipients** (P2) — the same segment that personalises a page receives the message.
2. **Audience → workflow branch** — a `machines` guard that asks the audience service, so "if in `repeat-buyers` then …"
   uses one definition, not a copy.
3. **Audience → message variant** — the notification picks its variant from the same `resolveExperience` decision the
   page used, so the email and the landing page agree.

Budget: ~1–2 weeks on top of P2/P3, and it is the difference between a $29 notification tool and a $99–299 vertical.

---

## 7. Options

| Option | What it is | Cost | Verdict |
|---|---|---|---|
| **A. Ship nothing** | keep send-now; sell "we send email" | 0 | Every vertical hits the same wall; broadcast becomes a developer task per customer. **Rejected.** |
| **B. Absorption wave** | P0→P4 over ~6–7 weeks | 1 engineer, 6–7 weeks | **Recommended.** Removes the four sentences in §4.5 and leaves the differentiators intact. |
| **C. Adopt Novu (self-host) or Knock** | run a vendor next to us | 4–6 weeks integration + ops, then $0–250/mo per tenant | **Rejected.** See below. |
| **D. Build the operator builder first** | jump to the step-list builder | 2–3 weeks | **Rejected as a first step.** Its steps are delay + broadcast + per-channel content — it would ship a UI over gaps. Build it *after* B. |

**Why C is rejected, concretely.**

- **No vendor supports the three things at once**: per-tenant BYOK (Courier: shared; MagicBell/OneSignal: none; Novu/Knock:
  per-environment, not per-tenant), tenant isolation aligned to our `org_id` + Keto model, and CMS-owned templates.
  Choosing a vendor means giving up at least one, and templates are the one with customer-visible drift.
- **Two schedulers, two credential stores, two delivery logs.** The same argument that rejected running `noti` as a second
  service ([COMMUNICATION-LAYER](COMMUNICATION-LAYER.md) §5) applies with more force to a vendor with its own workflow
  state.
- **We would still write the audience joins.** The differentiator is not in their product, so the integration does not
  remove the interesting work — it adds a translation layer in front of it.
- **Cost lands on the operator**: $250/mo at 50k messages, and any per-tenant isolation we insist on multiplies that by the
  number of tenants.

**What would change the answer (falsifiers, so this can be argued with):**

1. A paying customer contractually requires a **visual canvas, Slack + push + digest, and SOC 2 evidence** inside 30 days.
   Then embed **Novu self-hosted for that deployment only**, keep templates as source of truth, and keep our delivery
   record as the audit log.
2. Per-tenant BYOK stops mattering (all tenants move onto our provider accounts) **and** volume stays under ~50k
   messages/month — then managed pricing is defensible and the build is opportunity cost.
3. P0–P4 take **more than 10 weeks** with one engineer — that means the estimate is wrong, not that the plan is, so
   re-cut the scope (drop digest, keep delay) before considering a vendor.

---

## 8. Sequence, effort, and the pass bar

| # | Workstream | Days | Depends on | Ships |
|---|---|---|---|---|
| P0 | Recipient + suppression + test mode | 5–7 | — | `comms_contacts`, `comms_suppressions`, `notify()` resolution, bounce→suppress, sandbox allowlist → superseded by [RFC-COMMS-001](RFC-COMMS-001-FOUNDATION.md), which merges this with the pipe (~34 days) |
| P1 | Push (APNs + FCM) + device tokens | 5–7 | P0 | push channel, `push` preference, device endpoints |
| P2 | Broadcast + audience reverse index | 3–5 | P0 | `POST /notifications/broadcast`, `broadcastId`, admin counts |
| P3a | Delay / wait + cancel | 4 | P0 | `comms_scheduled` + worker + `delayMs`/`cancellationKey` |
| P3b | Digest / batch | 4 | P3a | digest buffer + window flush + `items[]` templates |
| P3c | Quiet hours + throttle | 4 | P0 | per-recipient timezone window, per-org token bucket |
| P4 | Per-channel content | 3–5 | P2 | channel render map, `deepLink`, real SMS copy |
| **Total** | | **≈ 6–7 weeks** | | |

**Pass bar** — all five, on one tenant, without a developer:

1. The operator broadcasts to a saved audience and sees **one broadcast with per-channel counts**, not 400 rows.
2. A reminder scheduled for "3 days before due date" fires once at the member's local morning, and **cancels** when the
   invoice is paid.
3. The same event reaches a member as **push + email + in-app**, and **one switch per channel** turns each off (except
   transactional email, which stays on and says so).
4. A hard-bounced address is **suppressed automatically** and the next send reports why it skipped.
5. Every message is traceable: trigger → template → channel → provider → delivered/opened.

If (1)–(5) hold, "the messages" leg of the operating layer is true. If only (1) and (5) hold, we have a better v1 and
should say so.

---

## 9. Non-goals (D3)

| Not building | Why | What we do instead |
|---|---|---|
| **Selling this layer as a product** | it is the operating layer every vertical inherits, not a SKU; the market is Novu's $30 and Knock's $250, and [WHAT-ARE-WE](WHAT-ARE-WE.md) §2 already says we are not that | it ships inside every vertical, and the price is the vertical's price |
| Public SDKs (React, RN, iOS…) | our clients are our own renderer; an SDK is a distribution business | our components, shipped in the bundle |
| Freeform workflow canvas | 4–6 weeks, serves SaaS engineers, priced against $30 | step-list builder over `machines` ([WORKFLOW-BUILDER](WORKFLOW-BUILDER.md)) |
| Environments UI per workflow | platform already promotes environments; a second axis confuses operators | platform-level environments |
| Marketing-automation suite (journeys, A/B, RFM) | Klaviyo's game at $20/mo | audiences + machines + the builder |
| Voice | no vertical needs it at launch; noti's voice adapter stays reference | defer indefinitely |
| Per-tenant branding of the inbox | not a differentiator — the inbox already renders inside the tenant's layout | styling stays a layout concern |

---

## 10. Risks

| Risk | Likelihood | Mitigation |
|---|---|---|
| **Recipient backfill is messier than expected** (two addresses per user, ZITADEL as the source) | medium | lazy creation on first send; ZITADEL stays the identity source, our table is a delivery projection |
| **Push credentials per tenant** (an APNs key per branded app) | high for path B | path A ships with **our** single APNs/FCM key; per-brand keys become part of the branded-app service ([NEXT-LAYER](NEXT-LAYER.md) §6) |
| **Digest windows interact badly with quiet hours** (both defer) | medium | one resolver decides `sendAt` in one place; digest flush respects the same window |
| **Broadcast to 50k recipients floods the single queue** | medium | chunked enqueue (500/batch) + per-org throttle (P3c) before the first big broadcast |
| **Per-tenant BYOK cost of APNs/FCM** (Apple/Google accounts) | low | path A uses platform keys; BYOK is a branded-app feature, not a notification feature |
| **Scope creep into a vendor product** | high | D3 is written down here; the matrix is not the roadmap |

---

## 11. Open questions

1. **Suppression scope** — per org or per address globally? (Recommendation: per org, because tenants share no senders,
   but a platform-level complaint list may be legally required later.)
2. **Digest default** — opt-in per trigger, or opt-in per category? (Recommendation: per category, default off.)
3. **Transactional opt-out** — can a user disable transactional SMS? (Recommendation: yes for SMS/push, never for email,
   and the UI must say which is which.)
4. **Broadcast approval** — does a broadcast need a second pair of eyes (an approval step) before fan-out? The
   `machines`/review pattern exists; cost is ~1 day.
5. **Push payload storage** — do we keep the rendered push body for audit like email? (Recommendation: yes, it is a
   column and it answers "what did we send?".)

---

## 12. Sources

**Repo (read at `43d4a6e`, 2026-11-23):** `packages/server/src/domains/notifications/**`,
`domains/audiences/{service,membership,ports}.ts`, `domains/schedules/{service,definitions}.ts`,
`packages/server/src/bootstrap.ts`, `packages/client/src/core/components/{CommsInboxPanel,AccountNotificationsInbox}.tsx`.

**Vendor pages, fetched 2026-11-23:**

- Novu — [pricing](https://www.novu.co/pricing) · [trigger](https://docs.novu.co/platform/concepts/trigger) ·
  [preferences](https://docs.novu.co/platform/concepts/preferences) ·
  [delivery retries](https://docs.novu.co/platform/developer/delivery-retries) ·
  [inbox](https://docs.novu.co/platform/inbox) · [MCP](https://docs.novu.co/platform/build-with-ai/mcp) ·
  [providers](https://github.com/novuhq/novu/blob/next/packages/shared/src/types/providers.ts)
- Knock — [pricing](https://knock.app/pricing) · [workflows](https://docs.knock.app/concepts/workflows) ·
  [feeds](https://docs.knock.app/integrations/in-app/feeds) · [delay](https://docs.knock.app/designing-workflows/delay-function) ·
  [batch](https://docs.knock.app/designing-workflows/batch-function) · [MCP](https://docs.knock.app/ai/mcp-server) ·
  [enterprise](https://knock.app/enterprise)
- Courier — [pricing](https://www.courier.com/pricing/) · [inbox](https://www.courier.com/platform/inbox) ·
  [preferences](https://www.courier.com/platform/preferences-management) · [tenants](https://www.courier.com/docs/tenants/overview)
- SuprSend — [pricing](https://www.suprsend.com/pricing) · [inbox](https://www.suprsend.com/products/app-inbox) ·
  [preferences](https://www.suprsend.com/products/preferences) · [inbox docs](https://docs.suprsend.com/docs/inbox-overview)
- MagicBell — [pricing](https://www.magicbell.com/pricing) · [inbox](https://www.magicbell.com/inbox)
- OneSignal — [pricing](https://onesignal.com/pricing) · [journeys](https://onesignal.com/journeys)

**Internal:** [COMMUNICATION-LAYER](COMMUNICATION-LAYER.md) · [WORKFLOW-BUILDER](WORKFLOW-BUILDER.md) ·
[NEXT-LAYER](NEXT-LAYER.md) · [WHAT-ARE-WE](WHAT-ARE-WE.md) ·
[COMMUNICATIONS-PLATFORM-RFC](../2026-08-04/COMMUNICATIONS-PLATFORM-RFC.md) ·
[AUDIT-PLATFORM-NOTIFICATIONS](../2026-09-14/AUDIT-PLATFORM-NOTIFICATIONS.md)
