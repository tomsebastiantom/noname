# RFC — The collection layer: forms, and the loop they close

**Status:** **Draft — three decisions requested** (D1 build it as a platform layer, not an integration; D2 sequence after the contact record; D3 the non-goals)
**Date:** 2026-11-23
**Baseline:** `43d4a6e` — every "we have" claim below was read in source at this commit.
**Depends on:** [RFC-COMMS-001](RFC-COMMS-001-FOUNDATION.md) (the contact record — a form submission is the main way a
contact is created, so this RFC is its **input half**).
**Related:** [WHAT-ARE-WE](WHAT-ARE-WE.md) · [WORKFLOW-BUILDER](WORKFLOW-BUILDER.md) · [RFC-AGENTIC-OPERATING-LAYER](RFC-AGENTIC-OPERATING-LAYER.md) · [PUBLIC-ACCESS-MODEL](../2026-09-07/PUBLIC-ACCESS-MODEL.md) · [SPEC-DRIVEN-UI](../2026-07-25/SPEC-DRIVEN-UI.md)
**Re-cut 2026-11-23:** this RFC remains the **why** and the model. Its F1–F6 build plan is re-cut by risk into
[RFC-FORM-000](RFC-FORM-000-PROGRAM.md) → [RFC-FORM-001](RFC-FORM-001-BASE.md) (base) ·
[RFC-FORM-002](RFC-FORM-002-LOGIC-AND-COMPUTE.md) · [RFC-FORM-003](RFC-FORM-003-FIELDS-CAPTURE-OPS.md) ·
[RFC-FORM-004](RFC-FORM-004-AI-AUTHORING.md), with the feature evidence in
[FORM-BUILDER-MARKET-STUDY](FORM-BUILDER-MARKET-STUDY.md). Do not treat §6's dates as the plan; §7 maps them.

---

## 1. The loop we cannot close today

The operating-layer sentence is "the site, the transactions, the customer records and the messages, in one system"
([WHAT-ARE-WE](WHAT-ARE-WE.md) §1). Written as a loop, that is:

```
page (json-render)  →  ???  →  contact record  →  audience  →  message (email / SMS / push / inbox)
        ↑                                                              │
        └──────────────────── next page / offer ───────────────────────┘
```

**The `???` is the form.** It is how a business turns an anonymous visitor into a record it can address, segment and
message. Everything on both sides of it already exists in this repo: pages render from JSON, audiences membership is
event-driven, `notify()` sends on three channels, and delivery is logged. The conversion step between them does not.

What an operator does instead today: **Typeform or Tally or a Google Form** embedded in their site, a Zapier zap to
Mailchimp, and a spreadsheet to reconcile. Three subscriptions, a copy-paste, and the submission is **not a tenant
record** — it lives in someone else's database, under someone else's DPA, priced per response.

So this RFC is not "should we enter the form-builder market". It is the same answer the comms RFC gives: **the operator
must never need a vendor for the step between what their site shows and what their business knows.**

---

## 2. What already exists (code-verified)

The useful finding: a forms layer here is **mostly composition**, because the hard parts were built for other reasons.

| Piece we already have | Where | What it gives a form |
|---|---|---|
| **Content types** as seeded documents with field schemas | `packages/seeding/src/profiles/platform/demo-content-types.ts` (`notification_email`: `template_key`, `subject`, `spec`, `category`) | a `form` type is a seed row, not a new subsystem — the same shape as the email template type |
| **json-render** for storefront and admin UI | `@json-render/core` + `react` + `shadcn` 0.20 (client deps) | the form *is* a spec; rendering, theming and admin preview come from the same renderer |
| **Capabilities with publishable-key public access** | `workers/src/routes/public-routes.ts:43` (all `POST /api/capabilities/*` admitted), `verticals/src/commerce/capabilities.ts:244–249` (`publicAccess: "publishable-key"`), [PUBLIC-ACCESS-MODEL](../2026-09-07/PUBLIC-ACCESS-MODEL.md) | a public `forms.submit` needs **no edge change** — the transport is already anonymous-capable and the origin already validates the key per call |
| **Activity types + membership** | `domains/audiences/activity-registry.ts`, `verticals/src/commerce/activity-types.ts` (`commerce.order.paid` v1) | `forms.submitted` becomes a first-class activity, so "submitted the lead-magnet form" is an audience rule, not a copied list |
| **A rule evaluator** | `domains/audiences/rules.ts` (`evaluateCondition`, typed operators + field validation) | conditional fields and skip logic reuse it instead of a second rules engine |
| **`notify()`** | `domains/notifications/service.ts` | the confirmation email and the operator alert are one call each |
| **Outbound webhooks** | `domains/webhooks/outbound-router.ts` | forms can still feed HubSpot/Zapier when a customer insists |
| **Analytics ingest** | `domains/analytics` (server events, attribution dimensions) | completion and drop-off are events, not a vendor dashboard |
| **Machines** | `domains/machines` (versioned definitions, guards, idempotent transitions) | multi-step forms that need state and resume can be machines, not a new engine |

**What does not exist:** no `forms` domain (`grep` for submission/form finds nothing), no submissions table, no consent
ledger, no public submit capability, and no form field catalogue in the storefront renderer.

Two facts follow, and they drive the whole plan:

1. **The server side is small** — a table, a capability, an activity type and a fan-out.
2. **The client side is the real work** — a field catalogue, state binding, validation, and the submit action. That is
   the estimate's risk, not the database.

---

## 3. What the field sells

### 3.1 The eleven products, one line each

| Product | What it is | Entry price (2026-11-23) | Self-host |
|---|---|---|---|
| **Typeform** | design-led conversational forms, now "AI forms + automations" | Free 10 responses; **Basic $29–39** (100 responses); Plus $59–79 | ❌ |
| **Tally** | free-forever, Notion-simple builder for small teams | **Free unlimited** (fair use); Pro $24–29 | ❌ |
| **Jotform** | maximalist no-code data collection (forms, PDFs, signatures, payments) | Free 100 submissions; **Bronze $34–39** | ❌ |
| **Fillout** | unlimited seats, flat fee, aimed at teams priced out of Typeform | **Free 1,000 responses**; Starter $15 | ❌ |
| **Formbricks** | open-source survey/experience suite, data in your DB | Free CE; cloud paid | ✅ AGPLv3 |
| **HeyForm** | open-source conversational forms | **$15 cloud**; self-host free | ✅ AGPL-3.0 |
| **Google Forms** | free, ubiquitous, Workspace-native | **Free** | ❌ |
| **Paperform** | designer-grade forms that behave like documents, with payments | **Pro $49**; Business $124 | ❌ |
| **HubSpot forms** | lead-capture front door into Smart CRM | bundled with HubSpot | ❌ |
| **Kit forms** | creator/newsletter opt-ins wired to tags and automations | free tier, paid from ~$15 | ❌ |
| **Mailchimp forms** | signup/popup forms to grow an audience | Free 250 contacts / 500 sends | ❌ |

### 3.2 Capability matrix

Legend: ✅ shipped · ⚠️ partial/gated · ❌ absent · **U** unverified.

| Capability | Us | Typeform | Tally | Jotform | Fillout | Formbricks | HeyForm | Google | Paperform | HubSpot | Kit | Mailchimp |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| File upload | ❌ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | **U** | ❌ | ❌ |
| Payments | ❌ | ✅ | ✅ | ✅ | ✅ | ❌ | ✅ | ❌ | ✅ | ⚠️ | ⚠️ | ❌ |
| Signature | ❌ | ✅ | ✅ | ✅ | ✅ | ❌ | ✅ | ❌ | ✅ | ❌ | ❌ | ❌ |
| Branching / skip logic | ❌ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ❌ | ❌ |
| Multi-step | ❌ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ⚠️ | ✅ | ✅ | ❌ | ❌ |
| Quiz / scoring / calc | ❌ | ✅ | ✅ | ✅ | ✅ | ⚠️ | ✅ | ⚠️ | ✅ | ❌ | ❌ | ❌ |
| Partial / abandoned capture | ❌ | ⚠️ | ⚠️ | ⚠️ | ⚠️ | ✅ | ❌ | ❌ | **U** | ❌ | ❌ | ❌ |
| Save & resume | ❌ | ❌ | ❌ | ✅ | ✅ | ⚠️ | ❌ | ⚠️ | **U** | ❌ | ❌ | ❌ |
| CSV export | ❌ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ⚠️ | ⚠️ |
| REST API | ❌ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Arbitrary webhook | ⚠️ platform webhooks | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ⚠️ | **U** | ⚠️ | ❌ | ❌ |
| Consent + double opt-in | ❌ | ⚠️ | ⚠️ | ⚠️ | ⚠️ | ⚠️ | ⚠️ | ❌ | ⚠️ | ✅ | ✅ | ✅ |
| Captcha / honeypot | ❌ | ✅ | ✅ | ✅ | ⚠️ | ⚠️ | ✅ | ⚠️ | ✅ | ✅ | ⚠️ | ⚠️ |
| Inline + popup embed | ❌ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ⚠️ | ✅ | ✅ | ✅ | ✅ |
| Custom domain | ✅ per tenant | ✅ | ✅ | ⚠️ | ⚠️ | ✅ | ✅ | ❌ | ⚠️ | ✅ | ✅ | ❌ |
| Multi-language | ⚠️ content locales | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ❌ | **U** | ⚠️ | ❌ | ❌ |
| Tenant / workspace model | ✅ | ✅ | ✅ | ✅ | ✅ | ⚠️ | ✅ | ⚠️ | ✅ | ✅ | ✅ | ✅ |
| Self-host | ✅ is the product | ❌ | ❌ | ❌ | ❌ | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ |
| Submission is **your** record | ✅ by design | ❌ | ❌ | ❌ | ❌ | ✅ | ✅ | ❌ | ❌ | ⚠️ CRM | ⚠️ | ⚠️ |

### 3.3 What the category has that a CMS "contact us" form does not

1. **Structured fields with real validation** — file upload with quotas, payment fields, e-signature, rating/scale,
   address; not a `<form>` and a mailer.
2. **Branching and multi-step** — one form serves many segments instead of many pages.
3. **Scoring and calculation** — quiz outcomes and price calculators need a rules runtime.
4. **Partial/abandoned capture** — Typeform and Fillout explicitly sell "collect answers before submit"; it is the
   category's biggest revenue feature and it needs a submission row that exists before the form is finished.
5. **Spam defence as a stack** — captcha, honeypot, duplicate prevention, close-on-limit.
6. **Consent and double opt-in** — HubSpot and Kit ship it natively; it is the compliance surface, not a checkbox.
7. **Response analytics** — drop-off, completion rate, traffic source, UTM attribution.

### 3.4 Where an embedded layer wins structurally

- **Tenant identity is free.** Every external tool needs hidden fields and a per-form key to learn *which tenant, site,
  page and session* a submission belongs to. Here the submission arrives through the tenant's own domain and edge-bound
  `org_id` — no field plumbing, no key sprawl.
- **Per-tenant domains and theming are already real.** Typeform puts custom domains on Plus; Paperform charges +$20/mo;
  Mailchimp has none. For us it is a tenant setting that already exists.
- **The message side is already built.** Typeform's "Contacts & Automations" is a +$25–75/mo add-on; here the
  confirmation email, the operator alert, the digest and the delivery log already exist.
- **One DPA, one retention rule.** Submissions live in the same Postgres as everything else, so "delete this person's
  data" is one query, not an export from three vendors.
- **No per-response metering.** The field prices on responses/seats/workspaces; for us a submission is a row.

---

## 4. Gap analysis

Classes: **S** structure · **F** form semantics · **L** lead/consent · **O** ops.

| # | Gap | Class | What it breaks | Effort |
|---|---|---|---|---|
| 1 | No `form` content type (fields + presentation + settings) | S | there is nothing to render or validate | 1–2 d |
| 2 | No `form_submissions` table | S | a submission has nowhere to live | 1 d |
| 3 | No public submit capability | S | a visitor cannot submit without a JWT | 2 d |
| 4 | No form field catalogue in the renderer | F | no text/email/select/file fields to bind | 3–5 d (the estimate's risk) |
| 5 | No conditional/multi-step | F | one long form for every segment | 2–3 d (reuse `evaluateCondition`) |
| 6 | No partial/abandoned capture | F | the funnel ends at "did they submit", not "where did they leave" | 2–3 d |
| 7 | No consent ledger / double opt-in | L | marketing to someone who never confirmed — a legal problem, not a UX one | 2–3 d |
| 8 | No contact record to attach a submission to | L | an email in a JSON blob is not addressable; broadcast/drip cannot target it | **COMMS-001** |
| 9 | No spam defence | O | the first public form is a spam sink | 1–2 d |
| 10 | No file upload path | O | the most-requested field type behind "email" | 2–3 d (documents assets exist) |
| 11 | No submission admin (list, filter, export, delete) | O | the operator cannot read what was collected | 2–3 d |
| 12 | No form-level analytics | O | completion rate is invisible | 1–2 d (reuse analytics ingest) |

---

## 5. What we build

### 5.1 The model — a form is content, a submission is a record

```
form (content document)                     form_submissions (table)
  template_key, title, description            id, org_id, form_id, form_version
  fields[]: { key, type, label, required,      contact_id (nullable*), user_id (nullable)
              options?, validation?, visibleIf } data jsonb, status partial|submitted|spam|deleted
  spec: json-render presentation               meta { pageKey, locale, utm, referrer, sessionId, ipHash }
  settings { successRedirect, consentText,     consent_at, consent_version, confirmed_at
             doubleOptIn, notifyEmails,        created_at, submitted_at
             rateLimit, closeAfter }
```

\* `contact_id` points at `comms_contacts` from [RFC-COMMS-001](RFC-COMMS-001-FOUNDATION.md) — **not a
second contact table**. This is the join that makes forms useful: the submission creates or updates the same record the
message layer addresses, suppresses and segments.

`form_version` is the document version at submit time, so a submission is always interpretable even after the form is
edited — the same discipline the evidence ledger uses.

### 5.2 The public path (no new transport)

`POST /api/capabilities/forms.submit` with the tenant's publishable key. Verified facts that make this cheap:

- the edge **already** admits every `POST /api/capabilities/*` without a JWT (`public-routes.ts:43`);
- the origin **already** enforces `requirePublicActor` per capability, and commerce uses exactly this pattern
  (`publicAccess: "publishable-key"`, `capabilities.ts:244–249`);
- so the form path is a **capability descriptor + a handler**, not a new public route, a new key type or an edge change.

The handler: resolve the published form → validate `data` against `fields` (server-side, never trust the client) →
honeypot + rate limit (comms throttle bucket) → upsert contact from the email/phone field **only if consent** → insert
submission → fan out (§5.3). It returns a minimal `{ submissionId, next }`; no form data is echoed back.

### 5.3 Fan-out on submit — one place, four effects

| Effect | Mechanism | Why |
|---|---|---|
| Add to an audience | `processActivity({ type: "forms.submitted", version: 1, subjectUserId })` after registering the activity type | makes "submitted the lead magnet" a **segment rule**, which is what the builder and broadcasts consume |
| Confirm to the respondent | `notify()` with a `form.submitted` trigger | the message layer already owns preferences and compliance |
| Alert the operator | `notify()` to the tenant's notify address (form setting) | the "you have a lead" email is the feature most operators actually want |
| Notify the outside world | `eventBus` → outbound webhook + analytics event | Zapier/HubSpot parity for tenants who already live there |

Ordering matters: contact upsert **first**, then activity, then messages. If the messages are enqueued before the contact
exists, a later suppression or preference change cannot retroactively protect the send.

### 5.4 Conditional fields without a second rules engine

`visibleIf` is evaluated by the **audiences** `evaluateCondition` (`domains/audiences/rules.ts`) — already typed, already
operator-validated (`equals`, comparisons), already tested. A form's field visibility is a much smaller problem than
audience rules, so reusing it is not a compromise; it is the reason the estimate is days and not weeks.

Multi-step is a `steps[]` array in the spec plus client state; only forms that need **persistence across sessions**
(quote requests, applications) become a `machines` instance. Do not build a second state engine for a two-step newsletter
form.

### 5.5 Consent and double opt-in

`consent_at` + `consent_version` (the exact text shown) are written on submit; `confirmed_at` only after the token link
is opened. Until then the contact is **not** eligible for marketing broadcasts — the preference evaluator already has
that shape (`categories.marketing`), so the gate is a flag, not new logic. The confirmation email is a `notification_email`
template, which means it is editable, localized and previewable on day one.

This is the single most legally valuable item in the RFC and the cheapest: two columns, one token endpoint, one template.

### 5.6 Partial submissions — explicitly phase 2

Partial capture needs: a client-side `submissionKey`, an upsert on every step, a retention window, and a "delete partials"
policy. That is a privacy decision before it is a feature. Ship forms complete-first, then add partials behind a tenant
setting, with a 30-day purge and the same `deleted` status the admin uses.

---

## 6. Sequence, effort, acceptance

| # | Workstream | Days | Depends on | Ships |
|---|---|---|---|---|
| F0 | **Contact record** ([COMMS-001](RFC-COMMS-001-FOUNDATION.md)) | 34 | — | the recipient a submission attaches to |
| F1 | `form` content type + admin editor + renderer field catalogue | 5–7 | — | an authorable, previewable form |
| F2 | `form_submissions` + `forms.submit` capability + validation + honeypot/rate limit | 3–4 | F1 | a public form that stores a submission |
| F3 | Fan-out: contact upsert, `forms.submitted` activity, confirmation + operator notify, webhook, analytics | 2–3 | F0, F2 | the loop closes |
| F4 | Consent ledger + double opt-in + confirmation template | 2–3 | F3 | marketing-eligible contacts only |
| F5 | Submission admin (list/filter/export/delete) + completion analytics | 3–4 | F2 | the operator can use what was collected |
| F6 | Enrichment: file upload, conditional fields, multi-step | 4–6 | F1 | parity with Tally/Fillout on the fields that matter |
| **Total** | | **≈ 3–4 weeks** | after F0 | |

**Pass bar** — one tenant, no developer, no vendor:

1. The operator publishes a form on a page, with name + email + a consent checkbox.
2. A visitor submits it anonymously; the submission appears in admin with the page, locale and UTM source.
3. The visitor receives a confirmation email; **they are not eligible for a marketing broadcast until they confirm**.
4. The submission adds them to the audience "newsletter", and a broadcast to that audience reaches them.
5. The operator hits the response limit they set and the form closes itself.

If (1)–(5) hold, then "page → form → contact → audience → message" is one system, and the Typeform + Zapier + Mailchimp
stack has no remaining job.

---

## 7. Options

| Option | What it is | Cost | Verdict |
|---|---|---|---|
| **A. Build the layer** | F0–F5 over ~3–4 weeks (F0 shared with comms) | 1 engineer | **Recommended.** The only option where a submission is a tenant record and the message side is already attached. |
| **B. Embed Typeform/Tally** | iframe + webhook into our audience | 1 week to integrate | **Rejected.** The submission lives in their DB (their DPA, their retention), tenant identity is hidden-field plumbing, forms are priced per response, and the "no per-tenant key sprawl" property is lost. The one thing it buys — a polished field UI — is the part we must own to keep the design system coherent. |
| **C. A vendor per feature** | Typeform for forms, Zapier for routing, Mailchimp for follow-up | 0 build | **Rejected.** This is the status quo the platform exists to replace, and it is exactly what [WHAT-ARE-WE](WHAT-ARE-WE.md) says we are not: a fifth subscription. |
| **D. Build forms before the contact record** | F1–F2 first | 1 week | **Rejected as a sequence.** It produces a form whose submissions cannot be messaged — the feature looks done and is not. |

**Falsifiers:**

1. If the field catalogue turns out to need a component per field type and there is no `@json-render/shadcn` input
   primitive, F1 doubles — verify that first (1 hour) before committing the estimate.
2. If the first vertical needs **payments inside the form**, stop and route through `commerce.checkout` instead of adding
   a payment field; a second payment path is a compliance problem.
3. If more than one vertical asks for **quiz scoring**, promote it from non-goal to F6 — the rules engine already exists.

---

## 8. Non-goals

| Not building | Why | What we do instead |
|---|---|---|
| A form-builder *product* for other businesses | same rule as comms: we are not selling the layer | it ships inside every vertical |
| Payments inside forms | `commerce.checkout` already owns money, idempotency and refunds | "form → product/checkout" link |
| E-signature | regulated, vendor-shaped (DocuSign) | defer; export the submission |
| PDF generation from submissions | not a conversion problem | webhook/export |
| Quiz scoring in v1 | no vertical asked yet | F6 if two ask |
| A separate contact table | two contact records is how "delete my data" fails | reuse `comms_contacts` |
| Per-response pricing, seats, workspaces | we are the platform, not a meter | tenant plan only |

---

## 9. Risks

| Risk | Likelihood | Mitigation |
|---|---|---|
| **Spam floods the first public form** | high | honeypot + per-IP/per-tenant token bucket before F2 ships; captcha adapter as a setting, not a default |
| **PII in submissions outlives its purpose** | medium | `status=deleted` + retention window per tenant (the platform already has retention primitives) |
| **Consent text changes after collection** | medium | store `consent_version` with `consent_at`; never re-derive consent from the current text |
| **Field catalogue becomes a second design system** | medium | extend the existing catalog + `@json-render/shadcn`; no bespoke field components in verticals |
| **Partial submissions bloat and privacy** | medium | phase 2, tenant setting, 30-day purge |
| **Forms become the new Zapier** (everyone wires webhooks instead of audiences) | low | make the audience + notify path the default in the UI; webhooks are the escape hatch |

---

## 10. Open questions

1. **Consent model** — one checkbox for "marketing", or per-purpose consent (newsletter vs product updates)? Recommendation:
   per-purpose, because the preference evaluator already speaks in categories.
2. **Anonymous submissions** — do we create a contact for someone who submits without an account, or only a submission?
   Recommendation: contact, with `userId` null — otherwise the next message has nowhere to go.
3. **Who owns the form definition** — the tenant, or the vertical package (a "contact us" form seeded per vertical)?
   Recommendation: both — vertical seeds a default, tenant edits.
4. **Deletion semantics** — does deleting a form delete its submissions? Recommendation: no; archive the form, keep the
   records, and offer an explicit purge.
5. **File upload storage** — the documents asset store, or a separate bucket? Recommendation: documents assets, so
   retention and access control stay in one place.

---

## 11. Sources

**Repo (read at `43d4a6e`, 2026-11-23):** `packages/workers/src/routes/public-routes.ts`,
`packages/verticals/src/commerce/{capabilities,activity-types}.ts`, `packages/server/src/domains/audiences/{rules,service}.ts`,
`packages/server/src/domains/notifications/service.ts`, `packages/seeding/src/profiles/platform/demo-content-types.ts`,
`packages/client/package.json`.

**Vendor pages, fetched 2026-11-23:**

- Typeform — [pricing](https://www.typeform.com/pricing) · [forms](https://www.typeform.com/forms/)
- Tally — [pricing](https://tally.so/pricing) · [features](https://tally.so/features)
- Jotform — [pricing](https://www.jotform.com/pricing/) · [features](https://www.jotform.com/features/)
- Fillout — [pricing](https://www.fillout.com/pricing)
- Formbricks — [pricing](https://formbricks.com/pricing) · [licence](https://formbricks.com/docs/self-hosting/advanced/license)
- HeyForm — [pricing](https://heyform.net/pricing) · [repo](https://github.com/heyform/heyform)
- Google Forms — [product](https://workspace.google.com/products/forms/) · [API](https://developers.google.com/workspace/forms/api/guides)
- Paperform — [pricing](https://paperform.com/pricing/)
- HubSpot — [forms](https://www.hubspot.com/products/forms)
- Kit — [pricing](https://kit.com/pricing) · [forms](https://kit.com/features/forms)
- Mailchimp — [pricing](https://mailchimp.com/pricing/marketing/) · [lead gen](https://mailchimp.com/solutions/lead-generation-platform/)

**Internal:** [RFC-COMMUNICATION-LAYER](RFC-COMMUNICATION-LAYER.md) · [WHAT-ARE-WE](WHAT-ARE-WE.md) ·
[WORKFLOW-BUILDER](WORKFLOW-BUILDER.md) · [PUBLIC-ACCESS-MODEL](../2026-09-07/PUBLIC-ACCESS-MODEL.md) ·
[SPEC-DRIVEN-UI](../2026-07-25/SPEC-DRIVEN-UI.md)
