# RFC-FORM-003 — Fields, capture, distribution and operations: the rest of the input surface

**Status:** Draft — **three decisions requested** (D1 files bypass the JSON body through short-lived signed uploads;
D2 money goes through `commerce.checkout`, never a form payment field; D3 partial capture is off by default and is a
privacy decision before it is a feature).
**Date:** 2026-11-23
**Baseline:** `43d4a6e`
**Series:** [RFC-FORM-000](RFC-FORM-000-PROGRAM.md) · **this is L2/L3** · [RFC-FORM-001](RFC-FORM-001-BASE.md) (prerequisite) ·
[RFC-FORM-002](RFC-FORM-002-LOGIC-AND-COMPUTE.md) (independent, parallel) · [RFC-FORM-004](RFC-FORM-004-AI-AUTHORING.md)
**Evidence:** [FORM-BUILDER-MARKET-STUDY](FORM-BUILDER-MARKET-STUDY.md) §3 (field, distribution, data, trust blocks), §5
(the five things the market charges for)

---

## 1. Why this is one RFC and not four

The remaining work is four different-looking things — more field types, spam and consent, distribution, and submission
operations — and they are one RFC because **they share one decision**: *what does a submission row hold, and what does
it point at?*

- A file field does not put bytes in `data`; it puts an asset reference. (D1)
- A payment field does not put money in `data`; it puts a checkout reference. (D2)
- A signature field puts an attestation, not a legal identity.
- A partial row is the same row, earlier — so retention, export and deletion must already cover it. (D3)
- Drop-off is computed from events about the same rows, not a second pipeline.
- An embed is just another way to reach the same `forms.submit`.

Splitting these would mean four RFCs each changing the row shape, which is exactly the drift
[RFC-FORM-000](RFC-FORM-000-PROGRAM.md) §5 rule 7 forbids. What this RFC does **not** touch is the base write path: one
choke point, one validation pass, one event.

Both halves are independently shippable, which is how it should be planned:

- **003a — fields & trust** (§3–§5): file upload, payments, signatures, matrix/scale/address, captcha, double opt-in.
- **003b — distribution & ops** (§5–§7): embeds, popups, share links, QR, prefill, i18n, partial/resume, close rules,
  admin operations, drop-off analytics.

---

## 2. What already exists

| Piece | Where | Gives us | Does not give us |
|---|---|---|---|
| R2/S3 binary storage behind a port | `domains/documents/assets/binary.ts:7–13` (`AssetBinaryStorage.put`, `putVariant`; R2 in staging/prod, s3rver locally), `assets/r2.ts` (`r2ConfigFromEnv`, `createR2AssetStorage`) | a place for uploaded bytes, with an emulator in compose | any *public* upload path, quotas, or a scanning step |
| Asset metadata as a document | `documents` type `asset`; `routes/assets.ts` (`POST /assets/upload`, `sha256` dedupe, image variants, `CONTENT_DRAFT_WRITE` guard) | dedupe by hash, variant generation, one metadata row per asset | the route requires an operator JWT — a visitor cannot use it |
| Public command transport | `POST /api/capabilities/*` admitted at the edge; `requirePublicActor` (timing-safe key check); `capabilities/registry.ts` (`publicAccess`, `authorize`) | an anonymous, tenant-bound command path | a file upload capability |
| Money | `verticals/src/commerce/capabilities.ts` (`publicAccess: "publishable-key"`, `authorizeCheckout`), checkout idempotency, provider adapters | the only path allowed to move money | any link from a form answer to a checkout |
| Message delivery + preferences | `notifications` (`notify`, `notificationPreferences`, `commsDeliveries`, delivery events, `marketing-compliance.ts` for `List-Unsubscribe`) | confirmation, operator alert, delivery log, one-click unsubscribe | a contact record (COMMS-001), so "marketing-eligible" is not yet expressible |
| Retention machinery | `shared/retention.ts` (`RetentionGateOptions`: per-name, interval-gated sweep, never fails the write) | a pattern for purging table growth | a policy for submissions |
| Analytics ingest | `POST /api/analytics/track` (public), attribution dimensions, audience/binding dimensions | every view/step/drop-off is an event | form-specific events |
| Per-tenant domain + theming | [PUBLIC-ACCESS-MODEL](../2026-09-07/PUBLIC-ACCESS-MODEL.md), tenant settings | an embed on the tenant's origin | an embed entry point or an SDK surface |
| Document-scoped access, not field-level | [FIELD-ACL](../2026-08-01/FIELD-ACL.md) — product decision 2026-08-03 | the access model is settled: **document-level** | per-field permissions on submissions |

**What is missing in one sentence:** the base can collect text; everything else in the category needs a **reference**
(a file, a payment, a signature) and a **policy** (who may upload, what is scanned, how long it is kept, who may read it).

---

## 3. Fields: the deepening (003a)

### 3.1 The 13 base fields, then this list, and nothing else

[RFC-FORM-001](RFC-FORM-001-BASE.md) ships text, long text, email, phone, number, URL, date, select, choice group,
checkbox, rating, consent and honeypot. This RFC adds the types the market actually gates
([FORM-BUILDER-MARKET-STUDY](FORM-BUILDER-MARKET-STUDY.md) §3, field block):

| Block | Data shape in `form_submissions.data` | Cost | Notes |
|---|---|---|---|
| `FieldFile` | `{ assets: [{ assetId, fileName, mimeType, bytes }] }` | 3–4 d | §3.2; quota per tenant; **never** bytes in JSON |
| `FieldPayment` | `{ checkoutId, provider, amountMinor, currency, state }` | 2–3 d | §3.3; route through commerce, not a new gateway |
| `FieldSignature` | `{ signatureAssetId, signedAt, consentTextVersion }` | 1.5 d | captures a signature **image**, not legal identity (§3.4) |
| `FieldRatingScale` | `number` | 0.5 d | 1–10, labels at each end (extends the base `FieldRating`) |
| `FieldMatrix` | `{ rowKey: columnKey }` | 1.5 d | a grid of radios; required-per-row is a §RFC-002 `requiredIf` composition |
| `FieldAddress` | `{ line1, line2, city, region, postalCode, country }` | 1 d | no geocoding in v1 (Fillout gates Google Maps autocomplete; skip it) |
| `FieldRepeater` | `[{ ...row }]` | 2 d | only if a vertical needs "add another child/guest"; schema-validated per row |
| `FieldSection` / `FieldDivider` | — | 0.5 d | presentation-only blocks, no data |

**Deliberately not shipped:** "50+ field types" is Fillout's headline and Jotform's *gate* (100 fields free, 1,000 on
Gold) — not a capability that wins a buyer. Live video answers, drawing, geolocation, and lookup-by-integration are out
(§8); each is a vendor surface, not a form primitive.

### 3.2 Decision D1 — files never enter the JSON body

A form POST with a 20 MB image in it is a request-timeout generator and a memory amplifier on every replica. Files take
a different path, and the submission only ever holds a reference:

```
browser ──① request upload ticket──►  forms.upload_ticket   (capability, publishable key, rate limited)
        ◄──② { uploadUrl, assetKey, expiresAt, maxBytes, allowedMimes }  (presigned, ≤5 min)
        ──③ PUT bytes ──────────────►  R2/S3 directly (never through the API)
        ──④ POST /capabilities/forms.submit with { assets: [{ assetKey }] }
                                       server validates: key belongs to this org+form, size/mime/hash match the
                                       ticket, asset is finalized → writes asset document + reference
```

Rules that are the whole design:

1. **The ticket is the authorization.** It is scoped to `orgId` + `formId` + a declared field key + a byte ceiling +
   a MIME allowlist, expires in ≤5 minutes, and is spent once. A leaked ticket buys one upload, not a bucket key.
2. **The body is never trusted for size.** `maxBytes` is enforced by the presigned policy *and* re-checked after the
   upload (the head object must match the ticket's declared size and content hash).
3. **Storage layout mirrors tenancy**, e.g. `forms/{orgId}/{formId}/{assetKey}` — the org prefix is what makes a
   per-tenant quota a prefix sum and a deletion a prefix delete, and what makes cross-tenant access impossible by
   construction rather than by policy.
4. **Private by default.** Downloads go through a short-lived signed URL issued by a capability that checks the caller
   is an operator of that org. A public "thank you" page never links the raw asset.
5. **MIME is checked by content, not by the client.** The first bytes must agree with the declared type (the assets
   pipeline already computes `sha256`; the magic-byte check is a few lines and stops the trivial spoof).
6. **Asset metadata reuses the existing `asset` document type**, so retention, audit and the media admin surface stay in
   one place. **No second asset table.**

**Quota and cost (the commercial honesty).** Files are the one unbounded cost in this program. Per tenant, default
**2 GB stored / 25 files per submission / 20 MB per file**, configurable down, not up beyond a platform maximum. The
operator sees usage in the forms admin **before** it is a surprise, and the base's `retention_until` purges assets and
rows together. This is why "no per-response pricing" survives: we meter bytes at cost, and nothing else.

**Malware scanning: the risk we are accepting out loud.** v1 stores files in a private bucket with no public read,
serves them only through signed URLs, and never executes or image-processes a non-image type. That is not a scanner; it
is containment. If a vertical carries untrusted documents at scale, the answer is an async scan job before the asset is
marked `available` — the ticket flow already has the state (`pending → available`) to add it without redesign. Track it
as a known gap, not a silent assumption.

### 3.3 Decision D2 — money is a checkout reference, never a payment field

The market sells payments inside forms (Typeform, Tally, Jotform, Fillout, Paperwork, Gravity, Wufoo). We already own a
payment path with idempotency, provider adapters, refunds and a webhook-verified state machine
(`verticals/src/commerce/capabilities.ts`, `commerce.checkout`). A second one is a compliance defect, not a feature.

```
FieldPayment answered ──► forms.submit creates the submission (status="awaiting_payment")
                     ──► server creates a commerce checkout session bound to submissionId
                     ──► provider webhook → commerce settles → event → subscriber flips the submission
```

- The **amount is computed server-side** from the form's pinned price table (never from the request body).
- `data.checkoutId` is a reference; **no card data exists anywhere in the form system**.
- A form with a payment field publishes only if the tenant has a checkout provider configured — the publish gate
  [RFC-FORM-001](RFC-FORM-001-BASE.md) §5 rule 3 extended.
- Refunds and disputes are commerce's job. The form shows the settlement state; it does not own the money.

This is also the cheapest path to Tally/Jotform parity: `commerce.checkout` is already anonymous-capable
(`publicAccess: "publishable-key"`), so the link is a server-side call and a webhook subscriber, not a new gateway.

### 3.4 Signatures: capture, not identity

`FieldSignature` stores a drawn/typed signature **image** (as an asset), `signedAt`, the exact consent/attestation text
version, and the submission's `ipHash`. That is enough to be honest about what happened — "this browser submitted this
image at this time with this text shown" — and not enough to be a DocuSign competitor, which is the point
([RFC-FORM-001](RFC-FORM-001-BASE.md) §11). Legal e-signature (identity verification, audit certificate, non-repudiation)
stays out of scope; if a vertical needs it, it buys one and links to it.

### 3.5 Consent, double opt-in, and the contact join (needs COMMS-001)

The base writes `consent_at` + `consent_version`. This section makes consent **operational**:

| Step | Mechanism |
|---|---|
| Collect | `FieldConsent` records `{granted, version, at}`; the text is versioned in the form, so an edit is a new version, never a re-interpretation |
| Confirm | on submit, `notify()` sends a confirmation with a signed token (HMAC, 7-day expiry, single use) |
| Confirm landing | a capability `forms.confirm` (publishable key, token-only) marks `confirmed_at` on the **contact** (COMMS-001) and records a `forms.confirmed` event |
| Eligibility | marketing sends require `confirmed_at`; the preference evaluator already has the `categories.marketing` shape, so this is a flag, not new logic |
| Withdraw | one-click **both** the purpose unsubscribe **and** the channel suppression, as COMMS-001 §4 requires — a form must not be a side door around that rule |

Without COMMS-001, this section ships in **degraded** mode: consent is stored and reported, the confirmation email is
sent, but "marketing-eligible" cannot be enforced against a contact that does not exist. That is honest and testable;
what would be dishonest is shipping a "double opt-in" label that only writes a column.

---

## 4. Spam defence as a stack, not a checkbox

The base has a honeypot, a timing floor and a tenant-first token bucket. That stops naive bots and nothing else. The
market's bar (reCAPTCHA at Typeform, Akismet/Turnstile at Gravity, captcha from Fillout Starter) is a stack:

| Layer | What it does | Default | Cost |
|---|---|---|---|
| Honeypot | hidden field must be empty | on, always | base |
| Timing floor | submit < 800 ms after first interaction is suspicious | on, always | base |
| Per-IP token bucket | 10/min/form/IP | on, always | base |
| Duplicate suppression | same `client_key` or same normalized email within N minutes | on | 0.5 d |
| Content heuristics | link count, language mismatch, known spam phrases in a free-text field | on, `log` only | 1 d |
| **Captcha adapter** | Cloudflare Turnstile (default, privacy-first) or reCAPTCHA; verified server-side, per-form toggle | **off** by default, one click on | 1.5 d |
| Close on limit / date | stops the form accepting; "response limit reached" page | tenant setting | 1 d |

**The rule that matters:** a tripped layer writes `status='spam'` and returns the **same success response** as a real
submission. A wall that announces itself is an invitation to tune against it — and the operator must never lose a real
response to a false positive, so `spam` is a filter in the admin, never a delete.

Captcha is off by default because it costs conversions; it is one toggle because the operator, not the platform, owns
that trade-off.

---

## 5. Distribution (003b)

### 5.1 The surface, and why it is mostly free here

Custom domains are a **paid** feature at Typeform (Enterprise), Tally (Pro) and Fillout (Business); for us a tenant
domain is an existing setting ([PUBLIC-ACCESS-MODEL](../2026-09-07/PUBLIC-ACCESS-MODEL.md)). So the distribution work is
not infrastructure — it is **entry points and metadata**:

| Entry point | What it is | Effort | Notes |
|---|---|---|---|
| **Canonical form URL** | `/f/{slug}` on the tenant's origin, resolving to a `form` layout | 1 d | the shareable thing; also the embed target |
| **Inline embed** | `<script src="…/embed.js" data-form="slug">` rendering an iframe | 1.5 d | iframe, not shadow-DOM injection: isolation, theming via the tenant's own origin, no CSS war |
| **Popup / slide-in / exit-intent** | the same embed with a trigger | 1 d | a **global** tenant setting (one popup, not one per form) — this is what Mailchimp/Sumo sell, and it is a trigger + storage of dismissal |
| **Share link + QR** | short link, QR PNG rendered server-side | 0.5 d | QR is table stakes (Wufoo, Jotform, Gravity all ship it) |
| **Prefill / hidden fields** | typed query params, allowlisted per form (`?utm_source=` auto, `?email=` opt-in) | 1.5 d | validates against the field schema; **never** trusts a hidden value as a computed input |
| **Multi-language form** | labels as locale maps, locale from path or `?lang` | 2 d | reuses the `isLocalizable` locale-map convention from content types (`packages/documents/src/schema.ts:16–28`) — fields are versioned once, labels resolve per locale |
| **Template gallery** | 8–12 vertical-shaped form seeds | 1.5 d | seeds, not code; the value is the *content*, and it is how 004's AI output gets a starting shape |

**Prefill needs one paragraph of rule.** A prefill value is **input**, never a claim: it must validate against the
field's schema and it is stored as respondent data with `meta.prefilled = ["email"]`. A prefill must not be usable to
pre-set a hidden price, a consent flag, or an answer the visitor cannot see — those are computed or collected, not
passed in. The allowlist is per form and defaults to UTM + page context only.

### 5.2 Partial and abandoned capture (D3 — a privacy decision first)

This is the category's best-paid feature: Typeform sells 1–3 "partial submit points" on every paid tier, Tally gates it
on Pro, Fillout on Business and in its "Conversion kit", Gravity on Elite, Formstack as progressive capture. It is also
the feature that turns a form into surveillance if it is implemented carelessly.

Design, in the order the decisions matter:

1. **Off by default, per form, with a visible notice.** The setting's description states plainly that partial answers
   are stored before submit, and the form renders a one-line notice when it is on. A visitor who cannot see that their
   half-finished answers are kept has not consented to it — and that is why this is a *tenant* decision with a *visible*
   consequence, not a platform default.
2. **Same row, earlier.** `status='partial'`, `client_key` stable per browser session, upserted as the visitor moves
   between steps (or after 30 s idle). Completion updates **the same row** to `submitted` and fills `submitted_at`;
   an abandoned partial simply stays. `parent_submission_id` remains reserved for the case where a partial was
   *never* the submission (an import or a migrated record) — the normal path never needs a second row.
3. **Same validation, reduced required-set.** A partial is validated for *type* and *known keys* only; `required` is
   not enforced until submit, so a partial is never a false "invalid submission".
4. **A shorter retention window by default** — 30 days for partials, 365 for completed — and the purge job covers both
   because it is one table ([RFC-FORM-001](RFC-FORM-001-BASE.md) §4).
5. **Never a marketing input.** A partial does not create or update a contact, does not enter an audience, and is not
   exportable in the contacts export. It exists for the operator to understand drop-off and to offer help.
6. **Resume needs a link, not magic.** Cross-session resume = a signed token emailed/SMS'd to the visitor on request
   ("finish your application") which re-opens the form at `meta.lastStep` for the same `client_key`. Same-session resume
   is free (the server upserts); cross-device resume is an explicit opt-in action by the visitor, which is also the
   only version that is defensible.

**The legal review this requires** is stated as a requirement, not skipped: partial capture of personal data before
consent is exactly the kind of processing a DPA conversation examines. The technical contract above (visible notice,
separate retention, no marketing use, opt-in resume) is designed to make that review answerable; it does not replace it.

### 5.3 Close conditions

| Condition | Where | Behaviour |
|---|---|---|
| Date/time window | form settings | closed page with a custom message |
| Response cap | form settings | same; the count is a cheap indexed query on the same table |
| Password | form settings | a gate before the form renders; the password is a tenant secret, not in the layout |
| Manual pause | form status | `archived` → 410-style page, submissions preserved |

Each of these already exists in the base as a status check; this section makes them **operator-facing settings** and
gives them a closed page the operator can edit — the "close forms on limit or date" line that is free at Tally and paid
at Typeform.

---

## 6. Submission operations (003b)

The base has a list, a detail view, a CSV and a delete. The market's operational bar (Jotform Tables, Fillout,
Formstack) is a small data tool, and it is where the operator actually spends time after launch:

| Capability | Design | Effort |
|---|---|---|
| **Filter + search** | status, date range, ending, any field (indexed JSONB path for the 3 most filtered fields, `->>` for ad-hoc) | 1.5 d |
| **Detail view** | fields resolved **against the submission's `form_version`**, with computed values, consent, meta, delivery status | 1 d |
| **Export** | streamed CSV (base) + XLSX; a saved export preset per form (columns, filters) | 1.5 d |
| **Bulk operations** | select → mark spam / delete / add tag | 1 d |
| **Per-submission timeline** | the `forms.submitted` event, the confirmation delivery, the webhook attempts, the payment state — one view | 1 d |
| **Retention + quota panel** | stored bytes, rows, oldest row, next purge, quota headroom | 1 d |
| **Notifications** | per-form recipient list, confirmation template picker, test-send | 0.5 d |

**Access control is document-level** ([FIELD-ACL](../2026-08-01/FIELD-ACL.md) product decision): an operator with write
access to the form document can read its submissions; there are no field-level ACLs. PII **masking** in list views
(email partially hidden, file links signed) is a UI rule, not a permission — it is there so a shared screen does not
leak a customer list.

---

## 7. Drop-off analytics: three events and one query

| Event | When | Dimensions |
|---|---|---|
| `form.viewed` | the form block mounts | org, form, version, page, locale, utm, sessionId, ipHash |
| `form.step_reached` | a step becomes current (`step` index) | + step |
| `forms.submitted` | the base event | + version, ending, duration |

Drop-off per step = `step_reached[n] − step_reached[n+1]` over the same window, computed in the analytics query layer
(the platform already stores attribution dimensions and has an admin `AnalyticsEventsAdmin`). **No new store, no new
pipeline, no vendor dashboard** — the events go through the public `POST /api/analytics/track` path that already exists.

Where partial capture is on (§5.2), the submission itself explains the abandonment ("left on step 2 with these three
answers"); where it is off, the event funnel still answers "where do they leave". Both are useful; the second is the one
that works without storing anything the visitor did not send.

---

## 8. Effort and sequence

| # | Workstream | Days | Depends on | Ships |
|---|---|---|---|---|| E1 | File ticket capability + presigned upload + finalize + asset document + private download + MIME/size checks | 3–4 | 001 | a file field that works |
| E2 | Payment field → `commerce.checkout` + settlement subscriber + publish gate | 2–3 | 001, commerce | money in a form without a second gateway |
| E3 | Signature, matrix, address, scale, repeater, section blocks | 3–4 | 001 B2 | catalogue depth |
| E4 | Spam stack: duplicate suppression, heuristics, captcha adapter, close rules | 2–3 | 001 B4 | a form that survives the internet |
| E5 | Consent confirm capability + double opt-in + eligibility flag | 2–3 | 001 B5, **COMMS-001** | marketing-legal leads |
| E6 | Distribution: `form` layout, embed script, popup, share/QR, prefill, i18n | 4–5 | 001 B6 | a form people find |
| E7 | Partial capture + resume link + close-page settings | 2–3 | 001 B4, E6 | abandoned-cart parity |
| E8 | Ops: filters, detail, export presets, bulk, timeline, retention/quota panel | 4–5 | 001 B6 | an operator can run 10k rows |
| E9 | Drop-off events + analytics view | 1.5 | 001 B5 | completion and drop-off |
| | **Total** | **≈14–20 d** (003a ≈8–11, 003b ≈8–11) | | |

**Acceptance — one operator, no JSON, no developer, no vendor:**

1. Build a form with a file upload, a signature and a payment, and publish it (the publish gate passes only because a
   checkout provider is configured).
2. Upload a 12 MB PDF as a visitor; the submission row holds an asset reference, not bytes; the file downloads only
   from admin through a signed URL that expires.
3. Pay through the form; the submission flips from `awaiting_payment` to `paid` from the provider webhook, with the
   amount the server computed.
4. Embed the form on the tenant's own site, trigger it as a slide-in, scan the QR from a phone.
5. Turn on partial capture; abandon at step 2; see the partial, its 30-day retention and its drop-off point — and
   verify it is **not** in the contacts export.
6. Ask a respondent to confirm by email; verify they are not marketing-eligible until they do, and that one-click
   unsubscribe writes both the unsubscribe and the suppression.
7. Filter 10k submissions by date and ending, export XLSX, bulk-mark 20 as spam, open one and see its full timeline.
8. Delete one person's data (row + asset) and prove the purge removed both.

---

## 9. Options

| Option | What it is | Cost | Verdict |
|---|---|---|---|
| **A. This RFC** | references for files/money/signature, a spam stack, distribution entry points, ops surface | ≈14–20 d | **Recommended.** Extends the base; adds no new write path. |
| **B. Inline base64 files in `data`** | no new capability | −2 d | **Rejected.** Every POST becomes a memory amplifier; quotas, deletion and scanning become impossible; exports bloat. |
| **C. A new payments integration in forms** | Stripe direct | −1 d | **Rejected.** Two money paths means two idempotency stories, two refund surfaces and a compliance review. |
| **D. Ship partial capture on by default** | "collect more leads" | 0 d | **Rejected.** §5.2 — it is the one feature where the default is a privacy position. |
| **E. Add Akismet/Cloudflare as required** | fewer spam rows | 0.5 d | **Rejected as a default.** It adds a third-party call to a public write path and costs conversions; captcha is a per-form toggle. |

**Falsifiers:**

1. If R2 presigned PUT cannot be scoped the way §3.2 assumes (object key + size + type + expiry), E1 is a **bucket
   policy** project, not a form project — check before scheduling.
2. If `commerce.checkout` cannot be created server-side for a known amount without a cart, E2 needs a commerce change
   and should be re-scoped with that owner present.
3. If the first vertical does not need any file type beyond images-on-a-page, **cut E1 to images only** and defer
   documents; it is the largest single cost in this RFC.
4. If partial capture's legal review comes back "not without explicit consent per field", E7 shrinks to *events only*
   (drop-off without stored answers) — which is a fine outcome and should be decided before E7 is scheduled, not after.

---

## 10. Non-goals

| Not building | Why |
|---|---|
| A second payments provider path | commerce owns money |
| Legal e-signature / identity verification | regulated, vendor-shaped |
| Live video answers, drawing pad, geolocation, lookup fields | vendor surfaces; no buyer asked |
| A drag-and-drop popup designer | one global popup with a trigger and a template |
| A form template marketplace | 8–12 seeds in the verticals; the market for 20k templates is a content business |
| Akismet/third-party spam as a hard dependency | captcha is a toggle; heuristics are local |
| Partial capture on by default | §5.2 |
| Field-level permissions on submissions | document-level access is the product decision |
| A BI/report builder | exports + the analytics admin; Jotform Tables is a separate product |

---

## 11. Risks

| Risk | Likelihood | Mitigation |
|---|---|---|
| **Upload abuse** (bytes, count, MIME, tenancy) | high | ticket-scoped, size re-checked, tenant prefix + quota, private by default, no public read |
| **No malware scanning** on day one | medium | containment + signed access; async scan before `available` when a vertical needs untrusted docs (§3.2) |
| **Payment state drifts** from the submission (webhook missed) | medium | settlement is commerce's state machine; the form reads it and a reconciliation sweep re-reads provider state |
| **Partial capture becomes a privacy incident** | medium | off by default, visible notice, separate retention, never a marketing input, legal review before E7 |
| **Popup/exit-intent annoys visitors and hurts the brand** | medium | one global popup, frequency cap, dismissal stored — Mailchimp learned this the expensive way |
| **Files make the storage bill a surprise** | high | per-tenant quota visible in admin, retention purge, files priced at cost not per response |
| **Spam heuristics false-positive a real lead** | medium | `spam` is a filter, never a delete; heuristics start in `log` mode |
| **Drop-off analytics leaks PII** | low | events carry dimensions, never answers; `ipHash` not `ip` |
| **Distribution surface forks the write path** | low | every entry point posts to the same `forms.submit` (program rule 2) |

---

## 12. Open questions

1. **Is the embed an iframe or native components?** Recommendation: **iframe** for v1 (isolation, no CSS war, works on any
   site); a native React/JS package is a later SDK decision.
2. **Where does the popup setting live** — tenant settings or the form? Recommendation: tenant settings with a form
   pointer, because one popup per site is the sane limit and the market's popup tools are site-level.
3. **Should a paid form's submission exist before payment?** Recommendation: **yes**, `awaiting_payment` — it is how the
   operator sees abandonment at the payment step, and it is how a webhook can settle a row that already exists.
4. **Per-submission tags?** Recommendation: defer; `ending` + status + filters cover v1. Jotform Tables is a different
   product.
5. **Do partials count against the response cap?** Recommendation: no — a cap counts completed submissions; partials are
   capped by bytes and retention instead.

---

## 13. Sources

**Repo (read at `43d4a6e`):** `domains/documents/assets/{binary,r2}.ts`, `domains/documents/routes/assets.ts`,
`domains/capabilities/{registry,routes}.ts`, `verticals/src/commerce/capabilities.ts`,
`domains/notifications/{ports,service,marketing-compliance}.ts`, `shared/retention.ts`,
`packages/documents/src/schema.ts` (locale maps), `workers/src/routes/public-routes.ts`,
`docs/2026-08-01/FIELD-ACL.md`.

**Vendor pages, fetched 2026-11-23:** Typeform, Tally, Jotform, Fillout, Formstack, Gravity Forms, Wufoo pricing pages
(see [FORM-BUILDER-MARKET-STUDY](FORM-BUILDER-MARKET-STUDY.md) §9 for the full list and what each one gates).

**Internal:** [RFC-FORM-000](RFC-FORM-000-PROGRAM.md) · [RFC-FORM-001](RFC-FORM-001-BASE.md) ·
[RFC-FORM-002](RFC-FORM-002-LOGIC-AND-COMPUTE.md) · [FORM-BUILDER-MARKET-STUDY](FORM-BUILDER-MARKET-STUDY.md) ·
[PUBLIC-ACCESS-MODEL](../2026-09-07/PUBLIC-ACCESS-MODEL.md) · [FIELD-ACL](../2026-08-01/FIELD-ACL.md) ·
[RFC-COMMS-001](RFC-COMMS-001-FOUNDATION.md).
