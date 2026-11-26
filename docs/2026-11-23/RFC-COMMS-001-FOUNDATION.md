# RFC — COMMS-001: the foundation (the record and the pipe)

**Status:** **Implemented** — the decisions below were approved and shipped with 002–004. Corrected 2026-11-26
against [`BUILD-STATUS`](../2026-11-26/BUILD-STATUS.md); the only open item is the operator-level pass bar.
**Date:** 2026-11-23
**Baseline:** `43d4a6e` — code claims below were read in source at this commit.
**Part of:** [RFC-COMMS-000 — the program](RFC-COMMS-000-PROGRAM.md)
**Blocks:** 002 channels, 003 time, 004 control surface, 005 automations, 006 agent comms
**Evidence base:** [RFC-COMMUNICATION-LAYER](RFC-COMMUNICATION-LAYER.md) §3–§5

---

## 1. The decision

Two halves, one RFC, because they are the same invariant:

> **Every message is addressable, permitted, and delivered inside a per-tenant budget — and no path may skip any of the
> three.**

- **The record** answers *who is this going to, and are we allowed to send it?* — contacts, consent, suppression, one
  gate.
- **The pipe** answers *can we deliver it under load without hurting another tenant?* — queues, fairness, limits,
  failover, storage.

Split them and the pipe eventually reads a person it cannot identify, or the record ships and the first broadcast melts
the queue. Neither half is useful alone; together they are the base everything else stands on.

**Three properties make this a foundation rather than a feature:**

1. **One choke point.** If any path can enqueue without the gate, the gate is decorative.
2. **Two lanes, hard.** A broadcast can never delay a receipt. This is a structural property of the queue topology, not
   a priority hint.
3. **Fair by construction.** One tenant sending 100/s must not slow the other 999. Enforced at admission, not hoped for
   at the worker.

This RFC sends nothing to a real person until it is proven in observe mode, renders no UI beyond one admin page, and
exposes no developer surface. The customer is not a developer.

---

## 2. What is wrong today

| # | Today | Consequence |
|---|---|---|
| 1 | `NotifyInput` requires `to: string` (`notifications/ports.ts:31`) | every caller must already know the address; there is no person to address |
| 2 | the phone comes from `input.phone ?? input.variables.phone` (`service.ts:177`) | SMS depends on a template variable someone remembered to pass |
| 3 | a bounce flips the delivery to `failed` (`webhooks/apply-event.ts:26–30`) and **nothing else** | the next send to that address goes out |
| 4 | preferences are a JSON blob of booleans (`preferences.ts`) | no proof, no timestamp, no text version, no purpose |
| 5 | staging resolves the same Vault credentials as production | a staging smoke test can email a real customer |
| 6 | **one** `EMAIL_OUTBOUND` queue carries email **and** SMS (`queue.ts`, `worker.ts:47`) | a 50k broadcast starves password resets |
| 7 | the job carries rendered `html` + `subject` (`queue.ts:4–13`) | Redis payload grows with message size; retries re-read a stale copy |
| 8 | one provider per channel, no fallback (`getEmailSender(credentials.provider)`) | a provider outage is our outage |
| 9 | no per-tenant limits, no recipient fatigue cap | one tenant can consume the platform, or a person can receive ten emails in an hour |

Items 1–5 are the record; 6–9 are the pipe. The rest of the layer is genuinely good — delivery rows, 5-attempt retry,
idempotency and six provider webhooks already exist, and this RFC keeps them.

---

## 3. Scope

| In scope | Out of scope |
|---|---|
| `comms_contacts`, `comms_consents`, `comms_suppressions`, `comms_contact_events` | push/chat channels (002) |
| one `gate()` every enqueue calls (address, consent, suppression, fatigue) | delays, digests, quiet hours (003) |
| test mode + allowlist + `sandbox` marking | broadcast fan-out UI, inbox depth, preference centre (004) |
| two-lane queue topology + per-tenant admission control | the builder (005), agent comms (006) |
| provider failover + circuit breaker | templates redesign (002 carries per-channel content) |
| body storage off the queue; retention policy | CRM fields, deals, pipeline (never) |
| People page + "why can't I send to this person?" | per-country data residency (deferred, documented) |
| load harness at target numbers, in CI-able form | |

---

## 4. Part A — the record

### 4.1 Contacts

```sql
comms_contacts
  id, org_id, user_id null, email null, phone null, display_name null,
  locale not null default 'en-US', timezone null,            -- IANA; 003 needs it
  source not null,                                            -- checkout | form:<id> | invite | import | agent
  external_ref null, verified_at null, deleted_at null,
  created_at, updated_at

unique (org_id, lower(email)) where email is not null and deleted_at is null
unique (org_id, phone)        where phone is not null and deleted_at is null
unique (org_id, user_id)      where user_id is not null and deleted_at is null
index  (org_id, created_at desc)
```

- **One row per person per tenant.** The same human at two tenants is two rows — different sender, consent and law.
- **Anonymous contacts are first-class** (`user_id` null): a form submission creates one before the person has an account.
  This is the join [RFC-FORMS-LAYER](RFC-FORMS-LAYER.md) depends on.
- **Email normalised to lower+trim, phone to E.164.** We index what we send to; a case-variant duplicate would defeat
  the suppression check.
- `external_ref` lets an import re-run without creating a second row.

The email is written when the person is created (register, invite, checkout, form) and never
re-read from the identity provider afterwards: changes made outside our API are an accepted gap, see
[§9.1](#91-accepted-gaps-documented-not-fixed).

### 4.2 Consent — append-only

```sql
comms_consents
  id, org_id, contact_id, purpose,           -- marketing | service | transactional
  state,                                      -- granted | withdrawn | unknown
  text_version,                               -- "marketing-v3", copy lives in the CMS
  source,                                     -- form:<id> | preference-centre | import | api | operator
  evidence jsonb,                             -- { ipHash, pageKey, formSubmissionId }
  recorded_at

index (contact_id, purpose, recorded_at desc)   -- latest wins
index (org_id, purpose, state)
```

**Never `UPDATE`.** Current state is the latest row per `(contact_id, purpose)`. Withdrawal is a new row; a re-grant is a
third. The history *is* the compliance answer.

**Read path — the ledger is not what the gate reads.** The gate runs on every send and needs the *current* state, not the
history. So the ledger is paired with a projection written in the same transaction:

```sql
comms_consent_state (contact_id, purpose, state, text_version, updated_at,
                     primary key (contact_id, purpose))
```

The ledger is the proof; the projection is what the send path reads — one row, one probe. Without it, 200 sends/s means
~600 latest-row scans/s over a table that only ever grows, and the cheapest thing in the system becomes the first thing
to fall over. (This is the one scalability change to Part A that the first draft missed.)

| Purpose | Examples | Withdrawable |
|---|---|---|
| `transactional` | receipt, password reset, shipped | **no** — contractual |
| `service` | invoice due, booking tomorrow | yes, per channel |
| `marketing` | newsletter, offer, win-back | yes, always |

### 4.3 Suppression — forever, per channel + address

```sql
comms_suppressions
  id, org_id, channel,                       -- email | sms | push | in_app
  address,                                    -- normalised address, or device token
  reason,                                     -- hard_bounce | complaint | unsubscribe | manual | legal
  provider null, provider_event_id null,      -- idempotent ingestion
  created_at
unique (org_id, channel, address)
index  (org_id, channel, created_at desc)
```

The distinction that matters more than any table:

- **Suppression = "never again, any purpose."** Hard bounce, complaint, one-click unsubscribe, legal. Permanent; a human
  may lift it with a recorded reason (mailboxes get fixed).
- **Consent withdrawal = "not this purpose."** Re-grantable, and it does not stop transactional mail.
- **One-click `List-Unsubscribe` withdraws marketing consent, and only that.** *(Corrected 2026-11-25:
  this RFC first said it should also write a suppression. That was wrong — a suppression is "never
  again, any purpose", so a marketing opt-out would have stopped receipts the person still expects.
  "Stop all email" is a separate, deliberate action.)* The link is per recipient and no-login, per
  RFC 8058; see [RFC-COMMS-004 §6.1](RFC-COMMS-004-CONTROL-SURFACE.md#61-unsubscribe-rfc-8058).
- **Soft bounce is not suppression.** Three in a window is a rate limit (Part B).

### 4.4 The gate

```ts
type Deliverability =
  | { ok: true; to: string; contactId: string; sandbox?: boolean }
  | { ok: false; reason: "no_contact" | "no_address" | "suppressed" | "no_consent" | "fatigued";
      contactId?: string; retryAfterMs?: number };

gate(orgId, { channel, purpose, userId? , contactId?, address? }): Promise<Deliverability>
```

- **Policy outcomes are values, not exceptions**; exceptions are for misconfiguration only.
- An explicit `address` is still gated — existing callers keep passing `to`, the check moves behind them.
- `fatigued` is the recipient cap (Part B §5.4): the only reason with a `retryAfterMs`.

### 4.5 Test mode

`COMMS_TEST_MODE` (env + per-tenant override) redirects every send to an allowlist address and marks the row
`sandbox = true`, preserving the real recipient in `to_address` and the allowlist copy in `sandbox_to`. This is what lets
the E2E suite, demos and staging prove the path without touching an inbox — today a staging run has production
credentials.

### 4.6 The operator surface

One **People** page: name/email/phone, channels, marketing consent + date, last message + status, and a **suppressed**
badge with its reason. Actions: add, edit address, unsubscribe, delete, export CSV, and **"why can't I send to this
person?"** which prints the gate's decision in plain language.

No JSON editor, no webhook form, no template rendering here. If an operator needs a developer to understand why a
message did not go out, this RFC failed.

---

## 5. Part B — the pipe

### 5.1 Topology: two lanes, one gate

```
caller ──► notify() ──► gate() ──► planner (admission) ──┬── comms.tx    (transactional + service)
                                                          └── comms.bulk  (marketing, broadcast, digest)
                                                                   │
                                        workers (separate pools, separate concurrency)
                                                                   │
                                                     provider adapter (+ failover)
```

**Why two lanes is the whole point.** Today a 50k broadcast and a password reset share `EMAIL_OUTBOUND`. Two queues with
two worker pools make "a receipt is never behind a newsletter" a property of the topology — no priority maths, no
starvation, no operator tuning. The bulk pool can be scaled down or paused entirely and transactional mail keeps moving.

### 5.2 Admission control (fairness)

BullMQ's `rateLimit` is per worker, not per tenant, so fairness cannot live in the worker. It lives in the **planner**:

```
per-tenant token bucket in Redis:  comms:admit:{orgId}
  tx budget:    a hard ceiling (default 20% of global capacity)
  bulk budget:  a floor (default 5 msg/s/tenant, burst 50)
  on exhaustion: bulk is delayed (BullMQ delayed job, retryAfterMs), tx is admitted up to the ceiling
```

- One tenant at 100/s can therefore occupy at most the tx ceiling and its bulk floor; the other 999 tenants see no
  measurable change. This is the property the load test proves (§7).
- Budgets live in `tenant_settings.comms.limits` (no new table) with sane defaults; only the platform operator can raise
  the tx ceiling.
- **Per-recipient fatigue cap** (the gate's `fatigued`): default 3 marketing messages per contact per channel per day,
  unlimited transactional. It is the cheapest anti-spam measure we have and it is operator-visible on the People page.

### 5.3 Jobs carry an id, not a body

`comms_deliveries` already stores `body_html`, `body_text` and `subject` (`schema.ts:30–31`), and the worker already
loads the row (`worker.ts:37`). So the job shrinks to `{ deliveryId, orgId }`:

- Redis payload stops growing with message size (today a 200 KB email is a 200 KB job).
- A retry reads the row that was actually enqueued — no stale copy, and manual retry already works this way.
- The row becomes the single source of truth for what was sent, which is also what the audit trail needs.

### 5.4 Provider failover and the breaker

`tenant_settings.comms.providers: [{ provider, priority }]` per channel. The adapter selection tries in priority order on
**retryable** failures only — `5xx`, timeout, `429` — and never on `4xx` validation errors (retrying a malformed address
on a second provider just wastes an attempt and can double-send).

A circuit breaker per `(orgId, provider)` in Redis opens after N consecutive retryable failures for 60 s, so a dead
provider costs one failed attempt per tenant, not one per message.

**No duplicate sends:** a failover attempt reuses the same `deliveryId` and provider idempotency key where the provider
supports one; the delivery row records `provider_attempts[]` so "which provider actually delivered this" is answerable.

### 5.5 Capacity maths (so the targets are not vibes)

| Quantity | Value | Derivation |
|---|---|---|
| average rate | ~2 msg/s | 5M / 30 / 86 400 |
| peak rate | ~200 msg/s | 100× average is the assumption to design for |
| in-flight at peak | ~40 | 200/s × 200 ms provider latency |
| workers | 2–3 × concurrency 20 | headroom for a slow hour and a rolling deploy |
| tx ceiling per tenant | 40 msg/s | 20% of peak — one tenant cannot own the platform |
| bulk floor per tenant | 5 msg/s, burst 50 | a 50k broadcast finishes in ~3 h without blocking anyone |

These numbers live in [RFC-COMMS-000](RFC-COMMS-000-PROGRAM.md) §4 and are asserted by the load harness, not by hope.

**Headroom, stated as a ratio — because "will it hold?" deserves a number.** At the design target we use roughly
**2–4%** of what one Postgres instance does in simple inserts, and a single-digit percentage of BullMQ's throughput. A
single database comfortably holds 5M contacts and answers the send path's lookups at 200/s. So yes: **the platform serves
a great deal before its own storage becomes the ceiling** — months to years of growth, not weeks.

**The first real ceiling is not ours.** It is the provider: email sending quotas and domain reputation (SES starts in a
sandbox and ramps; SendGrid/Postmark plans cap per-second and per-day), and Twilio throughput per number. A 200/s burst is
allowed by our code long before it is allowed by the provider. Those ceilings are **bought and warmed** — a plan upgrade
and a few weeks of good sending — which is why the failover chain and the per-tenant budgets in this RFC matter more than
any horizontal scaling would.

**And the thing that breaks early is shape, not volume.** You can have your worst day at 2% of capacity: one unindexed
scan, one hot row updated per request, one provider call inside an open transaction. No amount of headroom saves that;
the O(1) send path and the two lanes are the protections.

### 5.6 Observability and backpressure

Existing: per-queue depth (`setQueueDepthCollector`), OTEL spans per send (`worker.ts:31`), delivery events.

Add, per tenant and per lane: admitted/s, delayed/s, failed/s, provider error class, queue age (p50/p99), and
**backpressure**: if a tenant's bulk queue age exceeds a threshold, that tenant's bulk admission pauses and the operator
sees "sending paused — queue backed up" on the People page. No silent degradation.

### 5.7 Retention

| Data | Retention | Why |
|---|---|---|
| delivery rows (no body) | 13 months | "did we send it, to whom, when" |
| bodies (`body_html`/`text`) | 90 days, configurable | support and dispute window, then purge |
| delivery events | 13 months | opens/clicks/bounces history |
| contacts | tenant lifetime; soft delete then purge | suppression rows survive as **hashes** so an opt-out outlives the data |

**Bodies are the one thing that grows faster than the row count.** At 5M messages/month with a 25 KB average, 90 days of
retention is ~375 GB inside Postgres — workable, but wasteful (TOAST, WAL amplification, backup size). Bodies over a
threshold (default 32 KB) go to object storage (R2/S3) with a `body_ref` column; the row keeps a content hash, so "what
we sent" stays verifiable without the bytes living in the same database as the index that reads them.

### 5.8 What scales, what breaks first, and when we change it

"No" is the honest answer to "is it as scalable as possible": **as scalable as necessary, with the break points named.**
Sharding, multi-region and an event-sourced delivery log would each buy nothing at 2 messages/s average and cost weeks —
so they are deliberately absent, and each has a trigger written down instead.

| Component | Design now | Breaks first at | Trigger to change | Fix |
|---|---|---|---|---|
| contacts | one table, `(org_id, …)` indexes | ~50M rows or sustained >5k writes/s | People list p95 > 200 ms | hash-partition by `org_id` |
| consent reads | projection (above) | n/a once projected | gate p99 > 10 ms | local cache per worker with a version stamp |
| suppression | one indexed probe per send | ~1M addresses per tenant (not a real case) | never observed | — |
| delivery rows | one table, 13-month retention | ~50M rows (≈10 months at target) | list p95 > 200 ms or autovacuum lag | monthly partitions on `created_at` |
| delivery events | one table, 13-month retention | ~100M rows | insert latency or index bloat | monthly partitions, drop whole partitions |
| bodies | text column under 32 KB, object storage above | ~100 GB in-database | body storage > 100 GB | move the threshold down, backfill to R2 |
| queue | BullMQ/Redis, two lanes | ~5k jobs/s or Redis memory ceiling | queue age p99 > 60 s | more workers first, then a partitioned log |
| admission | Redis token buckets per tenant | ~1,000 tenants × N keys | planner CPU or key count | Lua script (atomic), then per-worker local buckets |
| provider | failover chain per channel | **the provider's own quota** | 429s under normal load | add a provider and split tenants across providers |
| workers | N replicas × concurrency 20 | CPU or provider latency | queue age rising with idle CPU | raise concurrency, then replicas |

**The binding constraint at our target is not our code.** It is provider throughput — SES/SendGrid/Twilio per-tenant
quotas and their per-second limits — plus the provider's reputation system. That is a *configuration and vendor
relationship* problem (002's per-channel template work and 001's failover chain touch it), and it is why the failover
chain and the per-tenant budgets exist before any horizontal scaling does.

**What we deliberately do not build, and why:** database sharding (one Postgres carries 5M contacts comfortably), a
Kafka-class log (BullMQ at 200/s peak is nowhere near its limit), CQRS/event sourcing for deliveries (the row *is* the
state; events are telemetry), and multi-region senders (data residency is a platform decision, not a comms one). Each
becomes correct at a specific trigger in the table above — not before.

### 5.9 Where comms data lives — one transactional core, three separate stores

Comms does not need a second database. It needs **separate storage for the things that grow**, because three kinds of data
live in this domain and only one of them must be transactional.

| Tier | Data | Store | Why it scales separately | Trigger to change |
|---|---|---|---|---|
| **Core state** | contacts, consent state, suppressions, delivery rows, contact events | **Postgres** (the platform's) | must commit in one transaction with consent and suppression; joined by audiences and commerce | partition deliveries at ~50M rows; shard contacts past ~50M **per database** |
| **Bytes** | rendered bodies, attachments, exports | **object storage** (R2/S3) over 32 KB | cost is linear and sits outside WAL, TOAST and backups | at build time |
| **Telemetry** | delivery events (opens, clicks, bounces) | **Postgres partitioned** in v1 → **ClickHouse** mirror at ~50M rows | append-only, never read on the send path, queried in aggregate | 50M rows, or cross-tenant reporting |
| **Work** | queue jobs, admission buckets, circuit breakers | **Redis** (existing) | ephemeral by definition | queue age p99 > 60 s |

**Why not a second Postgres for comms.** The send decision — consent check, suppression check, delivery row — is one
transaction. Two databases make it a saga, and a saga across stores is how double-sends and "delivered but not recorded"
happen. The state is also *small*: 5M contacts is roughly 8 GB with indexes, and 60M delivery rows a year is roughly
25 GB, so two years of core state fits comfortably on one instance. A second database would buy operational cost to solve
a size problem we do not have.

**What actually grows.** Only two things grow without bound — bytes and telemetry — and those are exactly the two we move
out of Postgres: bodies to object storage at build time, events to ClickHouse when a measurable trigger is passed. That is
the "separate storage for comms" that matters, and it is separation by **data class**, not by database.

At target (5M messages/month): core state ≈ 50 GB after two years; bodies ≈ 375 GB over 90 days, out of the database;
events ≈ 100M rows/year, partitioned and then mirrored.

**This is the industry pattern, not our invention.** Shopify runs observability on ClickHouse at global scale and is
extending it to merchant-facing analytics (checkout funnels, product views, conversion insights); Cloudflare runs HTTP and
DNS analytics on it at quadrillion-row scale; the standard shape is **Postgres as system of record, ClickHouse as an
eventually consistent analytical serving layer** fed by CDC
([Shopify](https://clickhouse.com/blog/shopify-observability-at-global-scale),
[Cloudflare](https://clickhouse.com/blog/cloudflare),
[ClickHouse vs Postgres](https://clickhouse.com/resources/engineering/clickhouse-vs-postgresql-analytics)). We are doing
the same thing one step later than those teams, because our event volume does not justify it yet — and the split we
choose (same domain, two stores) is the same one they landed on.

**A correction to the intuition:** the danger is not that events are written *often*. At target (5M messages/month, a
few events each) delivery events arrive at roughly **3–20 writes/s**, and Postgres does not notice that — a single
`INSERT` is one of the cheapest things it does. The problem is what the table *becomes*: ~100M rows a year makes scans,
index maintenance, autovacuum and restores expensive, and those costs are paid by the **same database that serves
checkout**. Writes are cheap; the accumulated table is not. That is why the trigger below is a **row count**, not a write
rate — and why the fix is partitioning and a separate serving store, not a faster writer.

**What does hurt the platform's experience, at any volume** (worth keeping straight, because it is a different list):
updating the *same row* on every request (a `last_seen` column turns concurrent requests into a lock queue), an
unindexed scan on a growing table, a long transaction holding locks while it calls a provider, and an aggregate query
running inside a page render. Those are shape bugs, not volume problems, and no database choice fixes them.

**Sequence:** v1 is partitioned Postgres for events plus object storage for bodies. The ClickHouse mirror turns on when
events pass ~50M rows, keeping a 30-day hot slice in Postgres so the delivery timeline never depends on a best-effort sink.

**If a day comes when comms must leave the platform database** — comms writes dominate Postgres CPU (>40% sustained), a
tenant contract requires physical residency, or a regulator requires retention isolation — that is a platform decision,
not a comms one. Until then, isolation is a **predicate** (`org_id` on every row and index), not a deployment.

---

## 6. The send path, end to end

```
notify(orgId, { trigger, userId?, to?, variables, purpose? })
  ├─ 1. resolve contact        userId → contact; address → upsert; none → create-on-send
  ├─ 2. render                 template → per-channel content (today: email; 002 fixes SMS/in-app)
  ├─ 3. per channel: gate()    address? consent? suppressed? fatigued?  → value, never a throw
  │      └─ not ok: write comms_contact_events{type:"skipped", reason}; no job
  ├─ 4. insert delivery        status=queued, contact_id, purpose, sandbox
  ├─ 5. planner admission      lane = transactional|service → tx ; marketing|broadcast → bulk
  │      └─ budget exhausted: delay the job, do not drop it
  └─ 6. worker                 load row → credentials → provider chain → update status → emit event
```

**Ordering is the design:** contact → consent → suppression → fatigue → enqueue. Reverse any step and a consent change
can no longer protect a message already in flight.

**Skips are recorded, not silent** (`comms_contact_events`), because "why didn't Jane get it?" arrives within a week.

---

## 7. Acceptance

### 7.1 Operator-level (no curl)

1. **People** shows everyone ever messaged; search by email works.
2. Add a person by hand → appears with marketing `unknown`.
3. Hard bounce arrives → **suppressed** badge, next send skipped, reason visible on the row.
4. Withdraw marketing → marketing trigger skipped, transactional still sends.
5. Re-grant → next marketing send goes out; history shows all three rows.
6. `COMMS_TEST_MODE=1` → real address never receives; row marked `sandbox`.
7. **Observe mode** on a demo tenant reports "would have skipped N, by reason" for a day with nothing suppressed.
8. Delete a person → gone from People; a later send to that address is refused.
9. Set a marketing cap of 1/day → the second marketing message that day is skipped as `fatigued` with a retry time.
10. Point the tenant at a dead provider with a valid fallback → the message still delivers, and the row says which
    provider did.

### 7.2 Load (proves the pipe)

Run against a seeded tenant set, asserted in CI-able form:

| Test | Pass condition |
|---|---|
| **200/s for 5 min**, one tenant at 100/s | enqueue p99 < 50 ms; no other tenant's send delayed > 2 s; zero duplicates; zero sends to a suppressed address (1% injected) |
| **provider 500 storm** | failover provider used; no duplicate send; breaker opens; recovery after 60 s |
| **worker killed mid-batch** | no lost jobs, no duplicate sends on restart (idempotency key honoured) |
| **50k broadcast** | completes, transactional lane unaffected throughout, bulk pauses at the per-tenant cap |
| **10× contacts** (5M) | suppression and contact lookups stay single-probe; no query plan regression |

Pass bar in one line: **the operator can explain any message from the admin, and one tenant cannot degrade another.**

---

## 8. Effort

| Piece | Days |
|---|---|
| schema, migrations, indexes (contacts, consents, suppressions, events, delivery columns) | 2.5 |
| contact service (resolve, upsert, normalise, collision handling) | 3 |
| consent ledger + projection + latest-state evaluator | 2.5 |
| suppression ingestion (webhook hook) + manual lift | 1.5 |
| `gate()` incl. fatigue counter + wiring into all enqueue paths (observe + enforce) | 3 |
| backfill (deliveries, ZITADEL email projection) | 1.5 |
| **two-lane topology** + planner admission + budgets | 4 |
| job shrink (id, not body) + body storage threshold (`body_ref`) + worker changes | 2 |
| provider failover + circuit breaker | 3 |
| observability (per-tenant metrics, backpressure) | 2 |
| People admin page + "why can't I send" | 3 |
| test mode + allowlist | 1 |
| load harness + the five load tests | 3 |
| unit + acceptance tests | 3 |
| **Total** | **≈ 35 days (5–6 weeks calendar with review)** |

---

## 9. Risks

| Risk | Likelihood | Mitigation |
|---|---|---|
| The gate blocks real sends on day one | medium | observe → enforce per tenant; the diff is auditable first |
| Two-lane migration drops or duplicates in-flight jobs | medium | drain `EMAIL_OUTBOUND` before switching; idempotency key survives the move |
| Fairness budgets are wrong for a real tenant | high | defaults conservative, per-tenant override, backpressure visible to the operator |
| Contact duplication (case, alias, two addresses) | high | normalisation + uniqueness; merge tool is a follow-up |
| Consent backfill is legally wrong | medium | rows say `source="migration"`, `text_version="pre-migration"`; never invent proof |
| ZITADEL ↔ contact drift | medium | **accepted for now** — write-through at creation only; changes made outside our API are not propagated (§9.1) |
| Failover double-sends | medium | same `deliveryId`, provider idempotency key where supported, `provider_attempts[]` |
| Load harness flakiness in CI | medium | run nightly, assert on percentiles, seed deterministically |

### 9.1 Accepted gaps (documented, not fixed)

**The contact email is written at creation; changes made outside our API are not propagated.**

| Aspect | Detail |
|---|---|
| **Written by** | `register` / `inviteTeamUser` (write-through), the first `notify()` for that person (`upsertContact`), and `pnpm comms:backfill` (deliveries, or `--from-idp` for ZITADEL users) |
| **Not propagated** | an email edited in the **ZITADEL console**, or refreshed from a **federated IdP** login. The contact keeps the previous address |
| **Consequence** | after such a change we keep sending to the old address — which may now belong to someone else. A user created directly in the ZITADEL console has no contact until their first send, at which point one is created from the address the caller passes |
| **Why accepted** | there is no email-change endpoint in the product, so both paths are administrative and rare. A login-time guard is one indexed read (~1–2 ms, measured) on every login — correct, but not worth it before a change path exists |
| **Revisit when** | (a) an email-change endpoint is added — **then write-through becomes mandatory, not optional**; (b) a mis-send to a previous owner is reported; (c) federated login is enabled for a tenant with long-lived customers |
| **Cheapest fix then** | at login, take `sub` + `email` + `email_verified` from the verified token (userinfo fallback), compare with the contact, update only on difference, and skip on a unique-index collision. `identityFromIdToken` currently ignores `email_verified` and must check it before copying |

This is the one place where the RFC knowingly lets a copy diverge from its source. It is recorded here so the next person finds a decision, not an oversight.

---

## 10. Non-goals

| Not here | Where |
|---|---|
| push, chat, per-channel content, deep links | 002 |
| delays, digests, quiet hours | 003 |
| broadcast fan-out, inbox depth, preference centre | 004 |
| the step-list builder | 005 |
| agent/MCP comms | 006 |
| CRM pipeline | never |
| a public API/SDK for third parties | never in v1 — the operator is the user |
| per-country data residency | deferred; documented as a platform-wide decision |

---

## 11. Open questions

1. **Consent text versioning** — slug maintained in code, or hash of the rendered copy? (Recommendation: slug + the copy
   stored in the CMS, so it is retrievable and diffable.)
2. **Deletion vs suppression** — keep the raw address or a hash after deletion? (Recommendation: hash + channel.)
3. **Draining policy** — pause all sends for the migration window, or dual-read both queues? (Recommendation: drain, with
   the operator banner.)
4. **Bulk floor** — 5 msg/s per tenant, or a share of the tenant's plan? (Recommendation: 5/s, raised on request.)
5. **Fatigue cap defaults** — 3 marketing/day is a guess; make it a tenant setting with a visible default rather than a
   hidden constant.

---

## 12. Sources

**Repo (read at `43d4a6e`):** `packages/server/src/domains/notifications/{ports.ts,service.ts,preferences.ts,queue.ts,worker.ts,schema.ts}`,
`adapters/postgres.ts`, `adapters/webhooks/apply-event.ts`, `domains/auth/adapters/zitadel/users.ts`,
`packages/verticals/src/commerce/activity-types.ts`.

**Internal:** [RFC-COMMS-000](RFC-COMMS-000-PROGRAM.md) · [RFC-COMMUNICATION-LAYER](RFC-COMMUNICATION-LAYER.md) ·
[RFC-FORMS-LAYER](RFC-FORMS-LAYER.md) · [PUBLIC-ACCESS-MODEL](../2026-09-07/PUBLIC-ACCESS-MODEL.md)