# walk-c — API/infra live walks (W9, W10 API half, W14 API half, W7)

**Date:** 2026-12-09 (America/New_York) · **Lane:** walk-c · **Mode:** read-only, no product code changed, nothing committed
**Start SHA:** `83fc3940` · **HEAD while writing:** `e2f9edf5` (`docs(f4): six-agent implementation plan …`)
The live stack was already running when this lane started; walks below are **live HTTP/SQL** evidence against the
running API (:3100) / edge (:8787) / s3rver (:30900) / ClickHouse (:30124) / Postgres (NodePort 30432) / Redis
(:30379), not a rebuild from HEAD. Every raw response cited here is saved in `.dsh/scratch/wc-*`.

**Scope (lead 2026-12-08, browser-serialized):** W9, W10 (API half), W14 (API half), W7. **W13 was handed to
walk-b** before this lane started (it needs the storefront page so the recorder runs); this lane did not touch the
sidebar browser. W10's browser half (open reviewer page in a browser / approve through the HTML form) and W14's
browser half (panel observation) belong to walk-a / walk-b.

Auth recipe used throughout (JWT acquired once, 1536 chars, in `.dsh/scratch/wc-token.txt`):

```
POST http://127.0.0.1:8787/api/auth/yogastore/login
Host: yogastore.localhost
body: {"email":"admin@zitadel.localhost","password":"NonameAdmin1!",
       "codeVerifier":"<64 alphanumerics>","clientId":"399159788279169070",
       "redirectUri":"http://localhost:5173/auth/callback"}          → 200, accessToken
then: authorization: Bearer <token> on every admin call.
```

DB reads: `Get-Content <sqlfile> -Raw | kubectl -n noname exec -i deploy/postgres -- psql -U noname -d app`.
ClickHouse: `"<sql>" | kubectl -n noname exec -i deploy/clickhouse -- clickhouse-client`.

---

## Verdict table

| Walk | Row | Result | One-line |
|---|---|---|---|
| W9 | B2 capture | **PARTIAL PASS** | ticket → presigned PUT → magic-byte refusal → valid upload → asset + confirmation-mail row all proven live; **settlement-into-a-row half blocked** because a payment form cannot be authored through the API (D-01) |
| W10 | D2 share | **PASS (API half)** | create 201 → anonymous reviewer page 200 → unknown 404 → approve 200 → stale `true` after republish → revoke 200 → page 404 + status 404; browser half left to walk-a (handoff below) |
| W14 | I2/I3 budget | **PASS (API half)** | raise to 90 d / 10 GiB honoured by the panel; out-of-range refused 400; 5-day policy expired **76 chunks / 76 blobs / 76 rows** and the purged chunk then answered 404; policy restored to the raised value |
| W7 | F1 drafts | **FAIL (blocked, environment)** | park works (`awaiting_approval` → tool approvals → run resumes through `{agent-tasks}`), but the run then fails on a **retired planner model** (`openai/stealth/ox-alpha`, OpenRouter retiral message) and `generate_content` fails `OpenAI LLM provider answered 404`; **zero drafts exist**, so approve→apply could not be walked. Fix: `MASTRA_ORCHESTRATE_MOCK=true` (the WALKS recipe) or a live planner model |
| W13 | I1 replay | **handed to walk-b** | not attempted here (browser serialization). Note left for walk-b: the replay policy is now **90 days / 10 GiB**, and this lane's W14 purge removed 76 **old** chunks (oldest surviving chunk 2026-12-04T04:49Z), so a fresh recording is untouched |

---

## W9 — B2 capture (bucket upload path) — PARTIAL PASS

Form used (created through the product API, published twice):
`893e440d-8282-47c5-850b-b3cddfd099e4` · slug `w9-capture-walk-2026-12-08` · fields `name`, `email`,
`attachment` (file), `marketing` (consent); settings `marketing:true`, `doubleOptIn:true`, `retentionDays:30`.

```
POST /api/forms                                   → 201 (draft, rev 0)
PUT  /api/forms/893e440d-…                        → 200 (consent field + marketing:true added)
POST /api/forms/893e440d-…/publish                → 200 (published, revision 1)
PATCH /api/forms/893e440d-…/settings {"confirmationTrigger":"form-confirmation"}
POST /api/forms/893e440d-…/publish                → 200 (revision 2)
```

### 1. Renamed non-image (magic-byte refusal) — PASS

Payload: 10 bytes `50 4b 03 04 …` (a ZIP header), SHA-256 `3d2cf249…079aa`, sent as `image/png`.

```
POST /api/capabilities/forms.upload.ticket   {"input":{formId,formVersion:1,fieldKey:"attachment",
   fileName:"photo.png",mimeType:"image/png",bytes:10,sha256:"3d2cf249…",clientKey:"wc-fake-2"}}
   headers: Host: yogastore.localhost · x-publishable-key: pk_test_… · Idempotency-Key: <uuid>
→ 200 {uploadUrl:"http://127.0.0.1:30900/noname-assets/forms/398655937176469540/893e440d…/attachment/438efeda-…",
       assetKey:"forms/…/438efeda-…", expiresAt, maxBytes:20971520, allowedMimes:[png,jpeg,webp,gif,pdf]}

PUT <uploadUrl>   content-type: image/png · x-amz-checksum-sha256: PSzySSpkdch9vsXdK6i9smcDUOgKX3BH2eMgB2kQeao=
                  x-amz-meta-sha256: 3d2cf249…079aa · body = the 10 ZIP bytes          → 200

POST /api/capabilities/forms.submit  {answers.attachment.assets:[{assetKey:"forms/…/438efeda-…"}], …}
→ 400 {"error":"Validation failed for answers: the uploaded bytes are application/zip, the ticket said image/png",
        "code":"VALIDATION_ERROR","details":{"field":"answers", …}}
```

DB/object after the refusal (`form_upload_tickets`):

```
438efeda-f1ee-426f-9e3b-4d90aa10f487 | rejected | image/png | 10 | reject_reason=mime_mismatch | asset_id=NULL
HEAD http://127.0.0.1:30900/noname-assets/forms/…/438efeda-…   → 404   (rejected bytes deleted)
no form_submissions row for this attempt.
```

### 2. Valid upload → asset reference — PASS

```
POST …/forms.upload.ticket  (70-byte 1×1 PNG, sha256 a4bcd7b8…f3443, clientKey wc-valid-1) → 200, ticket 158119f6-…
PUT <uploadUrl> (content-type image/png, base64 checksum + hex metadata sha256)              → 200
POST …/forms.submit  formVersion:1 …                                                        → 200
  {"data":{"submissionId":"3faf093e-071c-41eb-8e36-2c22d259c6de","status":"submitted",
           "ending":null,"computed":{},"confirmationRequired":true}}
```

```
form_upload_tickets  158119f6-… | spent | size_bytes=70 | content_hash=a4bcd7b8… | asset_id=9f6aaa98-c5cc-4b81-bea3-4ba34749de69
                     final_object_key=forms/398655937176469540/…/158119f6-…/final
documents (asset)    9f6aaa98-… | fileName pixel.png | mimeType image/png | fileSizeBytes 70 | hash a4bcd7b8…
form_submissions     3faf093e-… | status submitted | attachment.assets[0] = {assetId 9f6aaa98-…, bytes 70, mimeType image/png}
                     retention_until 2027-01-08 04:29:27
POST /api/capabilities/forms.upload.download {"assetId":"9f6aaa98-…"}  → 200 presigned GET
GET  <presigned GET>                                                    → 200, 70 bytes
```

### 3. Confirmation mail captured — PASS (with a caveat, D-03)

Revision 2 (`confirmationTrigger:"form-confirmation"`), submission `6478b7c5-cb88-428e-8554-3dafb8ceaa76`:

```
form_submissions.confirmation_sent_at = 2026-12-09 04:31:56.681
comms_deliveries  c376bd96-60d7-45f4-9a7a-7ac38ca8bad1 | trigger form-confirmation | to walk-c-v2@noname.test | queued
comms_deliveries  71903fd7-2ccd-40fe-9033-c114341365cd | trigger form-submitted    | to walk-c@noname.test     | queued
```

Caveat: the first (revision-1) submission `3faf093e-…` with `confirmationTrigger:"form-confirmation-required"`
produced **no delivery row and `confirmation_sent_at = NULL`** — that trigger name has no seeded
`notification_email` template, `notifications.notify` throws `NotFoundError`, and the forms outbound router only
`console.error`s it. See D-03. With the seeded `form-confirmation` template the row is captured, but that template
does not reference `${confirm_url_token}`, so the double-opt-in link is not in the mail body (also D-03).

### 4. Settlement webhook — chain PASS, settle-into-a-row BLOCKED

The provider-event ingress was exercised live with a correctly signed Nango webhook:

```
body: {"connectionId":"yogastore-stripe-test","providerConfigKey":"stripe","type":"forward",
       "payload":{"id":"evt_w9_probe","type":"checkout.session.completed",
                  "data":{"object":{"id":"cs_w9_probe","amount_total":2500,"currency":"usd"}}}}
x-nango-hmac-sha256 = HMAC-SHA256(NANGO_WEBHOOK_SIGNING_KEY, raw body) hex   (64-char key from .env)
POST /api/integrations/nango/incoming  → 200 {"data":{"received":true}}
POST same body with NO signature       → 401 {"error":"Invalid webhook signature"}
```

```
provider_event_receipts  17c44541-ab24-45b9-ac15-0875c973dce9 | connection yogastore-stripe-test
                         event_key stripe:evt_w9_probe | event_type checkout.session.completed
                         status **completed**  (created 04:45:28.655, updated 04:45:29.081)
```

`completed` means the `{provider-events}` worker processed the job, which publishes `commerce.checkout.paid`
(`packages/server/src/domains/integrations/provider-event-worker.ts:98-101`). The forms settlement subscriber
(`packages/server/src/domains/forms/settlement.ts:31-57`) then calls `payments.settle`, which returns `null` when no
submission holds that `checkoutId` (`packages/server/src/domains/forms/payments.ts:201-203`) — so for this synthetic
checkout it is correctly a no-op. **The half that could not be walked is the awaiting-payment row**, because the API
cannot author a payment form (D-01): `POST /api/forms` with a `payment` field and an explicit
`price:{amountMinor:2500,currency:"USD"}` is refused:

```
{"error":"Validation failed for form: deposit: a payment field needs a positive integer price in minor units;
 deposit: a payment field needs an ISO-4217 currency","code":"VALIDATION_ERROR"}
```

W9 therefore closes the upload + confirmation-mail halves and leaves **settle a real `awaiting_payment` row** owed
until D-01 is fixed.

---

## W10 — D2 share (API half) — PASS

Changeset created for this lane only (`29028a52-c6be-4fad-be56-564280086a88`, label `walk-c W10 share 2026-12-09`),
containing two orphan `history-proof-*` layouts (walk-a confirmed out of their scope):

```
POST /api/documents/snapshots {"label":"walk-c W10 share 2026-12-09"}                       → 201 open
POST /api/documents/snapshots/29028a52-…/publish {"documentIds":["4f6f81f6-…"]}             → 200 {"published":1}
POST /api/preview/shares {"snapshotId":"29028a52-…","path":"/","expiresInDays":1}           → 201
  {"shareId":"qxl2PUkH51uC51bUhR_cZ_a9","path":"/api/preview/share/eyJvcmciOi…","expiresAt":"2026-12-10T04:34:38.420Z"}
```

Anonymous reviewer (no Authorization header, only `Host: yogastore.localhost`):

| Request | Result |
|---|---|
| `GET /api/preview/share/<token>` | **200**, 3 576-byte server-rendered review page |
| `GET /api/preview/share/not-a-real-token` | **404** |
| `GET /api/preview/share/<token>/status` | **200** `state:"pending"`, `stale:false`, `decision:null` |
| `POST /api/preview/share/<token>/approval {"decision":"approved"}` (attempt 1) | **503** `{"error":"Upstream unavailable","code":"origin_timeout"}` — see D-04 |
| — status right after the 503 | still `pending` (the decision had not been written) |
| `POST … /approval {"decision":"approved"}` (retry, 2 s later) | **200** `state:"approved"`, `stale:false`, `decidedAt":"2026-12-09T04:35:56.707Z"` |
| `POST /api/documents/snapshots/29028a52-…/publish {"documentIds":["ad0caa91-…"]}` | 200 `{"published":1}` |
| `GET …/status` after the republish | **200** `state:"approved"`, **`stale:true`** |
| `POST …/revoke` (admin bearer) | **200** `state:"revoked"`, `stale:true` |
| `GET /api/preview/share/<token>` after revoke | **404** |
| `GET …/status` after revoke | **404** `{"error":"Review link not found","code":"NOT_FOUND"}` |

DB (`documents`): `fbeb0571-1b50-4a46-a4e0-4755b32fce0d | review_share | key qxl2PUkH51uC51bUhR_cZ_a9 | decision
approved | revokedAt 2026-12-09T04:36:21.693Z | approvalFingerprint present | snapshotId 29028a52-…`;
the changeset still holds the two `preview` layout rows (`0b07e855-…`, `1e1dbfa3-…`).

Not run here (browser lane): opening the link through the review page's *HTML form* and the editor's Share UI.
The API equivalents of both are covered above; handoff recorded for walk-a.

---

## W14 — I2/I3 replay budget (API half) — PASS

Endpoints: `GET/PUT /api/analytics/replay/retention`, `POST /api/analytics/replay/retention/apply`,
`GET /api/analytics/replay/sessions` (all with the admin bearer).

### Raise the budget and see it honoured

```
before: GET /api/analytics/replay/retention
  {"policy":{"retentionDays":30,"maxBytes":5368709120,"source":"default","state":"ok"},
   "usage":{"sessions":29,"chunks":230,"bytes":610614670,"unknownSizeChunks":157,
            "expiredSessions":0,"overCap":false,"oldestTimestamp":"2026-12-03T09:14:09.746Z"}}

PUT /api/analytics/replay/retention {"retentionDays":90,"maxBytes":10737418240}      → 200
  {"policy":{"retentionDays":90,"maxBytes":10737418240,"source":"tenant","state":"ok",
             "updatedAt":"2026-12-09T04:37:49.099Z"}, "usage":{…}, "storage":{"configured":true,
             "endpoint":"http://127.0.0.1:30900"}}

GET /api/analytics/replay/sessions?limit=2 → "retention":{"retentionDays":90,"maxBytes":10737418240,
                                              "source":"tenant","state":"ok", …}   (the panel reads it)

PUT {"retentionDays":4000,"maxBytes":10737418240} → 400
  {"error":"Invalid replay retention value for retentionDays: Too big: expected number to be <=3650",
   "code":"REPLAY_RETENTION_OUT_OF_RANGE","details":{"field":"retentionDays","bounds":{"min":1,"max":3650}}}
GET  afterwards → updatedAt still 04:37:49.099Z          (a refused write is not a write)
```

The policy is honoured by the projection, not only stored: the same `usage` block moves with the window —

```
PUT {"retentionDays":6, …} → expiredSessions 0   (cutoff 2026-12-03T04:38Z; oldest chunk 09:14Z is inside it)
PUT {"retentionDays":5, …} → expiredSessions 7   (cutoff 2026-12-04T04:38Z)
```

### Expiry/purge removes rows **and** blobs

```
POST /api/analytics/replay/retention/apply  (policy 5 d / 10 GiB) → 200
  {"retentionDays":5,"maxBytes":10737418240,"expiredChunks":76,"expiredSessions":8,
   "evictedSessions":0,"removedBlobs":76,"failedBlobs":0,"removedRows":76,
   "removedBytes":740297,"orphanedSessions":0,"orphanedRows":0,"overCap":false,"skipped":null}
```

Independent counts:

| Measure | Before | After |
|---|---|---|
| ClickHouse `app.analytics_events` chunk rows for this org | 231 (30 sessions) | **156 (24 sessions)** |
| S3 keys under `replays/398655937176469540/` | 242 | **167** (76 keys gone — exactly `removedBlobs` — and 1 new key written by the concurrent recording: 242 − 76 + 1 = 167) |
| Panel `usage` | 29 sessions · 230 chunks · 157 unknown | **24 sessions · 156 chunks · 81 unknown** |

A purged object is unreadable through the playback API (key taken from the pre/post bucket diff):

```
GET  /api/analytics/replay/chunks/replays/398655937176469540/1ca35488-…/1796275410896-907452c7.json.gz → 404
HEAD same URL                                                                                          → 404
{"error":"Replay chunk not found","code":"NOT_FOUND"}
```

Honest note: the response reports `removedRows: 76` while the org row count fell by 75 (231 → 156). One chunk was
ingested concurrently (walk-b was recording during this window; the panel count also went 29 → 30 between two
reads), so the delta and the reported number are both right within that race. Not filed as a defect.

Final state left behind: **policy = 90 days / 10 GiB, source tenant** (`updatedAt 2026-12-09T04:39:29.478Z`), so no
destructive window is active for the lanes still recording.

---

## W7 — F1 drafts (park → approve → apply) — FAIL (blocked)

What worked (queue + park + resume):

```
POST /api/agents/registry {"slug":"398655937176469540:walk-c-writer","label":"Walk C writer",
                           "agentType":"site_builder"}                                → 201
  allowedTools ["generateLayoutDraft","generateContentDraft","patchLayoutDraft"]  (from the catalogue)
POST /api/agents/tasks {"type":"orchestrate","prompt":"Create a simple landing page named walk-c-page …",
                        "registeredAgentId":"94ad301f-eb58-48f5-babe-6a74f9047d57"}   → 201 status pending
GET  /api/agents/tasks/183df16f-ff63-4925-b295-ddae7f7e6209  (+6 s)
  status "awaiting_approval", error "Awaiting approval for: generateLayoutDraft, generateContentDraft, patchLayoutDraft"
GET  …/tool-approvals → {"approvals":[]}
PUT  …/tool-approvals {"tool":"generateLayoutDraft","decision":"approved"}   → 200 (records 24a9134d-…)
PUT  …/tool-approvals {"tool":"generateContentDraft","decision":"approved"}  → 200 (6a10acb1-…)
PUT  …/tool-approvals {"tool":"patchLayoutDraft","decision":"approved"}      → 200 (a859191a-…)
GET  …/tasks/183df16f-… (+8 s) → status **failed**
  output.diagnostics {"phase":"orchestrator run","queue":"{agent-tasks}","executor":"mastra",
   "rawError":"Thank you for participating in the Stealth Ox Alpha testing period. This model was ZAI's GLM-5.3
               Flash. Use it now: https://openrouter.ai/z-ai/glm-5.3-flash"}
```

The park → approve → **re-enqueue through the BullMQ `{agent-tasks}` queue** path is therefore proven live; what
fails is the model, not the queue. A direct generation task fails the same way:

```
POST /api/agents/tasks {"type":"generate_content","prompt":"Write a short product description …"} → 201
GET  /api/agents/tasks/70f4ee71-16dc-4837-a62d-92e3b9b62d85 (+10 s)
  status failed · output.diagnostics {"phase":"LLM planner","queue":"{agent-tasks}","executor":"mastra",
  "rawError":"the OpenAI LLM provider answered 404 Not Found"}
```

`GET /api/agents/drafts?limit=5` → `{"data":[]}`: **there is no draft to approve or apply**, so the F1 acceptance
("park a draft → approve → apply via the worker + queue; confirm the applied document row changed and the queue job
completed") cannot be completed until the planner path exists. The WALKS recipe for F1 is explicitly the mock
(`MASTRA_ORCHESTRATE_MOCK park→approve→apply`); `.env` has `MASTRA_ORCHESTRATE_MOCK=false` and
`MASTRA_PLANNER_MODEL=openai/stealth/ox-alpha` (retired upstream). See D-05.

---

## Defects found (each becomes a fix lane)

| # | Severity | Symptom (observed) | Suspected cause / file:line |
|---|---|---|---|
| **D-01** | **P1 — blocker for B2 payments and W9's settlement half** | A form created/updated through `POST /api/forms` or `PUT /api/forms/:id` **silently loses `field.file` and `field.price`**. Declared `file:{maxBytes:100000,allowedMimes:[png,jpeg,pdf,text/plain]}` → stored form version has no `file`; the minted ticket used the defaults (`maxBytes:20971520`, mimes png/jpeg/webp/gif/pdf). A `payment` field with `price:{amountMinor:2500,currency:"USD"}` is rejected at publish-creation time with "a payment field needs a positive integer price in minor units" — i.e. **payments cannot be configured through the product API at all** | `packages/server/src/domains/forms/http/routes.ts:236-250` — `fieldConditions()` rebuilds each field from key/type/label/required/helper/placeholder/options/constraints/consent/visibleIf/requiredIf and omits `file` and `price`. The wire schema (`formFieldSchema`) accepts both, so the drop is invisible to validation. Fix: carry `...(field.file === undefined ? {} : { file: field.file })` and the same for `price`, plus a route test asserting a `PUT` round-trips both |
| **D-02** | P1 (consequence of D-01) | No `awaiting_payment` form submission can be created through the API, so `commerce.checkout.paid` has nothing to settle; W9's settlement-into-a-row assertion is owed | Same as D-01; after the fix: submit a payment form, read `payment.checkoutId`, then POST the signed Nango webhook (recipe above) and assert `form_submissions.status='paid'` + `forms.payment_settled` |
| **D-03** | P2 | Double opt-in's default confirmation trigger has **no seeded template**: a submit with `doubleOptIn:true` and no/unknown `confirmationTrigger` writes no delivery row and leaves `confirmation_sent_at NULL`; the failure is swallowed (`console.error` only). Even with the seeded `form-confirmation` template, the mail body has no `${confirm_url_token}`, so the recipient cannot confirm | `packages/server/src/domains/forms/confirm.ts:158-167` (trigger default `form-confirmation-required`), `packages/server/src/domains/forms/outbound.ts:93-98` (`report()` swallows), `packages/server/src/domains/notifications/message/notify.ts:84-92` (unknown template → `NotFoundError`). Seeded templates: `form-submitted`, `form-confirmation`, `welcome`, `agent-task-complete` (no `form-confirmation-required`, no confirm URL) |
| **D-04** | P2 | First anonymous approval returned **503 `origin_timeout`** from the edge; identical retry 2 s later returned 200 and the share was still `pending` after the 503 (no partial write). Costs a reviewer-visible error on the happy path | Edge→origin timeout vs first-approval latency (fingerprint scan over the changeset + document update). Likely in `packages/workers/src/routes/proxy.ts` (origin fetch timeout) or the API's first-call cold path; reproduce by approving a fresh changeset and timing `POST /api/preview/share/:token/approval` |
| **D-05** | P2 — blocks F1/W7 | Agent runs cannot produce a draft: `openai/stealth/ox-alpha` is retired (OpenRouter returns a "testing period ended" message) and `generate_content` gets `the OpenAI LLM provider answered 404 Not Found`; `MASTRA_ORCHESTRATE_MOCK=false`, so the deterministic mock path used by the WALKS recipe is off | `.env` (`MASTRA_ORCHESTRATE_MOCK`, `MASTRA_PLANNER_MODEL`, `OPENAI_BASE_URL`); mock exists at `packages/server/src/domains/agent/mastra/mock-orchestrate.ts:61-63`. Fix: enable the mock for the F1 walk (or point the planner at a live model) and re-run W7 |

Also observed, not filed (methodology, not product): s3rver accepted a PUT whose signed `x-amz-checksum-sha256`
was empty (first probe), i.e. the dev emulator does not enforce the checksum header the R2 path relies on; the
second/third uploads sent the correct base64 header and were used for the evidence above.

---

## Handoffs

- **W13 → walk-b (before this lane started, per the lead).** Nothing here used the sidebar browser. Current state
  that matters to walk-b: replay policy is **90 d / 10 GiB**; **76 old chunks were purged** (oldest surviving chunk
  `2026-12-04T04:49:29.652Z`, 24 sessions / 156 chunks left), so a recording started now is not at risk from the
  policy; the pre-restart-session claim itself was verified on 2026-12-07 (see WALKS row) and is not re-opened by
  this lane.
- **W10 browser half → walk-a.** The API contract is proven; walk-a still owns opening the link in the browser,
  approving through the review page's HTML form, and the editor's Share UI. The share this lane created is
  **revoked**; walk-a should issue their own against their changeset `2382f043` (they already have shares there).
- **W14 browser half → walk-b.** The policy is already raised (90 d / 10 GiB) and the panel endpoint reports it; the
  purge has been exercised, so a browser pass will see 24 sessions / 156 chunks.

## State this lane left in the shared stack (so other lanes are not surprised)

- New form `w9-capture-walk-2026-12-08` (id `893e440d-…`, published rev 2) + 2 submissions
  (`3faf093e-…` rev 1, `6478b7c5-…` rev 2), 3 upload tickets (1 pending, 1 spent, 1 rejected) and 1 asset document
  `9f6aaa98-…`; a payment-form probe was refused (no row created).
- A changeset `29028a52-c6be-4fad-be56-564280086a88` (open) with two `preview` layout rows from the orphan
  `history-proof-*` documents, and one **revoked** `review_share` document `fbeb0571-…`.
- Replay retention policy changed from `default 30 d / 5 GiB` to `tenant 90 d / 10 GiB`, and 76 chunks older than
  5 days were purged (rows + blobs).
- One registered agent `94ad301f-eb58-48f5-babe-6a74f9047d57` (`398655937176469540:walk-c-writer`, type
  `site_builder`), two failed agent tasks (`183df16f-…` orchestrate, `70f4ee71-…` generate_content) and three tool
  approvals; **no drafts**.

---

## Resume

**State:** W9 partial (upload + confirmation-mail proven, settlement-into-a-row owed on D-01), W10 API PASS, W14 API
PASS, W7 FAIL on D-05. Nothing committed; only this file was added. Start SHA `83fc3940`, HEAD at hand-off
`e2f9edf5`.

1. **Fix lane for D-01 first** (it unblocks W9's settlement half and all payment forms):
   `packages/server/src/domains/forms/http/routes.ts:236-250` — carry `file` and `price` through
   `fieldConditions()`, add a `PUT /api/forms/:id` round-trip test for both, then re-publish the walk form with
   `file:{maxBytes:100000,allowedMimes:[…]}` and a `payment` field.
2. **Re-run W9 settlement** against the rebuilt API:
   `POST /api/forms` (payment field, `price:{amountMinor:2500,currency:"USD"}`) → submit with the publishable key →
   read `form_submissions.payment` (`checkoutId`) → POST the signed Nango webhook with
   `data.object.id = <checkoutId>, amount_total = 2500, currency = "usd"` (signature recipe in §W9.4) → assert
   `status='paid'`, `paid_at` set and `forms.payment_settled` emitted. Command shape:
   `curl.exe -s -H "Host: yogastore.localhost" -H "content-type: application/json" -H "x-nango-hmac-sha256: <hmac>"`
   `-X POST --data-binary "@.dsh/scratch/wc-nango-body.json" http://127.0.0.1:8787/api/integrations/nango/incoming`
3. **W7 next:** set `MASTRA_ORCHESTRATE_MOCK=true` in `.env` and restart the API (manager's decision — it is a shared
   process), then re-run the exact sequence in §W7 and finish with
   `POST /api/agents/drafts/:id/approve` → `POST /api/agents/drafts/:id/apply`, asserting
   `agent_drafts.status='applied'`, `applied_ref` set and the target document row updated; also assert the
   `{agent-tasks}` job completed (`GET /api/agents/tasks/:id` → `completed`).
4. **D-04:** time one approval on a fresh changeset
   (`POST /api/documents/snapshots` → publish → `POST /api/preview/shares` → `POST …/approval`, measure) and raise
   the edge origin timeout in `packages/workers/src/routes/proxy.ts` if it sits under ~10 s.
5. **D-03:** seed a `form-confirmation-required` template whose body uses `${confirm_url_token}`, and stop swallowing
   the send failure in `outbound.ts` (surface `sent:false`/reason on the submit response or an audit row).
6. Do not re-run `POST /api/analytics/replay/retention/apply` with a short window while walk-b is recording — the
   current 90 d / 10 GiB policy is the safe state.

Raw evidence: `.dsh/scratch/wc-*` (login, tickets, PUTs, submits, share, retention, apply, tasks, nango, SQL files).
