# walk-d — re-walk on merged `main` (ffc885e9 = e205faef + L46/L49): W3 editor half, W1 collab, W9 settlement, G3 signup

**Lane:** walk-d (re-walk; **read-only on product code** — no file in `packages/**` or `apps/**` was changed, nothing committed)
**SHA under test:** `ffc885e959222d4d4f159c327597155ca03687a8` (`main`), i.e. merged `e205faef` + `1a20f31d` (L45) +
`a9b1c8a7` (L46) + `ffc885e9`/`a9148bab` (L49). Working tree clean apart from two pre-existing untracked docs.
**Date:** 2026-12-09 (America/New_York). Timestamps below are UTC.
**Stack (UP):** API `127.0.0.1:3100`, edge `127.0.0.1:8787`, client `http://yogastore.localhost:5173`,
Postgres `:30432` (db `app`, user `noname`/`noname_dev`), S3 `127.0.0.1:30900`, Nango `127.0.0.1:30003`,
Redis/Dragonfly in cluster. Tenant `yogastore.localhost`, admin `admin@zitadel.localhost`, publishable key
`pk_test_cG_enb68_h990j5P3RK9oDTbOYOlxbmf`.

## Verdict table

| # | Walk | Result | One-line evidence |
|---|---|---|---|
| W3-a | editor: describe → template → **Save draft** | **PASS** | `/admin/forms` → Describe it → 9 templates → "Contact request" → editor on `58d6f30f-…`; **Save draft → `PUT /api/forms/58d6f30f-…` 200** (was `PUT /api/forms/` 404), notice **"Draft saved."** |
| W3-b | editor **Publish** | **PASS** | **`PUT /api/forms/58d6f30f-…` 200 then `POST /api/forms/58d6f30f-…/publish` 200**, notice "Published. New submissions are checked against this revision."; `status=published revision=1` |
| W3-c | submit at `/f/<slug>` | **PASS** | `/f/contact-request` → Send → page **"Thanks — we have your answer."**; row `1989ec2a-…` `form_version=1 status=submitted` |
| W3-d | retention panel seeds / disabled / PATCH / re-seeds | **PASS** | stored 120 → box **"120"**, **Save disabled**; new value → **`PATCH …/settings` 200 `{"retentionDays":60,"baseHash":"382bbd71…201b"}`**, panel **"60 days"**, box **"60"**, Save disabled again; DB `settings.retentionDays=60` |
| W1 | collab: two tabs, reorder + cross-column, 15 s stable | **PASS** | reorder in B appeared **once** in A at `07:27:52.322Z`; cross-column move appeared **once** at `07:29:19.318Z`; A recorded **no change for 72 s** (last change → read `07:30:31.729Z`), 6 unique ids, no console errors, `/health` 200 (API+edge), **no `55P03`/`lock_timeout`** in the API log |
| W9 | payment form → guest submit → signed Nango settlement | **PASS (with DEF-WD-1)** | `POST /api/forms` with `payment.price{amountMinor:2500,currency:USD}` → **201** (was 400); publish 200; guest submit → `payment.checkoutId=cs_test_a0J3…`; signed webhook 200 → row **`status=paid, payment_state=paid, paid_at=2026-12-09 07:16:22.087`**; Redis fan-out captured **`forms.payment_settled`** and **`commerce.checkout.paid`**, `amount 2500 usd`; receipts end **failed** `AggregateInstance not found: <submissionId>` → DEF-WD-1 |
| G3 | signup through the edge → verify → ready, all five steps | **PASS** | `POST /api/signup` (Host `platform.localhost`) **202** `{"status":"pending_email"}` twice; link from API log; verify **200** `provisioning`; status **first poll `ready`**, steps `directory, identity, eval_account, layouts, invite` **all `done`**; DB `tenant_directory.org 403166008212193470 provisioning_state=ready` + `tenant_provisioning.state=ready` with `invite.status=done` |

No step failed. One defect (DEF-WD-1, P2, evidence pollution only) and one observation (OBS-WD-2, client-only
duplicate layer rows under rapid drags) are recorded below.

---

## Method and environment changes (read this before re-running)

- **Auth** (browser + `curl`): `POST http://127.0.0.1:8787/api/auth/yogastore/login` with
  `{email:"admin@zitadel.localhost", password:"NonameAdmin1!", codeVerifier:<64 alnum>, clientId:"399159788279169070",
  redirectUri:"http://localhost:5173/auth/callback"}` and `Host: yogastore.localhost` → **200**, `data.accessToken`
  (1536 chars) → `sessionStorage['noname:access_token']` in the page / `.dsh/scratch/wd-token.txt` for `curl`.
  The API refuses direct-origin auth (`Request must come through edge worker`) — always go through `:8787`.
- **API restart for a readable log.** The running API's stdout was not a file, so the log channel needed for G3 and for
  the W1 `55P03` check was not inspectable. The API was restarted once at ~07:12Z with
  `$env:SIGNUP_VERIFICATION_LINK_LOG='1'; node scripts/dev.mjs --only api --timeout 300 *> .dsh/scratch/wd-api.log`
  (background job). `SIGNUP_VERIFICATION_LINK_LOG=1` is in `.env` and was passed explicitly. The **edge was left
  untouched**; the restart is why the log below starts at ~07:12Z. The API was up in 32.6 s
  (`Server running at http://localhost:3100`).
- **S3 port-forward re-established**: `kubectl -n noname port-forward svc/s3 30900:9000` (background job) — the
  forward had died with the walk-b `rollout restart deploy/s3`; `http://127.0.0.1:30900/` → **200** after re-forward.
- **Browser lease:** DSH sidebar browser, **one tab** at `/login` when this lane started; **two tabs** during W1 (the
  second closed immediately after); handed back as **one tab at `http://yogastore.localhost:5173/login`**,
  `sessionStorage['noname:access_token']` removed (signed out). Nothing left in edit mode.
- **Request capture in the browser** was done by wrapping `window.fetch` in the page (`window.__wdNet`:
  method/url/status/request body; `window.__wdBodies`: response text). The wrapper is lost on a page reload, which is
  called out wherever a reload happened.

---

## W3 — editor half (DEF-WB-2 fix from L49) — PASS

### 1. Describe → starter template → editor opens

`/admin/forms` → **Describe it** → the AI view showed **9 starter cards** (Workshop signup, Event RSVP, Contact request,
Class booking, Waitlist, Newsletter signup, Feedback, Application, Order enquiry), each with "Use this template" and no
Apply affordance. Clicked **Use this template** on **Contact request** (the 3rd of 9; the first two slugs,
`workshop-signup`/`event-rsvp`, are already taken by earlier walks):

```
POST /api/forms  → 201
request body: {"title":"Contact request","description":"Ask us anything; we will reply by email.","fields":[
  {"key":"full_name","type":"text","label":"Full name","required":true},
  {"key":"email","type":"email","label":"Email","required":true},
  {"key":"company","type":"text","label":"Company"},
  {"key":"message","type":"longText","label":"How can we help?","required":true,"constraints":{"rows":4}},
  {"key":"consent","type":"consent","label":"I agree to be contacted by email about my request.",
   "consent":{"purpose":"enquiry","version":"v1"}}]}
```

The normal editor opened on **`58d6f30f-87f1-49bf-a46a-d66b1dc64df6`**, slug **`contact-request`** (server-derived),
title/description + the template's 5 fields, actions **Save draft / Publish / Logic / Regenerate**.

### 2. Save draft → `PUT /api/forms/<id>` 200 (the DEF-WB-2 acceptance)

Click **Save draft** → captured in the page:

```
PUT /api/forms/58d6f30f-87f1-49bf-a46a-d66b1dc64df6   → 200
  (request body is the definition without the id; the action destructures the id into the path —
   forms-admin.ts:444-460; the body id and the path id arrive in one object from saveBody, logic-model.ts:607-610)
GET /api/forms                                        → 200   (list reload)
notice: "Draft saved."
```

Previously this was `PUT /api/forms/` (empty segment) → **404**. The id is now in the path; no request reaches
`/api/forms/` in this walk. **DEF-WB-2 is fixed.**

### 3. Publish → save `PUT` + `POST …/publish`, both 200

Click **Publish** in the editor (not the list row):

```
PUT  /api/forms/58d6f30f-87f1-49bf-a46a-d66b1dc64df6          → 200   (save-first)
POST /api/forms/58d6f30f-87f1-49bf-a46a-d66b1dc64df6/publish  → 200   (publish)
notice: "Published. New submissions are checked against this revision."
GET  /api/forms/58d6f30f-… → status "published", revision 1, updatedAt 2026-12-09T07:24:33.675Z
```

Previously Publish issued **no request at all** (DEF-WB-3's silent `return`). **Fixed.**

### 4. Submit at `/f/<slug>`

Navigated the same (single) tab to `http://yogastore.localhost:5173/f/contact-request`; the public page rendered 5
fields + honeypot + **Send**. Filled Full name / Email / Company / message, ticked the consent checkbox, clicked
**Send** → the page body became exactly **`Thanks — we have your answer.`**

```
form_submissions: 1989ec2a-1c6a-4b21-9b2e-021c5306f6f4 | submitted | form_version 1 | 2026-12-09 07:25:05.107
```

### 5. Retention panel (DEF-WB-1 fix from L49)

Form **`d77d201a-6156-4c09-9765-43561d7334d0`** (`wd-w3-retention-1796800847`, stored `settings.retentionDays=120`,
published rev 1). Opened its **Submissions** panel:

```
panel: "Completed retention 120 days"
input "Keep responses for (days)": value "120"   (seeded — previously empty)
"Save retention" disabled: true                  (previously enabled on an untouched box)
```

Changed the box to **45** (first probe) → Save enabled → click → Save disabled again and the box re-seeded to
**"45"**; a resource-timing entry shows `PATCH /api/forms/d77d201a…/settings` (this first save was made before the
fetch wrapper was re-installed, so its body/status were not captured — the 45 save is evidenced by the panel and the
resource entry only).

Repeated the step with the wrapper installed, new value **60**:

```
PATCH /api/forms/d77d201a-6156-4c09-9765-43561d7334d0/settings → 200
request body: {"retentionDays":60,"baseHash":"382bbd7169173e7464207c7d0433f5c7d2ae4a6a8f091e0a315645ca5d4b201b"}
panel after: "Completed retention 60 days"; input re-seeded "60"; "Save retention" disabled again
DB documents.data.settings = {"retentionDays": 60}; GET /api/forms/…/definition.settings = {"retentionDays":60}
```

Both DEF-WB-1 symptoms are gone: the stored window reaches the box, an untouched Save is disabled, and a save sends
`{retentionDays, baseHash}`. (The box was set through the DOM's native value setter + `input` event because the
tool-level typing path appended to the seeded value in this webview; the change is the product's normal
`onChange` → state → PATCH path.)

---

## W1 — collab (L46) — PASS

**Setup.** Tab A already on `http://yogastore.localhost:5173/?edit=true`: a 250 ms recorder sampled the layer tree
(`.layer-tree-row` order, element ids) plus `window.error`/`unhandledrejection`/`console.error`. Tab B was opened at
`/login`, signed in with the same in-page login fetch, then navigated to `/?edit=true`. Both tabs showed
**"Editing alone"** (a same-account second tab is deliberately not a remote peer — not a collab failure).
Layer tree at start, both tabs: `main(header, promo, intro, actions(cta))` →
`main@0,header@1,promo@1,intro@1,actions@1,cta@2`.

**Drags.** The DSH tool API cannot produce a native HTML5 drag, so the drags were synthetic `DragEvent`s with a shared
`DataTransfer`, exactly as walk-a did: `dragstart` on the row's `.layer-tree-drag-handle` (the product's handler calls
`setData("application/x-noname-layer-id", id)`), then `dragover` + `drop` on the target row at its real client
coordinates (fraction of the row height decides before/inside/after via `resolveLayerDrop`,
`LayerTreePanel.tsx:57-85`), then `dragend`. **All drags were performed in tab B.**

| Step | Tab B request/result | Tab A (recorder) |
|---|---|---|
| start | — | `07:27:13.369Z  main@0,header@1,promo@1,intro@1,actions@1,cta@2` |
| **reorder**: `promo` → before `header` (`frac 0.25`) | `drag promo->header`; tree `main,promo,header,intro,actions,cta` | `07:27:52.322Z  main,promo,header,intro,actions,cta` — **appeared in A, exactly once** |
| **cross-column move**: `intro` → inside `actions` (`frac 0.5` = middle third) | tree `main,promo,header,actions,cta,intro`, `intro` depth 2 (child of `actions`) | `07:29:19.318Z  main,promo,header,actions,cta,intro` — **appeared in A, exactly once** |
| 15 s hold | B re-read after 16 s: `main,promo,header,actions,cta,intro` (unchanged) | last change `07:29:19.318Z`, read at `07:30:31.729Z` → **72 s with no further change**, tree identical |

- **Duplicates:** every sample in A contains each of the 6 ids exactly once; no oscillation (the log has exactly the
  three states above: initial, reorder, cross-column).
- **Console errors in the two-tab window:** A's `errs` array was **empty** at `07:30:31.729Z` (B was already closed;
  its own error list was empty when closed).
- **Afterwards:** `GET http://127.0.0.1:3100/health` → **200**, `http://127.0.0.1:8787/health` → **200**.
- **Lock errors:** `Select-String .dsh/scratch/wd-api.log -Pattern '55P03|lock_timeout|lock timeout|collab'` → only the
  boot line `[redis-fanout:collab-relay] connections ready`; **no `55P03`, no lock timeout**. The collab persist path
  wrote `collab_automerge_chunks` as late as `07:30:45.178` (414 rows), i.e. persistence ran during the walk.

**Verdict: PASS.** Reorder and cross-column both appear once in the other tab and stay put (72 s observation), which
is exactly the acceptance walk-a failed before L46.

> Cleanup note: after the acceptance window, restoring the layout with four rapid synthetic drags in one tab produced a
> client-side duplicate-row state — see **OBS-WD-2**. The persisted document stayed correct and a reload rendered the
> original 6-element tree; that happened outside the two-tab assertion window and does not change the W1 result.

---

## W9 — settlement half (L45) — PASS (with DEF-WD-1)

### 1. A payment form is authorable now (previously 400)

```
POST /api/forms (Host yogastore.localhost, bearer) → 201
{"title":"W9 settlement walk","slug":"wd-w9-settle-1796800479",
 "fields":[{"key":"full_name","type":"text","label":"Full name","required":true},
           {"key":"deposit","type":"payment","label":"Deposit due today",
            "price":{"amountMinor":2500,"currency":"USD"}}]}
→ id eef693c0-2169-4863-93e6-d4ebf1040359, draft rev 0, deposit.price preserved in the definition
```

`POST …/publish` on that body was **400** `a published form needs an email or phone field`; added
`{"key":"email","type":"email","required":true}` with `PUT /api/forms/eef693c0…` **200**, then
`POST /api/forms/eef693c0…/publish` → **200**, `status=published revision=1`. The point of the step — a `payment` field
with a pinned `price` survives create/update/publish — holds; walk-c's D-01/L45 400 is gone.

### 2. Guest submit → a real Stripe test checkout id

```
POST /api/capabilities/forms.submit
  Host: yogastore.localhost · x-publishable-key: pk_test_cG_enb68_h990j5P3RK9oDTbOYOlxbmf
  Idempotency-Key: <uuid>
  {"input":{"formId":"eef693c0-2169-4863-93e6-d4ebf1040359","formVersion":1,
            "answers":{"full_name":"Walk D Guest","email":"walk-d-guest@noname.test"},
            "control":{"honeypot":"","elapsedMs":12000,"clientKey":"<uuid>"},
            "meta":{"page":"/f/wd-w9-settle-1796800479"}}}
→ 200 {"submissionId":"18ae8044-9040-4fdf-a4aa-0f0c5fe1437f","status":"awaiting_payment",
       "payment":{"provider":"stripe",
                  "checkoutId":"cs_test_a0J3CAOu7soKQY5T4ZzOTX0hb1ZGOxPSyN8dlmoUrT9tjSCYSHGKg0TvxZ",
                  "amountMinor":2500,"currency":"USD",
                  "redirectUrl":"https://checkout.stripe.com/g/pay/cs_test_a0J3…"}}
```

A second guest submit (`dd206de6-5c67-4b1b-9ef0-b8317f513f0f`, `cs_test_a0CJcfODh0G2Bx4gvDjm1RuURaBP86BOyVyWbMEJEV43MBmj9s40TBJ2oT`)
was made to capture the event on the bus (below). Both went through the real checkout adapter
(`forms/adapters/integration-checkout.ts` → Nango → Stripe test), because the tenant has a connected Stripe binding.

### 3. Signed Nango `checkout.session.completed`

Body built with `.dsh/scratch/gen-event.mjs` (same helper walk-c/A5 used) so the signature covers the exact bytes;
signed with `NANGO_WEBHOOK_SIGNING_KEY` from `.env` (64-char key):

```
{"type":"forward","connectionId":"yogastore-stripe-test","providerConfigKey":"stripe",
 "providerEventId":"cc5f238a-08f3-42a8-bca9-e9994ca57eb9",
 "payload":{"type":"checkout.session.completed","data":{"object":{
   "id":"cs_test_a0J3CAOu7soKQY5T4ZzOTX0hb1ZGOxPSyN8dlmoUrT9tjSCYSHGKg0TvxZ",
   "payment_status":"paid","amount_total":2500,"currency":"usd",
   "client_reference_id":"18ae8044-9040-4fdf-a4aa-0f0c5fe1437f",
   "metadata":{"aggregateInstanceId":"18ae8044-9040-4fdf-a4aa-0f0c5fe1437f",
               "aggregateEvent":"PAYMENT_SUCCEEDED",
               "aggregateParams":{"amount":2500,"currency":"usd","paymentRef":"pi_wd_w9_probe"}}}}}}

POST http://127.0.0.1:8787/api/integrations/nango/incoming
  Host: yogastore.localhost
  x-nango-hmac-sha256: <HMAC-SHA256(key, raw body) hex>
→ 200 {"data":{"received":true}}
```

(Signature rejection was already proven in walk-c: same body with no signature → 401 `Invalid webhook signature`.)

### 4. Settled row

```
form_submissions 18ae8044-9040-4fdf-a4aa-0f0c5fe1437f
  status               = paid
  payment_state        = paid
  paid_at              = 2026-12-09 07:16:22.087+00
  payment_provider     = stripe
  payment_checkout_id  = cs_test_a0J3CAOu7soKQY5T4ZzOTX0hb1ZGOxPSyN8dlmoUrT9tjSCYSHGKg0TvxZ
  payment_amount_minor = 2500
  payment_currency     = USD
  answers.deposit      = {"state":"paid","currency":"USD","provider":"stripe",
                          "checkoutId":"cs_test_a0J3…","amountMinor":2500}   ← the stored answer was patched too
```

Third submission (event capture): `dd206de6-…` → `paid`, `payment_state=paid`, `paid_at=2026-12-09 07:20:21.582`.

### 5. `forms.payment_settled` — captured off the event bus

The platform's domain-event bus is in-process + Redis fan-out and keeps no durable event log
(`eventBus.publish` → `dispatchLocal` + `redis-fanout.publish`, `packages/server/src/kernel/runtime/event-bus.ts:73-78`;
`outbox_events` only carries webhook topics, no `forms.payment_settled` row exists or should). So the event was observed
on the wire: a `redis-cli PSUBSCRIBE 'noname:event-bus'` against the cluster's Dragonfly during the third delivery
captured, verbatim:

```json
{"event":"commerce.checkout.paid","payload":{"orgId":"398655937176469540",
  "checkoutId":"cs_test_a0CJcfODh0G2Bx4gvDjm1RuURaBP86BOyVyWbMEJEV43MBmj9s40TBJ2oT",
  "provider":"stripe","amountMinor":2500,"currency":"usd","paidAt":"2026-12-09T07:20:21.582Z"},"origin":"aa50c2d2-…"}
{"event":"forms.payment_settled","payload":{"orgId":"398655937176469540",
  "formId":"eef693c0-2169-4863-93e6-d4ebf1040359",
  "submissionId":"dd206de6-5c67-4b1b-9ef0-b8317f513f0f",
  "checkoutId":"cs_test_a0CJ…","provider":"stripe","state":"paid"},"origin":"aa50c2d2-…"}
```

`forms.payment_settled` appeared **exactly once** for the delivery; `commerce.checkout.paid` appeared **4×** for the
same checkout within ~7 s — see DEF-WD-1.

**Verdict: PASS** — previous entry point (authoring a payment form) now works, a guest submission creates a real
checkout reference, a correctly signed provider event settles the row (`paid` + `paid_at` + `payment_state=paid` +
answer patch) and the settlement event is published. The residual receipt defect below does not affect the money state.

---

## G3 — self-serve signup re-walk — PASS (the L35 `invite` line holds on this SHA)

```
POST http://127.0.0.1:8787/api/signup      Host: platform.localhost
  {"email":"walkd-1796801651@noname.test","slug":"walkd-1796801651"}
→ 202 {"data":{"status":"pending_email"}}          (constant body)
→ 202 {"data":{"status":"pending_email"}}          (same request again — enumeration defence)
```

Verification link, from the API log (`.dsh/scratch/wd-api.log`, `SIGNUP_VERIFICATION_LINK_LOG=1` set on the restart):

```
[signup] signup.verification_link {
  url: 'http://platform.localhost:5173/signup?token=c-qAakTKiHe896ndcXFPjg36hZMGSsOEoqDF66YqCcE'
}
[signup] signup.verification_mail { signupId: 'eb293a7c-eb68-40ed-bd3c-8f18ed1d4000', delivered: true }
```

```
POST /api/signup/verify  {"token":"c-qAakTKiHe896ndcXFPjg36hZMGSsOEoqDF66YqCcE"}
→ 200 {"status":"provisioning","slug":"walkd-1796801651",
       "statusToken":"j7ot3xF77G-d3_BlqC0qDekQ47YGQkeybC7sAYrfrSM",
       "loginUrl":"http://walkd-1796801651.localhost:5173/login"}

GET /api/signup/status?token=… → 200 on the FIRST poll:
  {"status":"ready","slug":"walkd-1796801651","failure":null,
   "steps":[{"name":"directory","status":"done"},{"name":"identity","status":"done"},
            {"name":"eval_account","status":"done"},{"name":"layouts","status":"done"},
            {"name":"invite","status":"done"}]}
```

All five steps **done**, including **`invite`** — the acceptance line L35 exists to hold.

Durable rows (`kubectl -n noname exec -i deploy/postgres -- psql -U noname -d app`):

```
tenant_directory   org_id 403166008212193470 | slug walkd-1796801651 | provisioning_state ready | 07:34:27.282
tenant_provisioning org_id 403166008212193470 | state ready | attempts 1 | updated 07:34:28.8
  steps: {"invite":{"at":"2026-12-09T07:34:28.400Z","status":"done"},
          "layouts":{"at":"…28.780Z","status":"done","detail":{"created":["home"],…}},
          "identity":{"at":"…28.172Z","status":"done"},
          "directory":{"at":"…28.794Z","status":"done"},
          "eval_account":{"at":"…28.668Z","status":"done"}}
tenant_signups     slug walkd-1796801651 | status ready | org_id 403166008212193470
                   verified_at 07:34:26.733 | verification_consumed_at 07:34:26.733   ← single-use token spent
```

The link host (`platform.localhost:5173`) and the tenant login URL (`walkd-…localhost:5173/login`) are the expected
shapes. First login as the invited owner was **not** exercised (needs the invite mail/set-password; deferred in the G3
doc and out of scope here).

---

## Defects / observations

### DEF-WD-1 (P2) — every **form** checkout produces a `failed` provider-event receipt and a retry storm

- **Observed:** all three settlement deliveries ended
  `provider_event_receipts.status = failed`,
  `error = "AggregateInstance not found: 18ae8044-9040-4fdf-a4aa-0f0c5fe1437f"` (or `dd206de6-…`). The row still
  settled correctly. The same `commerce.checkout.paid` was republished **4×** for one checkout while BullMQ retried.
- **Cause (code read):** `integration-checkout.ts:69` passes the **submission id** as `aggregateInstanceId` to
  `checkout.create`; the Stripe binding turns it into `client_reference_id`
  (`packages/server/src/domains/integrations/operations/stripe.ts:23`). Commerce's provider mapping treats any
  `checkout.session.completed` carrying a `client_reference_id` as a **cart** aggregate event —
  `packages/verticals/src/commerce/capabilities.ts:574-581`
  (`aggregateInstanceId = metadata.aggregateInstanceId ?? metadata.aggregate_instance_id ?? payload.client_reference_id`).
  The worker then calls `runtime.transition(orgId, submissionId, "PAYMENT_SUCCEEDED", …)`
  (`packages/server/src/domains/integrations/provider-event-worker.ts:105-121`), which throws because a form submission
  is not an aggregate instance; the catch marks the receipt `failed` and rethrows for BullMQ (`:123-131`). The settlement
  subscriber runs **before** that transition (`provider-event-worker.ts:98-101`), which is why the row still settles.
- **Impact:** no money effect (settlement is idempotent — 4 published events → 1 `forms.payment_settled`, one `paid`
  row) but every paid form leaves a permanently `failed` receipt, retries the job, and republishes the paid
  announcement to every bus consumer. A real defect worth a fix lane (form checkouts should not be correlated as cart
  aggregates; e.g. map them to a form-specific mapping, or omit `client_reference_id`/pass a cart marker).
- **Repro:** publish the payment form, guest-submit, POST the signed `checkout.session.completed` (body in §W9), then
  `select event_key,status,error from provider_event_receipts order by created_at desc limit 1;` → `failed` +
  `AggregateInstance not found: <submissionId>`; watch `commerce.checkout.paid` repeat on the Redis channel.

### OBS-WD-2 (P3, self-healing) — rapid successive reorder drags in one tab duplicate layer-tree rows client-side

- **Observed after the W1 acceptance window**, while restoring the layout with 4 synthetic drags in ~3 s in a single
  tab: the layer tree rendered 9 rows for a 6-element spec —
  `main@0,header@1,promo@1,intro@1,intro@1,intro@1,actions@1,cta@2` — and the console logged
  `"Encountered two children with the same key … intro"` four times. The **persisted** document
  (`documents.id c00a90ec-1839-413b-bd59-49fc64eef895`) stayed the correct 6-element spec
  (`main.children = [header, promo, intro, actions]`, `actions.children=[cta]`); a page reload rendered the correct
  tree with 6 unique rows and no errors. So this is a transient client spec/merge duplication, not data loss.
- **Suspected source (walk-a's second suspicion, still open):** the client collab apply path diffs from
  `lastSpecRef` (`packages/client/src/editor/collab/use-layout-collab.ts`, `applyLocalSpec`) while the room
  re-import/persist runs on a 5 s debounce (`packages/server/src/domains/collab/layout-room.ts`); a quick second local
  reorder can be diffed against a spec that already contains the move. Not the W1 acceptance (that window had zero
  console errors and zero duplicates); worth one focused look because a user dragging quickly can see duplicated rows
  (and could save while duplicated — untested).

---

## Mutable state this lane left in the shared stack (for the coordinator)

- **Forms**
  - `58d6f30f-87f1-49bf-a46a-d66b1dc64df6` · `contact-request` (**published rev 1**, created via the Contact-request
    starter template; 1 submission `1989ec2a-…` submitted from the browser).
  - `d77d201a-6156-4c09-9765-43561d7334d0` · `wd-w3-retention-1796800847` (published rev 1; `settings.retentionDays`
    changed **120 → 60** by the retention walk).
  - `eef693c0-2169-4863-93e6-d4ebf1040359` · `wd-w9-settle-1796800479` (published rev 1; fields `full_name`, `email`,
    `deposit` payment 2500 USD; **2 submissions both `paid`**: `18ae8044-…` and `dd206de6-…`, Stripe test sessions
    `cs_test_a0J3…` / `cs_test_a0CJ…`).
- **Provider events**: 3 new `provider_event_receipts` rows, all `failed` with `AggregateInstance not found` (DEF-WD-1).
- **Signup**: `walkd-1796801651` (tenant org `403166008212193470`) provisioned `ready`, all five steps done; one
  verification mail delivered, token spent; one `tenant_directory` + one `tenant_provisioning` row.
- **Layout `home`**: the server document is the **original** order (`main: header,promo,intro,actions`; `actions: cta`);
  it was reordered/moved during W1 and restored; the editor tab was reloaded, so the client is clean too.
- **Environment**: API restarted once (log-capturing `node scripts/dev.mjs --only api`, `.dsh/scratch/wd-api.log`),
  edge untouched; S3 port-forward re-established; browser handed back signed out.
- No product code, no `WALKS.md`, no other lane's progress file touched. Nothing committed.

## Resume

1. **State to start from:** `main` @ `ffc885e959222d4d4f159c327597155ca03687a8`; stack up (API 3100, edge 8787,
   client 5173, S3 forward 30900). Health first:
   `curl -s http://127.0.0.1:3100/health`, `curl -s http://127.0.0.1:8787/health`,
   `curl -s -o NUL -w "%{http_code}" http://yogastore.localhost:5173/`, `curl -s -o NUL -w "%{http_code}" http://127.0.0.1:30900/`.
2. **Next action:** coordinator moves W3's editor half, W1 and W9 to **VERIFIED** (evidence above), and opens a fix lane
   for **DEF-WD-1** (form checkouts correlated as cart aggregates → failed receipts + retry churn). OBS-WD-2 is a
   follow-up look, not a blocker.
3. **To re-run anything:** the API's stdout is only readable because it was started with
   `$env:SIGNUP_VERIFICATION_LINK_LOG='1'; node scripts/dev.mjs --only api --timeout 300 *> .dsh/scratch/wd-api.log`;
   if the API is restarted another way, the G3 link and the W1 `55P03` check lose their channel (restart it that way, or
   say so if it was not). After any `kubectl rollout restart deploy/s3`, re-run
   `kubectl -n noname port-forward svc/s3 30900:9000`.
4. **Browser lease:** **one tab** at `http://yogastore.localhost:5173/login`, `sessionStorage['noname:access_token']`
   cleared (signed out), nothing in edit mode. The next browser lane starts from that tab.
5. This file is the evidence; do not commit it. `docs/progress/WALKS.md` is the coordinator's to update.
