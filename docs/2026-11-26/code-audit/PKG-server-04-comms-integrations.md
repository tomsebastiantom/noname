> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# `@noname/server` — comms & integrations area audit

> **Scope:** 5 domains (`notifications`, `integrations`, `secrets`, `webhooks`, `schedules`), **107**
> non-test files, **10,467** lines (command in §`SRV-CM-11`; five directories, `*.test.*` excluded).
> `packages/browser-sdk` is **not** reviewed here: it is an analytics/telemetry client with no
> notification, device, or delivery code (grep for `notifications|device|unsubscribe|comms` over
> `packages/browser-sdk/src` → no matches), so it is not a delivery-channel client.
> **Date:** 2026-11-26. **Status:** analysis only; no code changed.
> Read with: [rubric](01-SEVERITY-RUBRIC-AND-TAXONOMY.md) · [root causes](02-SYSTEMIC-ROOT-CAUSES.md)

## 1. Contract — what this area is for

| Domain | Answers | Owns | Must never |
|---|---|---|---|
| `notifications` | *what did we decide to send, through which channel, and did it arrive?* | `comms_deliveries`, `comms_delivery_events`, `comms_inbox_items`, contacts/consent/suppression, `notification_preferences`, scheduled/digest/broadcast rows | store credentials; interpret provider payload shapes beyond a normalized event |
| `integrations` | *can we talk to this provider, with which credentials, and what did the provider tell us?* | comms/LLM provider choice, OAuth connections (Nango), `provider_event_receipts` | store the key value (it asks `secrets`); keep a delivery table |
| `secrets` | *what is the credential value?* | org/platform secret retrieval (Vault, env fallback) | keep an audit history or a copy of the value |
| `webhooks` | *did the customer's endpoint receive our event?* | `webhook_subscriptions`, `webhook_outbound_deliveries` | re-implement signing per subscriber |
| `schedules` | *what platform job runs when?* | `schedules`, `schedule_runs`, cron → BullMQ job schedulers | contain business logic (handlers are injected in `bootstrap.ts`) |

The declared boundary is [DOMAIN-BOUNDARIES.md §1](../../2026-11-14/DOMAIN-BOUNDARIES.md): *"integrations
decides whether and how a provider can be used; notifications records what was sent and what
happened"*, with the explicit prohibition *"`notifications` growing provider-specific HTTP calls
instead of going through `integrations`' proxy"*. §2 of this document measures the code against that
sentence.

## 2. Findings

| ID | Sev | Class | Smell | Evidence | Root cause |
|---|---|---|---|---|---|
| `SRV-CM-01` | S1 | SEC | Fail-open trust boundary | [`sendgrid-webhook.ts:87`](../../../packages/server/src/domains/notifications/adapters/email/sendgrid-webhook.ts:87) | No "verifier is mandatory" property on the webhook port |
| `SRV-CM-02` | S1 | DDD | Primitive obsession · ambiguous ownership | [`adapters/postgres.ts:34`](../../../packages/server/src/domains/notifications/adapters/postgres.ts:34) | No Delivery aggregate; status is a bare `text` column with 10 free-form writers |
| `SRV-CM-03` | S1 | OPS | Hidden temporal coupling | [`outbound.ts:178`](../../../packages/server/src/domains/notifications/outbound.ts:178) | Row insert + `queue.add` as two unreconciled steps (no outbox/relay) |
| `SRV-CM-04` | S1 | SM | Duplicated code · inconsistent semantics | [`sendgrid-webhook.ts:98`](../../../packages/server/src/domains/notifications/adapters/email/sendgrid-webhook.ts:98) | The shared webhook port normalizes *shape* but not *delivery semantics* |
| `SRV-CM-05` | S2 | AX | God module · transaction script | [`service.ts:224`](../../../packages/server/src/domains/notifications/service.ts:224) | No Message/Delivery/Consent/Template aggregate split; one 27-method service |
| `SRV-CM-06` | S2 | SCALE | Hidden I/O · magic default | [`adapters/email/resend.ts:23`](../../../packages/server/src/domains/notifications/adapters/email/resend.ts:23) | Provider calls have no timeout and no idempotency key, under a 30 s job lock |
| `SRV-CM-07` | S2 | SEC | Layer bypass | [`service.ts:596`](../../../packages/server/src/domains/notifications/service.ts:596) | Consent is evaluated at *enqueue* time, never at *send* time |
| `SRV-CM-08` | S2 | AX | Shared kernel by accident | [`service.ts:922`](../../../packages/server/src/domains/notifications/service.ts:922) | One narrow config writer, N ad-hoc cast readers |
| `SRV-CM-09` | S2 | OPS | Hidden temporal coupling | [`schedules/service.ts:191`](../../../packages/server/src/domains/schedules/service.ts:191) | No run lease/overlap guard; dry-run default silently parks comms |
| `SRV-CM-10` | S3 | SCALE | Duplicated source of truth (cache) | [`secrets/service.ts:185`](../../../packages/server/src/domains/secrets/service.ts:185) | Credential resolution is uncached per send; cache is process-local |
| `SRV-CM-11` | S3 | SM | Duplicated code · long switch | [`adapters/email/index.ts:18`](../../../packages/server/src/domains/notifications/adapters/email/index.ts:18) | No provider descriptor; three parallel registries, 30 adapter files |
| `SRV-CM-12` | S3 | DDD | Context boundary violated | [`integrations/service.ts:367`](../../../packages/server/src/domains/integrations/service.ts:367) | The written boundary record is not the code; `proxyProvider` has no allowlist |

## 3. Findings in detail

### `SRV-CM-01` — 4 of 7 provider webhooks accept forged events when a secret is unset

- **Symptom:** On any deployment where `SENDGRID_WEBHOOK_PUBLIC_KEY`, `MAILGUN_WEBHOOK_SIGNING_KEY`,
  `POSTMARK_WEBHOOK_TOKEN` or `BREVO_WEBHOOK_SECRET` is absent, anyone who can POST
  `/api/notifications/webhooks/<provider>` can write delivery events and **suppressions**: mark a
  competitor's address `hard_bounce`/`complaint`, corrupt delivery telemetry, or flip a real
  delivery to `failed`.
- **Evidence:** `sendgrid-webhook.ts:87-95` — `const publicKey = readPublicKey(); if (publicKey) { … verifySendGridEventWebhook(…) }`, i.e. *no key ⇒ no verification*; `mailgun-webhook.ts:94-109` — `const signingKey = readSigningKey(); if (signingKey) { … verifyMailgunSignature(…) }`; `postmark-webhook.ts:54` — `if (token && !headerMatchesToken(...))`; `brevo-webhook.ts:63` — `if (secret && !headerMatchesSecret(...))`. Count: **4 of 7** adapters fail open ([`registry.ts:10-18`](../../../packages/server/src/domains/notifications/adapters/webhooks/registry.ts:10)). The other 3 fail closed: `resend-webhook.ts:121` (`if (!secret) return null`), `twilio-webhook.ts:74` (`if (!authToken || !webhookUrl || !signature) return null`), `ses-webhook.ts:134`.
- **Root cause:** `CommsWebhookAdapter` ([`types.ts:31-34`](../../../packages/server/src/domains/notifications/adapters/webhooks/types.ts:31)) has one member, `parse`. "This adapter authenticated the request" is not part of the contract, so each adapter decides silently, and `getCommsWebhookAdapter` returns an unauthenticated adapter as if it were authenticated.
- **Impact now:** the four providers are unusable in production without extra configuration discipline; with the variable missing, the endpoint is an unauthenticated writer to `comms_suppressions` and `comms_delivery_events`. `static-only` (not exercised against a running instance).
- **Impact at 10×:** the suppression table is a permanent deny-list; forged complaints silently stop a tenant's deliverability, and the damage is indistinguishable from a real provider event.
- **Fix:** make authentication part of the port: `parse()` returns `{ ok: false; reason: "unconfigured" | "unauthenticated" }`, and the registry refuses to register an adapter whose verifier is unconfigured (`assertConfigured()` evaluated at domain construction, logged once at boot). Route maps `unconfigured` → `503`, `unauthenticated` → `401`. The invariant: *no adapter instance exists without a working verifier*.
- **OSS precedent:** Stripe's webhook library separates `SignatureVerificationError` from payload handling and requires the signing secret to construct the verifier; Standard Webhooks' reference implementation exposes `verify()` before `parse()`. Both make "verified" a precondition of the value that reaches business code, not a flag the handler may skip.
- **Effort / risk:** S / low; **Depends on:** none.
- **Do not:** "add an env var to the deploy checklist" — that is the mechanism that just failed.

### `SRV-CM-02` — delivery status is written free-form from 10 sites; the state machine does not exist

- **Symptom:** A delivery can go `delivered → failed` (a late `undelivered` callback overwrites a
  successful delivery), a retry resets a `delivered` row to `queued`, and "what is the status of
  this message?" has no answer stronger than "the last writer won".
- **Evidence:** status is a bare string everywhere — `CommsDeliveryRow.status: string`
  ([`adapters/postgres.ts:34`](../../../packages/server/src/domains/notifications/adapters/postgres.ts:34)), `status: text("status").notNull()` ([`schema.ts:26`](../../../packages/server/src/domains/notifications/schema.ts:26)), `ListDeliveriesQuery.status?: string` ([`ports.ts:97`](../../../packages/server/src/domains/notifications/ports.ts:97)). **10 production write sites**, 9 unguarded:
  1. `outbound.ts:131` `status: "queued"` (SMS insert) · 2. `outbound.ts:186` (email insert) · 3. `outbound.ts:260` (push insert) · 4. `service.ts:597` `status: "queued"` (retry) · 5. `worker.ts:123` `status: "failed"` (push unregistered) · 6. `worker.ts:135` `status: "sent"` (push) · 7. `worker.ts:193` `status: "sent"` · 8. `worker.ts:213` `status: "failed"` · 9. `apply-event.ts:28` `status: "failed"` · 10. `apply-event.ts:30` `status: "delivered"` — the **only** guarded write: `else if (normalized.eventType === "delivered" && delivery.status === "sent")`. `updateDelivery` itself is a blind patch — `db.update(commsDeliveries).set(set).where(eq(commsDeliveries.id, id))` ([`adapters/postgres.ts:223`](../../../packages/server/src/domains/notifications/adapters/postgres.ts:223)): no expected-status predicate, no `orgId` in the `where`, so it cannot fail on an illegal transition and cannot enforce tenancy.
- **Root cause:** there is no Delivery aggregate and no transition function, so legality cannot be expressed; the column is the aggregate's entire invariant.
- **Impact now:** out-of-order provider callbacks (Twilio status callbacks and SES/SNS are explicitly unordered) regress state; `retryDelivery` can resurrect a `delivered` row; an operator reading `/deliveries` gets a plausible but wrong story. `static-only` for the regression path.
- **Impact at 10×:** provider telemetry is the input to suppression and to support ("did the receipt arrive?"), so wrong state becomes wrong decisions about real customers; and the status column indexes/reporting have no stable vocabulary to aggregate on.
- **Fix:** one module `delivery-state.ts` with `type DeliveryStatus = "queued" | "sending" | "sent" | "delivered" | "bounced" | "complained" | "failed" | "cancelled"` and `next(current, event): DeliveryStatus | null` (null = ignore), plus `applyDeliveryEvent(deliveryId, orgId, expected, next)` as the *single* writer, implemented as `UPDATE … WHERE id = $1 AND org_id = $2 AND status = $3 AND updated_at < $4` and reporting 0 rows as "stale/illegal". Delete `updateDelivery` from the storage interface; the worker's `sent`/`failed` writes become `applyDeliveryEvent`. Invariant: *no code outside `delivery-state.ts` names a status literal*.
- **OSS precedent:** Postmark and SendGrid document a monotonic event ladder (queued → processed → delivered, with bounce/complaint terminal) precisely because consumers otherwise regress; Novu models message status as an explicit enum with guard functions. The pattern that transfers: status names are a closed set owned by one module, and transitions are a function, not an assignment.
- **Effort / risk:** M / med (touches worker, webhook apply, retry, and 3 inserts); **Depends on:** `SRV-CM-04`.
- **Do not:** add a `CHECK` constraint listing all strings and call it enforcement — the guard must know the *current* state.

### `SRV-CM-03` — the row-then-queue handoff is not an outbox: a crash loses the send silently

- **Symptom:** If the process dies (or Redis refuses the `add`) between inserting the delivery row and
  enqueuing the job, the row stays `queued` forever: it is not sent, not retried, and not visible as
  an error. The same two-step exists for outbound webhooks and for provider events.
- **Evidence:** comms — `insertDelivery` ([`outbound.ts:178-195`](../../../packages/server/src/domains/notifications/outbound.ts:178)) then `enqueueSend` ([`outbound.ts:197`](../../../packages/server/src/domains/notifications/outbound.ts:197)); the same pair at `outbound.ts:123/141` (SMS) and `outbound.ts:251/274` (push). Webhooks — `insertOutboundDelivery` then `outboundQueue.add` ([`webhooks/service.ts:113`](../../../packages/server/src/domains/webhooks/service.ts:113) and `:127`). There is no sweeper: `retryDelivery` accepts only `status !== "failed"` as an error ([`service.ts:585`](../../../packages/server/src/domains/notifications/service.ts:585)), so a stuck `queued` row is not retryable by an operator either.
- **Root cause:** two stores are written without a relay, so "accepted" and "will be attempted" are different facts that nothing reconciles. The comment at [`queue.ts:13-16`](../../../packages/server/src/domains/notifications/delivery/queue.ts:13) ("at-least-once") is a claim about the queue, not about this handoff.
- **Impact now:** any deploy/restart during a broadcast or a burst loses an unbounded tail of messages with no signal. `static-only`.
- **Impact at 10×:** restarts become routine (rolling deploys, HPA), so silent loss scales with deploy frequency, not with load.
- **Fix:** a relay, not a bigger transaction: deliveries are inserted as `status = 'queued'` with `enqueued_at IS NULL`; a `comms-dispatch-scan` schedule (and the existing `comms-scheduled-scan` for its rows) claims rows `WHERE enqueued_at IS NULL AND created_at < now() - interval '1 minute'` with `FOR UPDATE SKIP LOCKED`, enqueues with a deterministic `jobId`, and stamps `enqueued_at`. `queue.add` becomes an optimisation, not the source of truth. Same shape for `webhook_outbound_deliveries` and `comms_scheduled`/`comms_digest_buffer`.
- **OSS precedent:** the transactional-outbox/relay pattern (and BullMQ's own guidance to keep durable state in the database when job creation must not be lost). Medusa v2 and Outline both treat the DB row as the queue and use the job runner only as a wake-up.
- **Effort / risk:** M / low-med; **Depends on:** `SRV-CM-02` (needs a claimable status), `SRV-CM-09`.
- **Do not:** wrap insert + `queue.add` in a Postgres transaction — Redis is not in it, and the illusion of atomicity removes the only signal you would have had.

### `SRV-CM-04` — each provider reinvents webhook delivery semantics (batch, dedupe key, ordering, retry)

- **Symptom:** SendGrid batches many events per POST and the code applies **one**; SES and Postmark
  collapse distinct occurrences into one row; a webhook that arrives before the send is recorded is
  acknowledged with `200 {matched:false}` and never retried. Result: opens/clicks/bounces silently
  missing, unevenly, per provider.
- **Evidence (per provider, all 7):**
  | Provider | Dedupe key | Batch | Verified | Notes |
  |---|---|---|---|---|
  | Resend | `svix-id` ([`resend-webhook.ts:72`](../../../packages/server/src/domains/notifications/adapters/email/resend-webhook.ts:72)) | no | fail-closed | OK |
  | SES | `` `${messageId}:${nativeType}` `` ([`ses-webhook.ts:62`](../../../packages/server/src/domains/notifications/adapters/email/ses-webhook.ts:62)) | no | fail-closed | second Open/Click of the same message is dropped as a duplicate |
  | SendGrid | `sg_event_id` ([`sendgrid-webhook.ts:43`](../../../packages/server/src/domains/notifications/adapters/email/sendgrid-webhook.ts:43)) | **yes — dropped**: the parser builds an array (`:58-74`) and `parse` returns `events[0] ?? null` (`:98`) | **fail-open** | N−1 events per POST lost |
  | Mailgun | `event-data.id` ([`mailgun-webhook.ts:71`](../../../packages/server/src/domains/notifications/adapters/email/mailgun-webhook.ts:71)) | no | **fail-open** | |
  | Postmark | `` `${messageId}:${recordType}` `` ([`postmark-webhook.ts:37`](../../../packages/server/src/domains/notifications/adapters/email/postmark-webhook.ts:37)) | no | **fail-open** | `occurredAt: new Date()` (`:44`) = arrival time, so ordering is unrecoverable; **no test file at all** |
  | Brevo | `ts_event`/`id` ([`brevo-webhook.ts:41-46`](../../../packages/server/src/domains/notifications/adapters/email/brevo-webhook.ts:41)) | no | **fail-open** | secret compared with `===`, generic `x-webhook-secret` also accepted |
  | Twilio | `` `${sid}:${status}` `` ([`twilio-webhook.ts:59`](../../../packages/server/src/domains/notifications/adapters/sms/twilio-webhook.ts:59)) | no | fail-closed | documented unordered statuses |
  Plus: dedupe is check-then-insert — `insertDeliveryEvent` SELECTs by `provider_event_id` then INSERTs ([`adapters/postgres.ts:280-302`](../../../packages/server/src/domains/notifications/adapters/postgres.ts:280)) against a unique index on that column alone ([`schema.ts:108`](../../../packages/server/src/domains/notifications/schema.ts:108)), so two concurrent retries of the same event race into a unique-violation (500) instead of `{duplicate:true}`. And an unmatched event is acknowledged success: `if (!delivery) return { received: true, matched: false }` ([`apply-event.ts:13-15`](../../../packages/server/src/domains/notifications/adapters/webhooks/apply-event.ts:13)).
- **Root cause:** `NormalizedCommsWebhookEvent` ([`types.ts:3-10`](../../../packages/server/src/domains/notifications/adapters/webhooks/types.ts:3)) has one event per value and no statement about occurrence identity, ordering, or "can this be retried", so those decisions live in 7 files and drift.
- **Impact now:** analytics undercount; bounces that should suppress an address can be missed by a collision; a `matched:false` for a delivery row written microseconds later is permanently lost. `static-only` for the collision window.
- **Impact at 10×:** webhook volume grows with sends, and the loss rate is a fixed fraction — the delivery-event table becomes an unreliable feed for support and suppression.
- **Fix:** move the semantics into the port: `parse(): NormalizedEvent[]` (array, always), `providerEventKey(event): string` (mandatory, provider-supplied), `identityIsOccurrence: boolean`, and `eventOrder: "provider-timestamp" | "arrival"`. `applyCommsWebhookEvent` inserts with `onConflictDoNothing` inside a transaction and returns `unmatched` → route responds **5xx for unmatched young deliveries** (retryable) and 200 only when the delivery is older than a grace window (dead-letter the rest into `comms_webhook_orphans` for replay).
- **OSS precedent:** Novu's integration layer normalizes provider webhooks into one `MessageEntity`-keyed event with a provider-supplied id and stores raw payloads alongside; SendGrid's own docs recommend using `sg_event_id` with an array body. The transferable invariant: *one adapter contract that returns a list and a required idempotency key*.
- **Effort / risk:** M / med; **Depends on:** `SRV-CM-02`.
- **Do not:** loop over `events` in the SendGrid adapter only — the next provider with a batch body would need the same patch again.

### `SRV-CM-05` — `service.ts` is a 27-method transaction script, not a Notification aggregate

- **Symptom:** Every communications feature edits the same file. `notify()` alone is a 320-line
  sequence that loads settings, resolves the trigger→template map, renders, upserts a contact,
  buffers to a digest, schedules, checks a fatigue cap, evaluates the gate four times, and writes to
  four channels — so a change to *push* is reviewed against email/SMS/in-app/broadcast code, and no
  test can exercise one channel in isolation.
- **Evidence:** `NotificationsService` declares **27** public methods ([`ports.ts:201-271`](../../../packages/server/src/domains/notifications/ports.ts:201)): enqueue×2, notify, deliveries×2, provider webhook×2, inbox×4 (`list`/`markRead`/`countUnread`/`markAll`), contacts×4 (`list`/`explain`/`withdrawConsent`/`delete`), devices×2, scheduled×2, broadcast×3, unsubscribe, guest timezone, preferences×2. `notify` spans [`service.ts:224-546`](../../../packages/server/src/domains/notifications/service.ts:224). Grouped by what they actually operate on: **Message** (enqueueEmail, enqueueTemplatedEmail, notify, broadcast, getBroadcastStatus, runBroadcastBatch) · **Delivery** (listDeliveries, retryDelivery, handleProviderWebhook, handleResendWebhook) · **Consent** (withdrawMarketingConsent, deleteContact, explainContact, observeReport, unsubscribeByToken) · **Template/trigger config** (nothing — there is no method: see `SRV-CM-08`) · **Channel endpoints** (inbox×4, devices×2) · **Scheduling** (cancelScheduled, listScheduled) · **Preferences** (get/update) · **Audience** (broadcast only). 67 non-test files sit beside it; 30 of them are provider adapters.
- **Root cause:** missing aggregate boundaries. Message (what to send), Delivery (one attempt per channel/device), Consent (the ledger), Template/trigger mapping, and Broadcast (a long-running fan-out) have different invariants and different writers, but share one flat service — so the invariant of each is enforced inline in `notify` at call sites.
- **Impact now:** `notify` already carries three modes (observe/enforce, digest/schedule/immediate, sync/queued broadcast) as inline branches; each new channel adds a block. `service.test.ts` (312 lines) drives the whole thing through one entry point.
- **Impact at 10×:** every new channel or provider integration is a divergent change in the hottest file; review cost is the bottleneck, not runtime.
- **Fix:** five modules with their own invariant, plus a thin orchestrator: `message/` (render + template/trigger resolution → `Message`), `delivery/` (Delivery aggregate + status machine + per-channel enqueue; owns `SRV-CM-02`), `consent/` (ledger + suppression + the gate), `template/` (the trigger→template→channel map, currently unowned), `broadcast/` (audience snapshot + cursor, currently `broadcast-store.ts`), and `notify.orchestrator.ts` that composes them and holds no policy. Public surface shrinks to ~8 commands + 5 queries; `NotificationsService` becomes a facade over them.
- **OSS precedent:** Novu decomposes into workflow → subscriber → message → execution details, with the *message* as the aggregate that owns per-channel execution state, and a separate subscriber/preferences side. **What transfers:** the Message→per-channel-execution split, the separate subscriber/preferences side, and the trigger→workflow map as first-class data. **What does not transfer:** Novu's in-app/feed inbox is a product surface with its own read model and its own SDK — copying it here would move the `comms_inbox_items` read model into a new service without changing any invariant. Keep the inbox as a projection, not an aggregate.
- **Effort / risk:** L / high; **Depends on:** `SRV-CM-02`, `SRV-CM-07`, `SRV-CM-08`.
- **Do not:** split the file into `email.service.ts` / `sms.service.ts` — that is a transaction script per channel, which is the current shape with more files.

### `SRV-CM-06` — provider sends have no timeout and no idempotency key under a 30 s job lock

- **Symptom:** One hung provider connection occupies a worker slot; when the BullMQ lock (default 30 s,
  never overridden here) expires, the job is marked stalled and re-run by another worker while the
  first request may still complete — a **duplicate real email** with no provider-side dedupe to
  absorb it.
- **Evidence:** 9 provider HTTP call sites under `adapters/` and **0** `AbortSignal`/`signal:` in the
  whole notifications domain (command: `Select-String -Path packages/server/src/domains/notifications/adapters/**/*.ts -Pattern "AbortSignal|signal:"` → no matches), e.g. [`resend.ts:23`](../../../packages/server/src/domains/notifications/adapters/email/resend.ts:23), [`sendgrid.ts:21`](../../../packages/server/src/domains/notifications/adapters/email/sendgrid.ts:21), [`twilio.ts:36`](../../../packages/server/src/domains/notifications/adapters/sms/twilio.ts:36); APNs builds a raw `http2` connection with no timer at all ([`apns.ts:89-120`](../../../packages/server/src/domains/notifications/adapters/push/apns.ts:89)). No request carries an idempotency header (grep `Idempotency` → only the storage column). Job options set attempts/backoff but no lock: [`queue.ts:30-35`](../../../packages/server/src/domains/notifications/delivery/queue.ts:30); no `lockDuration`/`stalledInterval` anywhere in `packages/server/src` (grep: no matches). The contrast is internal: [`webhooks/outbound-worker.ts:54`](../../../packages/server/src/domains/webhooks/outbound-worker.ts:54) and [`extension-dispatcher.ts:140`](../../../packages/server/src/domains/integrations/extension-dispatcher.ts:140) both use `AbortSignal.timeout(30_000)`.
- **Root cause:** the send port (`EmailSenderPort.send`) has no notion of a deadline or of a request identity, so every adapter grows its own call and none can express "abandon after N seconds"; the worker's timeout is therefore the *queue's* lock, which is a different concern and produces retries instead of aborts.
- **Impact now:** a provider incident (slow 200s) converts into duplicate sends and stalled jobs; the breaker only sees the failure after the attempt finishes, so it cannot help within the lock window. `static-only`.
- **Impact at 10×:** worker slots are the scarce resource; one slow provider at 10× volume saturates both lanes and every tenant's mail queues behind it.
- **Fix:** put the deadline and the identity in the port: `send(credentials, input, { deadlineMs, idempotencyKey })` — one shared `postJson` helper that sets `AbortSignal.timeout`, maps a timeout to `ProviderSendError(provider, null, …)` (already retryable/failover-eligible), and sets the provider's idempotency header where it exists (Resend `Idempotency-Key`, SES uses the message id). Set `lockDuration` explicitly (e.g. 60 s) with `stalledInterval` < it, so an abort happens before a stall. Invariant: *no adapter calls `fetch` directly*.
- **OSS precedent:** Novu's provider handlers receive a typed request builder with timeouts; Stripe and Postmark client SDKs default to a bounded retry with timeout per attempt. Pattern: timeout + idempotency key travel with the request, not with the queue.
- **Effort / risk:** S / low; **Depends on:** `SRV-CM-11` (shared helper) .
- **Do not:** raise `attempts` or concurrency "so retries cover it" — that multiplies duplicates.

### `SRV-CM-07` — consent is enforced at enqueue, in one function, and never at send

- **Symptom:** A message can be delivered to an address that was suppressed, unsubscribed, or capped
  *after* it was queued; and the operator "retry" action re-sends a failed delivery with no consent or
  suppression check at all.
- **Evidence:** the gate is consulted 4 times, all inside `notify` (`service.ts:391`, `:419`, `:465`,
  `:509`) via the local `decide` closure ([`service.ts:342-356`](../../../packages/server/src/domains/notifications/service.ts:342)). The **worker never calls the gate**: it loads the delivery row and sends ([`worker.ts:98`](../../../packages/server/src/domains/notifications/worker.ts:98) → `:173`). `retryDelivery` checks only status and content, then re-enqueues: [`service.ts:585-608`](../../../packages/server/src/domains/notifications/service.ts:585). Two public entry points bypass the gate entirely by construction — `enqueueEmail` ([`service.ts:141`](../../../packages/server/src/domains/notifications/service.ts:141)) and `enqueueTemplatedEmail` ([:145](../../../packages/server/src/domains/notifications/service.ts:145)) are declared on the service interface ([`ports.ts:201-202`](../../../packages/server/src/domains/notifications/ports.ts:201)) and contain no gate, consent, or suppression call. Callers of the gated path are **10 call sites across 4 files** (`bootstrap.ts` ×6 — `:371,471,528,838,853,935` — plus `auth/service.ts:343`, `workflows/runner.ts:588`, `forms/outbound.ts:82,98`); callers of the ungated path are tests only — so today it is a latent bypass, not an exploited one.
- **Root cause:** authorization ("may we send this") is a step of the *decision* function rather than a precondition of the *delivery* function; nothing in the type system or the storage layer ties a delivery to a fresh consent read.
- **Impact now:** a suppression written by a webhook (`apply-event.ts:39`) or an operator does not stop an already-queued message; `retryDelivery` after a hard bounce is an explicit re-send to a known-bad address. For marketing mail in `enforce` mode this is the compliance hole the gate was built to close.
- **Impact at 10×:** queue latency grows (bulk lane, digests, scheduled sends all decouple enqueue from send by minutes-to-hours), so the window in which consent changes is no longer negligible.
- **Fix:** make the gate a check at the *last* moment: the worker calls `gate(orgId, { channel, purpose, contactId, address })` before `sendOnce`, and a `no_consent`/`suppressed` outcome writes `status: "cancelled"` + a contact event (no retry). Add `assertDeliverable()` to the storage write path for `retryDelivery`. Then the gate has exactly one enforcement point (send) and one explanatory point (`explainContact`), and the enqueue-time call becomes advisory (used only for counting/logging). Invariant: *a provider is never called for an address that is suppressed at the moment of the call*.
- **OSS precedent:** Novu evaluates subscriber preferences and provider credentials at digest/execution time in the worker, not when the trigger fires; Listmonk checks the blocklist immediately before handoff to the SMTP transport. Pattern: the terminal adapter is the enforcement point.
- **Effort / risk:** M / med; **Depends on:** `SRV-CM-02` (needs a `cancelled` status).
- **Do not:** delete `enqueueEmail`/`enqueueTemplatedEmail` — they are what `notify` uses internally; make them unexported (package-private) instead, so the interface shrinks by 2.

### `SRV-CM-08` — three tenant comms settings are read by the domain and written by nobody

- **Symptom:** `integrations.comms.triggers` decides which channels a trigger uses, `…comms.providers`
  decides failover, `…comms.gateMode` decides observe-vs-enforce — none of the three can be set
  through any route, type, or seed. Every tenant therefore resolves to `channels = ["email"]`, a
  single-provider chain, and the platform-env gate mode, and the first `PUT /:orgId/comms` silently
  erases any value an operator set out of band.
- **Evidence:** readers with ad-hoc casts — `readTriggerMap` [`outbound.ts:54-60`](../../../packages/server/src/domains/notifications/outbound.ts:54) (`comms as { triggers?: unknown }`), `readGateMode` [`service.ts:917-923`](../../../packages/server/src/domains/notifications/service.ts:917), failover list [`secrets/service.ts:100-105`](../../../packages/server/src/domains/secrets/service.ts:100). The writer's type has none of them: `TenantCommsIntegration` = `{ emailProvider, fromEmail, fromName, mailgunDomain }` ([`documents/ports.ts:99-107`](../../../packages/server/src/domains/documents/ports.ts:99)), enforced by the route schema ([`integrations/routes/comms.ts:12-18`](../../../packages/server/src/domains/integrations/routes/comms.ts:12)) — and `updateCommsConfig` **replaces** the object: `integrations: { ...current.integrations, comms: { emailProvider, fromEmail, fromName, mailgunDomain } }` ([`integrations/service.ts:153-162`](../../../packages/server/src/domains/integrations/service.ts:153)). Repo-wide grep `gateMode` in `*.ts`: **8** hits, all in `notifications` — 4 in `service.ts` (one key read at `:922`, three uses of the variable) and 4 in `fatigue-notify.test.ts` (one of which, `:79`, fabricates the shape). Grep `triggers:` → only the unrelated per-user preference map (`preferences.ts:70,90,141`).
- **Root cause:** a config document with one writer holding a narrow schema and N readers holding their own casts. Nothing forces a reader's key to exist in the writer's type, so "configured" and "configurable" diverge — the shared kernel is accidental, not designed.
- **Impact now:** SMS/push/in-app can only be reached through `notify` if a hand-written row exists; the observe-mode rollout report (`observeReport`) always reports the platform mode, so the "deploy the gate in observe first" procedure cannot be followed per tenant; a provider edit destroys the failover list. Tests pass because `fatigue-notify.test.ts:79` constructs `integrations: { comms: { gateMode } }` directly, i.e. the test proves a shape production cannot produce.
- **Impact at 10×:** every new comms knob (per-tenant quiet-hours window, per-provider rate limit) will be added the same way and will not be reachable.
- **Fix:** one owner and one schema. Extend `TenantCommsIntegration` with `triggers: Record<string, { templateId?: string; channels: CommsChannel[] }>`, `providers?: CommsProviderName[]`, `gateMode?: "observe" | "enforce"`; add zod schemas to the same file; put a `CommsConfigPatch` merge (deep-merge, not replace) behind `PUT /:orgId/comms`, and have `notifications` receive a typed `CommsConfigPort` from `integrations` instead of casting `settings.integrations`. Then delete `readTriggerMap`, `readGateMode`, `readCommsConfig` — they become the port's implementation.
- **OSS precedent:** Medusa v2 keeps integration/provider configuration in typed module options validated on write, with a single module service exposing getters; the invariant is "consumers cannot see a key the writer cannot set". **Do not** copy a generic JSON-schema config service here — three keys do not need a framework.
- **Effort / risk:** S-M / low; **Depends on:** `SRV-CM-05` (ownership of the template map), `SRV-CM-12`.
- **Do not:** add a `PUT` that accepts arbitrary JSON — that moves the cast from the reader to the writer.

### `SRV-CM-09` — schedules have no overlap guard, and the comms schedules ship in dry-run

- **Symptom:** Two problems with one cause-shaped solution. (a) `execute()` has no lease: a run that
  exceeds its cron interval starts a second concurrent run of the same handler — for
  `comms-scheduled-scan` that means the same due rows are replayed twice, for
  `tenant-retention-purge` two purges of the same tenant. (b) Both comms schedules default to
  `dryRunDefault: true`, so out of the box a message deferred by quiet hours or buffered into a digest
  is *silently never sent* — the caller already received `{ scheduled: true }` / `{ buffered: true }`.
- **Evidence:** [`schedules/service.ts:191-244`](../../../packages/server/src/domains/schedules/service.ts:191) — `execute` inserts a `running` row and calls the handler; it checks `paused` only. No `FOR UPDATE`, no "already running" lookup, no advisory lock; the history row is written *after* the decision (`:210`). Concurrency is 2 on the schedule worker ([`schedules/worker.ts:56`](../../../packages/server/src/domains/schedules/worker.ts:56)), so a 60-second cadence can have two runs in flight. `definitions.ts:42` and `:52` — `defaultPattern: "* * * * *"` with `dryRunDefault: true`; the handlers are gated on it ([`bootstrap.ts:833-844`](../../../packages/server/src/bootstrap.ts:833), `:846-866`), while `notify` has already returned `scheduled: true` / `buffered: true` ([`service.ts:309`](../../../packages/server/src/domains/notifications/service.ts:309), `:278`). The scan itself is sequential over 50 rows (`for (const row of due) await notify(...)`), each doing settings+template+gate+enqueue round-trips — plausibly past 60 s at any real template size (`static-only`, no timing run). Pattern validation is field-count only: `trimmed.split(/\s+/).length !== CRON_FIELDS` ([`schedules/service.ts:57`](../../../packages/server/src/domains/schedules/service.ts:57)) — an invalid cron is accepted here and only fails later in BullMQ.
- **Root cause:** schedule state is "history" (a run row) rather than "ownership" (a lease), so overlap is not expressible; and a safety default (dry-run) is applied to schedules whose job is not destructive, so the safe default silently parks user-facing mail.
- **Impact now:** duplicate replays are absorbed by delivery idempotency keys *only when the caller supplied one* — `comms-scheduled-scan` replays a stored payload that may have none (`scheduled.ts:15` strips only scheduling fields), and `comms-digest-flush` synthesises `digest:${key}:${firstItemId}` (`bootstrap.ts:859`), so digests are protected and scheduled sends are not. `static-only`.
- **Impact at 10×:** at 10× the row count the scan cannot finish in a tick, so overlap becomes the normal case, not the exception; and duplicate sends are the failure mode users notice.
- **Fix:** (a) claim in the database — `UPDATE schedules SET locked_until = now() + interval '…', locked_by = $worker WHERE id = $1 AND (locked_until IS NULL OR locked_until < now()) RETURNING id`, refuse with a `skipped` run row when it returns nothing; `failStaleRuns` already exists to release (`service.ts:266`). (b) split the two defaults: keep `dryRunDefault: true` for destructive handlers, set `false` for `comms-scheduled-scan`/`comms-digest-flush`, and make `notify` report the deprecation loudly (`scheduled` ⇒ a metric/log that the queue is parked). (c) validate the cron with the same parser BullMQ uses at write time.
- **OSS precedent:** Quartz/GitHub Actions both default to "skip if previous run still active" and expose the decision; Sidekiq's `Sidekiq::Cron` uses a Redis lock per job. Pattern: the schedule row is the lock, not just the log.
- **Effort / risk:** S / low; **Depends on:** none (independent of the notifications findings).
- **Do not:** enable everything by setting `dryRunDefault: false` for all definitions — the retention purge's dry-run default is correct.

### `SRV-CM-10` — credentials are resolved per send, uncached, and Vault errors look like "no secret"

- **Symptom:** Somebody with Vault BYOK can have their mail sent with the **platform** provider key after
  a transient Vault 403/500, because "absent" and "unreadable" are the same value; and every email
  costs 4–6 secret reads.
- **Evidence:** `resolveCommsCredentials` does `tenantSettings.get` + `store.getOrgSecret` + up to 3
  `getPlatformSecret` calls on **every** invocation ([`secrets/service.ts:174-219`](../../../packages/server/src/domains/secrets/service.ts:174)), and it is invoked per enqueue ([`outbound.ts:117`](../../../packages/server/src/domains/notifications/outbound.ts:117), `:174`) *and* per worker attempt ([`worker.ts:163`](../../../packages/server/src/domains/notifications/worker.ts:163)). There is no comms cache at all; the LLM cache is a process-local `Map` that is **off unless `SECRETS_LLM_CACHE_TTL_SEC` is set** ([`secrets/service.ts:18-29`](../../../packages/server/src/domains/secrets/service.ts:18)) and is invalidated only in the writing process ([`secrets/service.ts:241-243`](../../../packages/server/src/domains/secrets/service.ts:241)). Fail-open path: `if (!response || response.status === 404) return null; if (!response.ok) return null;` ([`adapters/vault.ts:53-54`](../../../packages/server/src/domains/secrets/adapters/vault.ts:53)) — a 403 and a 404 are indistinguishable, and the caller then falls through to the platform key.
- **Root cause:** the store port returns `T | null`, which cannot express "error"; and the resolver has no cache layer keyed by (org, kind, provider) with an invalidation channel, so the only way to stay correct is to re-read.
- **Impact now:** fail-open on Vault faults means the *wrong identity* sends mail (reputation and billing land on the platform) with no signal; and the missing cache is a latency/cost multiplier on the hottest path.
- **Impact at 10×:** 5 Vault round-trips per email at 10× send volume is the dominant cost of a send, and Vault becomes a hard dependency of the mail path.
- **Fix:** (a) make errors explicit — `getOrgSecret` returns `{ state: "found" | "absent" | "error", … }`; `resolveCommsCredentials` propagates `error` as `ServiceUnavailableError` (fail **closed** for BYOK orgs), and only `absent` falls through to the platform tier. (b) add a `CredentialCache` with a TTL and a Redis pub/sub invalidation on `putOrgSecret` (the pattern already exists in `sse-manager` for fan-out); cache key `(orgId, kind, provider)`, and make it shared across replicas.
- **OSS precedent:** Vault's own agent/cache tiers and AWS Secrets Manager's caching library both distinguish "not found" from "denied" and fail the caller on denial. Pattern: absence is a value, permission failure is an error.
- **Effort / risk:** S / low; **Depends on:** none.
- **Do not:** lengthen the TTL to hide the cost — that widens the stale-key window the current code already has.

### `SRV-CM-11` — 30 adapter files, 3 parallel registries, no provider descriptor

- **Symptom:** Adding a provider means editing 3–5 files with near-identical bodies; the six email
  senders repeat the same guard/from/validation prologue, and each of the seven webhook parsers
  re-invents verification.
- **Evidence (counted):** **30** non-test files / **2,530** lines under
  `domains/notifications/adapters/` (command: `Get-ChildItem -Recurse -File … -Filter *.ts | Where-Object
  Name -notmatch '\.test\.'`). Six email senders = **299** lines, each opening with the same three
  blocks — provider guard (`resend.ts:9-11`, `sendgrid.ts:9-13`, `mailgun.ts:9-11`, `postmark.ts:9-13`,
  `brevo.ts:9-11`, `ses.ts:10-12`) and the same `from`/validation pair (`resend.ts:13-20`,
  `mailgun.ts:21-28`, `ses.ts:18-25`, …). Six email webhook parsers = **578** lines with **seven**
  distinct verification idioms (Svix HMAC over `id.ts.body`, ECDSA, Mailgun HMAC over
  `timestamp+token`, header-token equality, header-secret equality, SNS signature URL fetch, Twilio
  HMAC-SHA1 over sorted params). **Three** parallel registries with the same `switch (provider)`
  shape: [`email/index.ts:18`](../../../packages/server/src/domains/notifications/adapters/email/index.ts:18),
  [`sms/index.ts:13`](../../../packages/server/src/domains/notifications/adapters/sms/index.ts:13),
  [`push/index.ts:23`](../../../packages/server/src/domains/notifications/adapters/push/index.ts:23).
- **Root cause:** there is a *send* port (`EmailSenderPort`, `SmsSenderPort`, `PushSenderPort`) but no shared provider **descriptor** carrying what every adapter needs (endpoint, auth scheme, body builder, webhook verifier, dedupe-key extractor, credential requirements). So each concern is re-derived per file, and the three registries cannot see each other.
- **Impact now:** the inconsistency in `SRV-CM-01`/`SRV-CM-04`/`SRV-CM-06` is a direct consequence — each file is a fresh decision. Test coverage follows the same pattern: `resend-webhook.test.ts` (60 lines) tests signature rejection, `sendgrid-webhook.test.ts` is **18 lines and one happy path**, and **`postmark-webhook.ts` (62 lines) has no test file**.
- **Impact at 10×:** the marginal cost of provider #10 is 5 edits and a fresh set of omissions.
- **Fix:** one `ProviderDescriptor` per provider in one file, and one generic adapter that consumes it: `{ name, channel, endpoint(credentials), auth(credentials), body(input), parseWebhook(raw, headers, secrets), webhookKey(event), requirements }`. `getEmailSender`/`getSmsSender`/`getPushSender` collapse into `getSender(channel, provider)`; the webhook registry reads `descriptor.parseWebhook`. Delete ~10 of the 30 files; keep provider-specific parsing (it is genuinely different) behind the descriptor's one required function.
- **OSS precedent:** Novu's provider directory is a table of handlers each implementing the same `sendMessage` + `parseWebhook` contract, registered once; the transport is generic. Transfers because the *shape* of provider difference here (endpoint/auth/body/verify) is exactly what a handler contract captures.
- **Effort / risk:** M / med; **Depends on:** `SRV-CM-01`, `SRV-CM-04`, `SRV-CM-06`.
- **Do not:** build a plugin registry with dynamic loading — a typed table is enough and stays reviewable.

### `SRV-CM-12` — the boundary record and the code disagree; `proxyProvider` is an unguarded passthrough

- **Symptom:** The written boundary says notifications must not contain provider HTTP, and that
  integrations owns provider configuration. The code has the opposite split, and the one place where
  integrations *does* own provider HTTP accepts a caller-chosen method, path, and headers.
- **Evidence:** (a) `notifications` holds **9** provider HTTP senders and **7** webhook parsers (30 files, §`SRV-CM-11`) — exactly the growth [DOMAIN-BOUNDARIES.md §1](../../2026-11-14/DOMAIN-BOUNDARIES.md) forbids ("`notifications` growing provider-specific HTTP calls instead of going through `integrations`' proxy"). (b) `notifications` reads `integrations`' document directly rather than through the integrations service: `settings?.integrations` cast in [`service.ts:226`](../../../packages/server/src/domains/notifications/service.ts:226), [`outbound.ts:55`](../../../packages/server/src/domains/notifications/outbound.ts:55), [`secrets/service.ts:83`](../../../packages/server/src/domains/secrets/service.ts:83) — three readers, one writer. (c) `integrations.proxyProvider` forwards caller-supplied `endpoint`, `method`, and `headers` to the tenant's OAuth connection with no allowlist ([`integrations/service.ts:367-396`](../../../packages/server/src/domains/integrations/service.ts:367), adapter at [`adapters/nango.ts:89-98`](../../../packages/server/src/domains/integrations/adapters/nango.ts:89)); the only current caller of the neighbouring `triggerOAuthAction` is the agent tool [`nango-trigger.ts:18`](../../../packages/server/src/domains/agent/mastra/tools/nango-trigger.ts:18), so LLM-chosen arguments reach tenant credentials. `proxyProvider` itself has **no** callers today (grep: declaration + port only) — a loaded, uncalled gun.
- **Root cause:** the boundary was written as prose, with no structural expression: nothing prevents a domain from importing another's document, and the "proxy" port was designed as a general escape hatch (arbitrary path) instead of a provider-operation port (named operations).
- **Impact now:** the domain that owns delivery also owns provider HTTP, so a new provider touches the delivery domain; and the escape hatch is one call away from an LLM-controlled SSRF into a merchant's provider account.
- **Impact at 10×:** provider count is the growth axis for integrations; as long as transport lives in `notifications`, every provider splits across two domains.
- **Fix:** make the documented split real in one direction only — `integrations` owns the **provider descriptor registry and transport** (`SRV-CM-11`'s descriptor table moves there, exposed as `ProviderTransportPort`), `notifications` keeps the *decision* (what to send) and consumes `transport.send(provider, message)`. Replace `proxyProvider` with named operations declared in the port (`createCheckoutSession`, `refundPayment`, …), or gate it behind an allowlist of `(integrationId, method, pathPrefix)` per integration. Rewrite DOMAIN-BOUNDARIES §1's prohibition to match whichever side wins, so the next feature has one answer.
- **OSS precedent:** Medusa v2 keeps provider integrations as modules with a declared service surface and cross-module work through workflows; the invariant is "a module never exports an arbitrary HTTP passthrough to another module". Transfers directly: the paste is the descriptor table and the named-operation port.
- **Effort / risk:** L / med-high (moves files across a domain boundary); **Depends on:** `SRV-CM-11`, `SRV-CM-08`.
- **Do not:** "move the adapters into `integrations`" without the descriptor table — that relocates 30 files and leaves the same per-file decisions.

## 4. What is already right (protect it)

- **The gate as a design** (`gate.ts`): policy decisions are *values* (`Deliverability`), not exceptions, and `GateReason` is a closed union. Keep this shape when consent moves to send-time (`SRV-CM-07`) — that finding is about *where*, not *what*.
- **Suppression ≠ consent** (`suppression.ts:11-16`, `unsubscribe.ts:1-8`): a marketing unsubscribe writes consent, not a channel-wide suppression, and the reasoning is written down. This is the single best-reasoned distinction in the area — do not collapse it during any refactor.
- **RFC 8058 handling**: per-recipient signed token with a 365-day TTL ([`unsubscribe-token.ts:48`](../../../packages/server/src/domains/notifications/unsubscribe-token.ts:48)), GET-asks/POST-acts ([`api.ts:238-247`](../../../packages/server/src/domains/notifications/api.ts:238)), and headers degrade to `List-Unsubscribe` without `-Post` when no token exists ([`marketing-compliance.ts:42-47`](../../../packages/server/src/domains/notifications/marketing-compliance.ts:42)). Do not "simplify" to one link.
- **Test-mode allowlist + `sandbox` flag**: the delivery carries `sandbox`, and `apply-event.ts:38` refuses to let a sandbox delivery poison the allowlist address. Preserve that condition through any state-machine rewrite.
- **Receipt claim** (`integrations/provider-event-receipts.ts:43-58`): `onConflictDoNothing` + `.returning()` is the correct atomic claim — the model to copy into delivery-event dedupe (`SRV-CM-04`) and outbound webhooks ([`webhooks/adapters/postgres.ts:209`](../../../packages/server/src/domains/webhooks/adapters/postgres.ts:209), already correct).
- **Two lanes by purpose** (`queue.ts:22-24`) and the job carrying an id, not a body (`queue.ts:17-20`): keep both; they are prerequisites for the per-tenant isolation work.
- **Outbound webhook signing** (`shared/webhook-signing.ts`): Standard Webhooks v1, replay tolerance, and the same helper used by the extension dispatcher — one signing implementation, not two.
- **Dry-run default for destructive schedules** (`schedules/definitions.ts:17-20`): correct for retention purges; `SRV-CM-09` asks only that the comms schedules be exempted.
- **`provider-events.ts` is genuinely provider-agnostic** ("no per-provider mappers … this file must stay provider-agnostic") — the one place the boundary rule is enforced in a comment that matches the code.

## 5. Enforcement (make it stay fixed)

1. **Provider conformance suite** — `packages/server/src/domains/notifications/adapters/webhooks/provider-conformance.test.ts`.
   A table-driven test over `listCommsWebhookAdapters()` (which is already exported for this purpose,
   `registry.ts:26`) that every adapter must pass:
   - rejects a request with the provider's secret **unset** (`parse` ⇒ not-ok, never a delivered event) — fails today for sendgrid/mailgun/postmark/brevo;
   - rejects a tampered body with a valid-looking header set;
   - accepts a correctly signed request;
   - returns **one** normalized event per distinct occurrence for a two-occurrence body (batch providers) — fails today for sendgrid;
   - returns distinct `providerEventKey` for two opens of the same message — fails today for ses/postmark;
   - a webhook for an unknown `providerMessageId` is reported `unmatched` (not `matched:false`/200) so the route can retry — fails today.
   Adding a provider without a passing row in this table becomes impossible; the table is the port contract.
2. **Single-writer lint** — `packages/server/src/domains/notifications/delivery-state.single-writer.test.ts`: assert that no file outside `delivery-state.ts` contains `status: "queued"|"sent"|"delivered"|"failed"|"bounced"` or calls `storage.updateDelivery` (read the source tree with `fs` + regex, the pattern already used by contract tests in this repo). Fails on the current 10 writers, passes after `SRV-CM-02`.
3. **Webhook dedupe under concurrency** — extend `provider-event-receipts.test.ts` with `Promise.all` of two `claim()` calls for the same event ⇒ exactly one `"claimed"`; the same test against `insertDeliveryEvent` with `Promise.all` ⇒ one duplicate error, currently a thrown unique-violation (assert it returns `{ duplicate: true }` after the fix).
4. **Queue isolation test** — `domains/notifications/queue-isolation.test.ts`: with two tenants enqueued, tenant A's 500-recipient broadcast in flight, tenant B's transactional send must complete within N seconds. Today both lanes are shared FIFO across tenants (`queue.ts:26-28`), so this test fails as soon as per-tenant ordering is not provided; it is the regression guard for any future per-tenant queue/priority work.
5. **Consent-at-send test** — `domains/notifications/worker-consent.test.ts`: enqueue a delivery, then suppress the address, then run the worker ⇒ provider fetch is never called and the delivery ends `cancelled`. Today the worker never consults the gate (`worker.ts:98-205`), so this test documents `SRV-CM-07` as executable, not prose.
6. **Config round-trip test** — in `integrations/service.test.ts`: write `gateMode`, `providers`, and one `triggers` entry, then `PUT /comms` with only a provider change, and assert all three survive and are readable through the typed port. Fails today by construction (`integrations/service.ts:153-162`).

## 6. Not verified

| Claim | Why it is unproven | One-step check |
|---|---|---|
| A stalled job actually produces a duplicate real email | Reasoned from BullMQ's documented `lockDuration` 30 s / `maxStalledCount` 1 defaults plus the absence of timeouts; no stall was induced | Run one send against a black-holed endpoint with `attempts: 2` and count provider-side requests |
| `comms-scheduled-scan` exceeds 60 s at realistic volume | Sequential loop over 50 rows with 4–6 I/O round-trips each; no timing measured | `console.time` around the handler in a staging run with 50 real rows |
| Twilio signature verification works behind the deployment's proxy | `webhookUrl: c.req.url` (`routes/webhooks.ts:36`) is the URL the app sees, which differs from the provider's if TLS/proxy rewriting occurs; not exercised | POST a Twilio-shaped request through the real ingress with `X-Forwarded-*` and assert `201/200` |
| `integrations.proxyProvider` is reachable from an untrusted path | No caller found in this checkout (grep: port + implementation only), so the SSRF concern is latent | `grep -rn "proxyProvider(" packages --include=*.ts` in any downstream branch |
| Postmark/SES dedupe collisions have actually dropped events | The key formula collapses occurrences by construction; no event volume was observed | Count distinct `comms_delivery_events` per `provider_message_id` for an active Postmark tenant vs the provider's own event count |
| Vault 403→platform-key fallback has fired in a real deployment | Read from the code path (`vault.ts:53-54` returns null on any non-ok); no incident data available | Set `VAULT_TOKEN` to a policy-denied token and send one email as a BYOK tenant; observe which key the provider logs |
| `broadcast()`'s synchronous path returns an id that `getBroadcastStatus` cannot resolve | Read: `crypto.randomUUID()` at `service.ts:643` with no row created, and `getBroadcastStatus` only reads `deps.broadcasts.get` (`:690`); the 404 was not exercised | Call `POST /broadcast` for a ≤200-recipient audience, then `GET /broadcasts/:id` |
