# RFC — COMMS-002: channels (push first)

**Status:** **Implemented — 002a and 002b** (device registry, push preference, FCM, APNs, per-channel content)
**Date:** 2026-11-24
**Baseline:** `c4087f5` (RFC-001 closed)
**Part of:** [RFC-COMMS-000](RFC-COMMS-000-PROGRAM.md)
**Depends on:** [RFC-COMMS-001](RFC-COMMS-001-FOUNDATION.md) — contact, gate, lanes, admission
**Unblocks:** the mobile app ([NEXT-LAYER](NEXT-LAYER.md)), branded apps, any "notify me on my phone" promise

---

## 1. The decision

Add **push** as a first-class channel, and make content **per-channel** instead of reusing the email
body everywhere. Everything else in this RFC follows from those two.

One scope cut, stated up front: **platform push credentials, not per-tenant keys.** `APNS_*` and
`FCM_SERVICE_ACCOUNT_JSON` come from the environment for the single-app model (path A). Per-tenant
credentials belong to the branded-app service, and are already listed as a risk in RFC-001 §10.

---

## 2. Why now, and what it is not

Push is the only channel in the field comparison we lack that changes a product promise: the mobile
app cannot exist without it, and "notify me on my phone" is what a member of a club or a customer of
a creator actually asks for.

It is **not** a rewrite of the send path. RFC-001 built the hard parts this needs:

| Already there | Reused by push |
|---|---|
| one gate, per channel | the `push` purpose/consent/suppression check |
| two lanes + admission | push rides the `tx` lane; a push broadcast is a `bulk` job |
| delivery rows, retries, provider errors | one row per device, same retry policy |
| failover + breaker | email only for now; push has one provider per platform |
| observe mode | a push send is recorded like any other |

---

## 3. Scope

| In | Out (and where) |
|---|---|
| `comms_device_tokens` (org, user, platform, token, lastSeen) | per-tenant APNs/FCM keys (branded apps, 005+) |
| registration endpoints + pruning on `410 Gone` | in-app banners/guides (004) |
| `push` in the preference model | chat adapters (later) |
| APNs (iOS) and FCM (Android/web) senders | web push/VAPID (same port, later) |
| per-channel content map (email / sms / in_app / push) | a visual template editor |
| deep links + notification payload fields | scheduling (003) |
| `notify()` fan-out to every device of a user | delivery analytics rollups |

---

## 4. Device tokens

```sql
comms_device_tokens
  id, org_id, user_id, platform ('ios'|'android'|'web'),
  token, last_seen_at, created_at
unique (org_id, token)                  -- one row per device, whichever user claims it
index  (org_id, user_id)                -- the notify fan-out query
```

- **Registration is idempotent**: the same token re-registered updates `last_seen_at` and the user
  (a device can change hands — logout/login on a shared phone).
- **A token is an address, not an identity.** The gate treats it like an email address: suppression
  rows use `channel='push'`, `address=<token>`. A `410 Gone` (APNs) / `UNREGISTERED` (FCM) prunes
  the token **and** writes a suppression, so a dead device is not retried forever.
- **No token in the browser bundle** except the one the device holds. FCM web tokens are addressed
  the same way.

---

## 5. Content: one trigger, four bodies

Today `notify()` renders a `notification_email` document and reuses its text for SMS and in-app
([RFC-001 §3.2a](RFC-COMMS-001-FOUNDATION.md)). Push makes that untenable — a push has a title, a
short body and a deep link, and a 900-character email body is not a notification.

**The template document gains an optional `channels` map:**

```json
{
  "template_key": "order-shipped",
  "subject": "Your order is on its way",
  "spec": { "...": "email tree, unchanged" },
  "channels": {
    "sms":     { "body": "Order {{orderRef}} shipped: {{trackingUrl}}" },
    "in_app":  { "title": "Order shipped", "body": "Track your order", "deepLink": "/orders/{{orderRef}}" },
    "push":    { "title": "On its way", "body": "Order {{orderRef}}", "deepLink": "/orders/{{orderRef}}" }
  }
}
```

Rules:

1. **Absent map = current behaviour.** Every existing template keeps working, unchanged.
2. `sms` has a **hard limit** (default 320 chars): rendering truncates at a word boundary and logs a
   warning; a template that would exceed it is a content bug, not a send failure.
3. `deepLink` is a **path**, validated to start with `/` — the app resolves it against its own base,
   the platform never emits absolute URLs into a notification.
4. Variables use the same `{{var}}` set as email; no second template language.

---

## 6. The send path for push

```
notify(orgId, { trigger, userId, variables })      purpose = template.category
  ├─ gate(channel='push', address=<per token>)      consent + suppression, exactly as email
  ├─ for each device token of the user
  │    └─ delivery row (channel='push', to_address=<token>, body_text=<json payload>)
  ├─ lane: transactional/service → tx, marketing → bulk
  └─ worker: FCM or APNs by platform → 200 ok | 410/UNREGISTERED prune | 5xx retry
```

**One delivery row per device**, not per user: a user with a phone and a tablet gets two rows, and
"delivered to 2 of 3 devices" is answerable.

`in_app` continues to use the inbox table (no device), and `email`/`sms` are unchanged.

---

## 7. Providers

| Platform | Adapter | Credentials | Notable behaviour |
|---|---|---|---|
| iOS | APNs HTTP/2 (`node:http2`) | `APNS_KEY_P8`, `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_BUNDLE_ID` | JWT ES256 cached ≤ 50 min; `apns-topic` = bundle id; 410 → prune |
| Android + web | FCM HTTP v1 (`fetch`) | `FCM_SERVICE_ACCOUNT_JSON` (project id, client email, private key) | OAuth2 RS256 → access token cached ~50 min; `UNREGISTERED` → prune |

**No provider here supports failover** — there is one transport per platform. That is honest and
different from email: the fallback for a failed push is the `in_app` message and the email, which the
same trigger already sends if its channel list says so.

If credentials are absent, the `push` channel is **skipped** with reason `no_credentials` — not an
error. A tenant without a mobile app should not see failed deliveries.

---

## 8. Acceptance (operator-level)

1. A device registers; the token appears nowhere in the admin UI except as a **count** on the person.
2. A transactional trigger sends a push; the delivery row shows `push` and the provider message id.
3. A user with push disabled in preferences receives the in-app message and no push.
4. An uninstalled app (410) prunes the token; the next trigger does not attempt it; the person is not
   marked suppressed for email.
5. A marketing trigger in observe mode records `would_skip` for a suppressed token and sends nothing
   from the bulk lane.
6. A template **without** a `channels` map behaves exactly as before (regression).
7. A `channels.push.deepLink` that does not start with `/` is rejected at publish, not at send.

---

## 9. Effort

| Piece | Days |
|---|---|
| device tokens: schema, storage, registration routes, pruning | 2 |
| `push` in the preference model + gate wiring | 0.5 |
| per-channel render map + validation + SMS limit | 1.5 |
| FCM adapter (OAuth2, send, error mapping) | 2 |
| APNs adapter (ES256 JWT, HTTP/2, error mapping) | 2 |
| `notify()` push fan-out + worker branch | 1.5 |
| tests (adapters with stubbed transport, fan-out, preferences, pruning) | 2 |
| **Total** | **≈ 11.5 days** |

Split across two commits: **002a** device registry + preference + fan-out + FCM; **002b** APNs +
per-channel content. iOS can follow Android without blocking the app shell.

---

## 10. Risks

| Risk | Mitigation |
|---|---|
| APNs requires HTTP/2; `fetch` is HTTP/1.1 | use `node:http2` directly; isolate it behind the port so tests never open a socket |
| FCM service-account key handling | read from env only, never log; token cached in memory, refreshed on 401 |
| Token churn from reinstalls | upsert on (org, token) + prune on 410/UNREGISTERED; a stale token costs one failed attempt |
| Push payload size (4 KB APNs / 4 KB FCM) | truncate body to 240 chars; deep link and ids go in `data`, never the body |
| Sending to a device that changed hands | re-registration rebinds the token to the new user; the old user's next send prunes it |
| Platform credentials leak into a tenant bundle | credentials never leave the server; the app only holds its own device token |

---

## 11. Open questions

1. **Web push** — FCM web tokens are addressable today; do we ship VAPID later or fold it into FCM?
   (Recommendation: fold into FCM; VAPID only if a tenant needs Safari without an app.)
2. **Per-device preferences** — one toggle for "push", or per-category? (Recommendation: one toggle,
   same as SMS; per-category push is a 003+ concern.)
3. **Token retention** — how long after `last_seen_at` do we delete an unused token?
   (Recommendation: 180 days, a scheduled job in 004.)
4. **APNs environment** — sandbox vs production per tenant? (Recommendation: `APNS_ENV` env var; the
   sandbox is for the app's TestFlight builds, not per tenant.)

---

## 12. Sources

- APNs provider API: JWT-based auth, HTTP/2, `apns-topic`, `410 Gone` — Apple Developer documentation.
- FCM HTTP v1: OAuth2 service account, `UNREGISTERED` error — Firebase documentation.
- Internal: [RFC-COMMS-000](RFC-COMMS-000-PROGRAM.md) · [RFC-COMMS-001](RFC-COMMS-001-FOUNDATION.md) ·
  [NEXT-LAYER](NEXT-LAYER.md) · [RFC-COMMUNICATION-LAYER](RFC-COMMUNICATION-LAYER.md) §4.2
