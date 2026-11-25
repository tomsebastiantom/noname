# Form builders, read as a market: every feature, and what each one costs to own

**Status:** Evidence base for the form-builder RFC program ([RFC-FORM-000](RFC-FORM-000-PROGRAM.md)).
**Date:** 2026-11-23. **Prices and limits read from vendor pricing pages on 2026-11-23** (list prices, USD, not
discounted; "annual" means billed yearly where the vendor shows both).
**Question:** if we build a form builder into this platform, which of the market's features matter, which are
vanity, and which are structurally ours?

---

## 1. The one-paragraph version

The form-builder category is **feature-saturated and outcome-fragmented**. Every vendor sells the same field
catalogue, the same conditional logic, the same "connect to 500 apps". What differs is the **meter**: responses,
forms, seats, fields, storage, views, or actions. What no vendor does is finish the loop — a submission becomes a
**contact record**, that contact becomes an **audience**, that audience receives **mail or SMS**, and the same
segment changes **what a visitor sees next**. They hand the submission to Zapier and sell you a contact add-on.
That gap is not a feature gap we need to close one line at a time; it is the platform we already run. So the
strategy is: build the **base** to the table-stakes bar, then spend the feature RFCs on the four places the market
actually charges money — **logic depth, data capture depth, distribution/conversion, and submission operations** —
and win on the thing nobody sells: the closed loop.

---

## 2. The field, priced (one line each)

| Product | What it is | Free tier | Paid entry | Meter that prices you |
|---|---|---|---|---|
| **Typeform** | design-led conversational forms, now "AI forms + automations" | 10 responses/mo, unlimited forms | **Basic $29/mo** (100 resp), Plus $59, Business $99; Talent $169; Growth Flow $349 | **responses per month** (£29 buys 100) |
| **Tally** | free-forever Notion-simple builder, EU-hosted | **unlimited forms + submissions** (fair use) | **Pro $24/mo**, Business $74 | features, not responses |
| **Jotform** | maximalist no-code data collection (forms, PDFs, signatures, payments, apps) | Starter: 5 forms, 100 submissions/mo, 100 fields/form | **Bronze $34/mo** annual (1,000 subs, 25 forms), Silver $39, Gold $99 | **monthly submissions + forms + fields + storage** |
| **Fillout** | flat-fee, unlimited seats, 50+ field types, workflows | Free: 1,000 responses/mo, unlimited forms/seats | **Starter $15/mo** (2,000), Pro $40 (5,000), Business $75 (**unlimited**) | responses per month |
| **Google Forms** | free, Workspace-native, structurally simple | **free, no published response cap** | bundled in Workspace | nothing (stickiness via Drive/Sheets) |
| **Microsoft Forms** | free with a Microsoft account, bundled in M365 | **free** | bundled in M365 | nothing (stickiness via Excel/OneDrive) |
| **Formstack** | secure/regulated data collection + documents + e-sign | none (14-day trial) | **Forms $83/mo** annual (1 builder, 25 forms, **1,000 submissions per form**, 2 GB); Suite $250 | seats + submissions/form |
| **Gravity Forms** | WordPress plugin, the pro-form standard for WP agencies | none (WordPress plugin) | **Basic $59/yr**, Pro $159/yr, Elite $259/yr | sites + add-on tier |
| **Wufoo** | the veteran forms tool, now SurveyMonkey | 5 forms, 100 entries, **10 fields** | **Starter $16.25/mo** annual (1,000 entries), Pro $33.25, Advanced $83.25, Ultimate $210 | entries/mo + fields + users |
| **Formbricks** | open-source survey/experience suite, data in your DB | **Community Edition free (AGPLv3), self-hosted** | quoted annual licence, priced by **responses + workspaces**, unlimited seats | responses/year + workspaces |

Two anchors fall out of that table. **The price of a response is a design choice, not a cost**: Typeform charges
~$0.29/response at Basic while Tally and Google charge nothing and Fillout's $75 tier is unlimited. And
**every single paid vendor meters something** — which means "no per-response metering" is a real differentiator,
not a marketing line, as long as we can actually afford to run it (see [RFC-FORM-003](RFC-FORM-003-FIELDS-CAPTURE-OPS.md) §scale).

---

## 3. The capability matrix

Legend: ✅ shipped · ⚠️ partial, gated, or only on a higher tier · ❌ absent · **U** unverified from public pages.
"Us" is measured at baseline `43d4a6e` and is the honest starting position — see
[RFC-FORM-001](RFC-FORM-001-BASE.md) §2.

| Capability | Us | Typeform | Tally | Jotform | Fillout | Google | MS Forms | Formstack | Gravity | Wufoo | Formbricks |
|---|---|---|---|---|---|---|---|---|---|---|---|
| **Field catalogue** | | | | | | | | | | | |
| Text / long text / email / number / date | ❌ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Choice (radio / checkbox / dropdown) | ❌ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Rating / scale / NPS / Likert / ranking | ❌ | ✅ | ✅ | ✅ | ✅ | ⚠️ | ✅ | ✅ | ✅ | ⚠️ | ✅ |
| File upload | ❌ | ✅ (1–4 GB by tier) | ✅ (10 MB; unlimited on Pro+) | ✅ | ✅ (20 MB; 1 GB+ on Business) | ✅ (Drive) | ✅ (OneDrive) | ✅ (2 GB) | ✅ | ✅ (25 MB/field, 100 MB/form) | ✅ |
| Payments | ❌ | ✅ Stripe | ✅ Stripe/PayPal | ✅ many | ✅ | ❌ | ❌ | ✅ | ✅ Stripe/PayPal/Square | ✅ 9 gateways | ❌ |
| E-signature | ❌ | ✅ | ✅ | ✅ | ✅ (Starter+) | ❌ | ❌ | ✅ (Suite) | ✅ Elite add-on | ⚠️ via DocuSign | ❌ |
| Address / phone / URL / matrix grid | ❌ | ✅ | ✅ | ✅ | ✅ | ⚠️ | ⚠️ | ✅ | ✅ | ✅ | ✅ |
| Calculated fields / quiz scoring | ❌ | ✅ | ✅ | ✅ | ✅ | ⚠️ quizzes | ⚠️ quizzes | ✅ | ✅ Quiz add-on | ⚠️ | ⚠️ |
| **Logic** | | | | | | | | | | | |
| Conditional show/hide | ❌ | ✅ | ✅ (free) | ✅ | ✅ (free) | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Branching / skip / multi-page | ❌ | ✅ | ✅ | ✅ | ✅ (free) | ✅ branching | ✅ branching + sections | ✅ | ✅ | ✅ | ✅ |
| Answer piping / recall | ❌ | ✅ | ✅ (free) | ✅ | ✅ (free) | ❌ | ❌ | ✅ | ✅ | ⚠️ | ⚠️ |
| Multiple endings / outcome pages | ❌ | ✅ | ✅ | ✅ | ✅ (Starter+) | ❌ | ⚠️ | ✅ | ✅ | ✅ | ✅ |
| Pre-fill / hidden fields / UTM | ❌ | ✅ | ✅ | ✅ | ✅ (free) | ⚠️ URL params | ❌ | ✅ | ✅ | ✅ | ✅ |
| **Distribution** | | | | | | | | | | | |
| Inline embed | ❌ | ✅ | ✅ | ✅ | ✅ (free) | ✅ iframe | ✅ | ✅ | ✅ | ✅ | ✅ |
| Popup / slide-in / exit-intent | ❌ | ✅ (paid) | ❌ | ✅ | ⚠️ | ❌ | ❌ | ⚠️ | ⚠️ | ❌ | ✅ |
| Custom domain / subdomain | ✅ per tenant | ✅ subdomain; domain Enterprise | ✅ Pro | ⚠️ | ✅ Business | ❌ | ❌ | ✅ | ⚠️ (WP site) | ❌ | ✅ |
| QR code / short link | ❌ | ✅ | ✅ | ✅ | ✅ | ⚠️ | ⚠️ | ✅ | ✅ | ✅ | ✅ |
| Multi-language form | ⚠️ content locales | ✅ | ✅ 45+ (free) | ✅ | ✅ | ❌ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Template gallery | ❌ | ✅ | ✅ | ✅ 20k+ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ 400+ | ✅ |
| **Submissions & data** | | | | | | | | | | | |
| CSV / XLSX export | ❌ | ✅ | ✅ | ✅ | ✅ | ✅ Sheets | ✅ Excel | ✅ | ✅ | ✅ | ✅ |
| REST API + webhooks | ⚠️ platform webhooks | ✅ | ✅ | ✅ | ✅ | ✅ API | ⚠️ Graph | ✅ | ✅ | ✅ | ✅ (free) |
| Email notification to operator | ⚠️ `notify()` | ✅ | ✅ (free) | ✅ | ✅ (Starter+) | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Confirmation / follow-up email to respondent | ⚠️ `notify()` | ✅ | ✅ (paid) | ✅ | ✅ (Starter+) | ✅ | ⚠️ | ✅ | ✅ | ✅ double opt-in | ✅ |
| Partial / abandoned capture | ❌ | ✅ (paid, 1–3 points) | ✅ Pro | ⚠️ | ✅ Business / Conversion kit | ⚠️ draft 30 d | ❌ | ✅ progressive capture | ✅ Elite | ❌ | ✅ |
| Save & resume | ❌ | ❌ | ❌ | ✅ | ✅ (free) | ⚠️ 30-day draft | ❌ | ✅ | ⚠️ | ❌ | ⚠️ |
| PDF of a submission | ❌ | ⚠️ | ⚠️ | ✅ | ✅ (free) | ❌ | ❌ | ✅ (Documents) | ⚠️ Gravity PDF | ⚠️ | ❌ |
| Response analytics / drop-off | ⚠️ analytics ingest | ✅ Business+ | ✅ Pro+ | ✅ | ✅ Business | ✅ charts | ✅ charts | ✅ | ✅ | ✅ | ✅ (core) |
| **Trust & control** | | | | | | | | | | | |
| Captcha / honeypot / duplicate prevention | ❌ | ✅ reCAPTCHA | ✅ (free) | ✅ | ✅ (Starter+) | ⚠️ | ⚠️ | ✅ | ✅ Akismet/Turnstile | ✅ | ⚠️ |
| Consent + double opt-in | ❌ | ⚠️ | ⚠️ | ⚠️ | ⚠️ | ❌ | ❌ | ✅ | ✅ | ✅ | ⚠️ |
| Roles / permissions / audit log | ✅ platform-wide | ✅ Enterprise | ✅ Pro | ✅ | ⚠️ Team/Enterprise | ⚠️ Workspace | ✅ M365 | ✅ | ⚠️ | ✅ | ✅ licensed |
| SSO | ✅ ZITADEL | ✅ Enterprise | ❌ | ✅ Enterprise | ✅ Enterprise | ✅ Workspace | ✅ | ✅ Enterprise | ⚠️ | ✅ | ✅ licensed |
| Data residency / retention window | ⚠️ platform primitives | ✅ Enterprise | ✅ Business (retention) | ✅ Enterprise | ⚠️ SLA on request | ✅ | ✅ | ✅ | ⚠️ | ⚠️ | ✅ self-host |
| **The closed loop** | | | | | | | | | | | |
| Submission is **your own** record | ✅ by design | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ⚠️ CRM | ⚠️ WP DB | ❌ | ✅ self-host |
| Submission → **contact record** | ⏳ COMMS-001 | ⚠️ Contacts add-on | ❌ | ❌ | ❌ | ❌ | ❌ | ⚠️ CRM | ❌ | ⚠️ | ⚠️ |
| Submission → **audience segment** | ✅ audiences engine | ⚠️ add-on | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| Segment → **email / SMS / in-app** | ✅ `notify()` | ⚠️ add-on +$25–75 | ⚠️ SMTP only | ❌ | ⚠️ respondent email | ❌ | ❌ | ⚠️ | ⚠️ | ✅ SurveyMonkey | ⚠️ |
| Segment → **what the page shows** | ✅ experiences | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| One DPA, one deletion query | ✅ | ❌ | ❌ | ❌ | ❌ | ⚠️ | ⚠️ | ❌ | ⚠️ | ❌ | ✅ self-host |

Read the last block as the whole argument. The columns where we are alone are exactly the columns no form
vendor can copy without becoming a different product: they would have to own the CMS, the audience engine and the
message channel. The columns where we are empty are the ones that are **days of work each**, because the
primitives underneath them already exist ([RFC-FORM-001](RFC-FORM-001-BASE.md) §2).

---

## 4. What each block of the matrix actually costs us

Effort is engineering days, one engineer, including tests but not including waiting on review.

| Block | Market expectation | Our position | What we must build | Rough size |
|---|---|---|---|---|
| Field catalogue | 50+ types is Fillout's headline; Jotform gates *fields per form* (100 free → 1,000 Gold); Wufoo gates **10 fields** on free | zero field components; `Input`/`Label` primitives only | a catalog field component per type, flat props, `$bindState` | **RFC-001**: 13 types, 6–9 d |
| Logic | conditional show/hide is free everywhere; calculations and scoring are the paid line | `evaluateCondition` exists in audiences; no form surface | reuse the rules engine, a cross-field expression set, steps | **RFC-002**: 6–10 d |
| Distribution | custom domain is a paid feature at Typeform (Enterprise), Tally (Pro), Fillout (Business); popups are paid | per-tenant domains already real; no embed endpoint or SDK surface | embed entry point, share links, QR, prefill context | **RFC-003**: 6–9 d |
| Data & conversion | partial capture is the category's best-paid feature (Typeform paid, Tally Pro, Fillout Business, Gravity Elite) | documents assets + `notify()` + webhooks + analytics all exist | submission admin, export, retention, partial capture, close rules | **RFC-003**: 8–12 d |
| Trust | captcha + double opt-in + retention are table stakes for anyone collecting leads in the EU | analytics/audit/retention primitives exist; no consent ledger | consent block, honeypot/rate limit, captcha adapter, retention policy UI | **RFC-003**: 6–9 d |
| AI authoring | now table stakes: Typeform AI, Jotform AI form builder, Fillout Zite, Google/Microsoft Copilot | `ai-generation` domain exists | prompt → form spec, with operator review | **RFC-004**: 3–5 d |

The trap to name out loud: **"50+ field types" is not the bar we should chase.** Fillout's own pricing page
gates the *useful* ones (signatures, payments, custom endings) behind Starter, and Jotform's field count is a
gate, not a feature. We should ship the **thirteen fields real operators use**, then add types only when a
vertical's acceptance test needs one.

---

## 5. The five things the market actually charges for

Ranked by how often they appear as the reason to upgrade, across the ten vendors read here.

1. **Responses.** Seven of ten meter them. This is the single most common paywall and the one we structurally do
   not have — *provided the submission path is cheap* (see [RFC-FORM-000](RFC-FORM-000-PROGRAM.md) §4).
2. **Partial / abandoned capture.** Typeform sells it on every paid tier (1–3 "partial submit points"), Tally on
   Pro, Fillout on Business, Gravity on Elite, Formstack as "progressive data capture". Nobody gives it away.
3. **Branding removal + custom domain.** Typeform (Plus), Tally (Pro), Fillout (Business), Jotform (paid), Wufoo
   (Starter). For us the domain is a tenant setting that already exists, which is why this is nearly free.
4. **Logic depth.** Show/hide is free; **calculation, scoring, piping and multiple endings** are what the paid
   tiers carry. The line is not "logic" — it is "computed answers".
5. **File upload.** Free at Tally (10 MB), gated by size almost everywhere else (Wufoo 25 MB/field, Fillout 20
   MB→1 GB, Typeform 1 GB→4 GB, Formstack 2 GB). It is a storage line item, so we should price it as storage,
   not as a feature.

And the one thing they *all* get wrong: **the record does not belong to the business.** Tally and Formbricks are
the only two where it plausibly does (both self-hostable); everywhere else the submission is a row in a vendor's
database under the vendor's DPA, and the "integration" is a copy to somewhere else.

---

## 6. Where we are structurally different (not better — different)

| Their structural position | Ours |
|---|---|
| Form is the product; the site is somewhere the form is embedded | The site is the product; the form is a block in it |
| Tenant identity arrives as hidden fields plumbed by the customer | Tenant identity is resolved at the edge from the host — a submission cannot be attributed to the wrong tenant |
| Custom domain is a paid add-on | Per-tenant domain already exists ([PUBLIC-ACCESS-MODEL](../2026-09-07/PUBLIC-ACCESS-MODEL.md)) |
| Messaging is an add-on priced per action (Typeform Contacts & Automations, +$25–75/mo) | `notify()` + delivery log + preferences are the platform |
| Segmenting respondents means exporting to a CRM | Audiences are event-driven and already change what the page renders |
| Delete-my-data means an export from N vendors | One Postgres row, one deletion query, one retention rule |

That table is the reason this program exists and the reason it should stay small. We are not entering the
form-builder market to sell forms; we are closing the conversion step of the platform promise. See
[WHAT-ARE-WE](WHAT-ARE-WE.md) §1 and [RFC-FORMS-LAYER](RFC-FORMS-LAYER.md) §1 for the same argument from the
comms side.

---

## 7. Where the existing forms RFC stops

[RFC-FORMS-LAYER](RFC-FORMS-LAYER.md) (same date) is the *commercial and architectural* case: why a layer, what
the model is, what the loop closes with. It sizes the whole thing at ≈3–4 weeks and stops at "F6: enrichment —
file upload, conditional fields, multi-step — 4–6 d". That is honest as an estimate for a **contact-form-shaped**
form layer, and it is not a plan for a form builder: it treats the field catalogue as one line item and the
builder UI as one line item, when those are the two places every competitor has spent a decade.

This study and the RFCs that follow it deliberately **re-cut the same scope by risk**, not by feature:

| RFC-FORMS-LAYER item | Where it is re-cut |
|---|---|
| F1 content type + admin editor + field catalogue | [RFC-FORM-001](RFC-FORM-001-BASE.md) (base) + [RFC-FORM-003](RFC-FORM-003-FIELDS-CAPTURE-OPS.md) (catalogue depth) |
| F2 submissions + public submit + honeypot/rate limit | [RFC-FORM-001](RFC-FORM-001-BASE.md) |
| F3 fan-out | [RFC-FORM-001](RFC-FORM-001-BASE.md) |
| F4 consent + double opt-in | [RFC-FORM-003](RFC-FORM-003-FIELDS-CAPTURE-OPS.md) |
| F5 submission admin + completion analytics | [RFC-FORM-003](RFC-FORM-003-FIELDS-CAPTURE-OPS.md) |
| F6 conditional fields, multi-step | [RFC-FORM-002](RFC-FORM-002-LOGIC-AND-COMPUTE.md) |

**Read RFC-FORMS-LAYER for the why; read RFC-FORM-001 for the what; read this for the features.**

---

## 8. Feature ladder → RFC mapping

| Ladder | Capability | Competitor evidence it matters | RFC |
|---|---|---|---|
| L0 | Form definition + render + submit + store + notify + webhook | universal | [001](RFC-FORM-001-BASE.md) |
| L1 | 13 core field types, validation, consent block | universal | [001](RFC-FORM-001-BASE.md) |
| L1 | Admin: author, publish, list submissions, export | universal | [001](RFC-FORM-001-BASE.md) |
| L2 | Conditional show/hide, steps, cross-field rules | free everywhere, paid at the computed layer | [002](RFC-FORM-002-LOGIC-AND-COMPUTE.md) |
| L2 | Calculations, scoring, piping, multiple endings | Typeform/Tally/Jotform/Fillout paid tiers | [002](RFC-FORM-002-LOGIC-AND-COMPUTE.md) |
| L2 | File upload, payments, signature, matrix, rating | Fillout 50+ types; Jotform field caps; all payments | [003](RFC-FORM-003-FIELDS-CAPTURE-OPS.md) |
| L2 | Honeypot, rate limit, captcha, double opt-in, retention | universal; EU gating | [003](RFC-FORM-003-FIELDS-CAPTURE-OPS.md) |
| L3 | Embed, popup, custom domain, QR, prefill/UTM, i18n | Typeform/Tally/Fillout paid tiers | [003](RFC-FORM-003-FIELDS-CAPTURE-OPS.md) |
| L3 | Partial capture, resume, close rules, drop-off analytics | the best-paid feature in the category | [003](RFC-FORM-003-FIELDS-CAPTURE-OPS.md) |
| L4 | AI authoring from a prompt | table stakes in 2026 | [004](RFC-FORM-004-AI-AUTHORING.md) |

---

## 9. Sources

**Vendor pricing pages, fetched 2026-11-23** (list prices):

- Typeform — [pricing](https://www.typeform.com/pricing/) (Free 10 responses; Basic $29, Plus $59, Business $99,
  Talent $169, Growth Flow $349; responses 100/1,000/10,000; file upload 1–4 GB; partial submit points 1–3;
  Contacts & Automations +$25–75)
- Tally — [pricing](https://tally.so/pricing) (free unlimited forms/submissions; Pro $24; Business $74; partial
  submissions + drop-off + version history on Pro)
- Jotform — [pricing](https://www.jotform.com/pricing/) (Starter 5 forms/100 submissions/100 fields; Bronze $34
  annual 1,000 submissions/25 forms/250 fields; Silver $39; Gold $99)
- Fillout — [pricing](https://www.fillout.com/pricing) (free 1,000 responses; Starter $15/2,000; Pro $40/5,000;
  Business $75/unlimited; partial submissions + analytics + custom domain on Business)
- Google Forms — [product](https://workspace.google.com/products/forms/) (free, no published cap; 30-day draft
  save)
- Microsoft Forms — [product](https://www.microsoft.com/en-us/microsoft-365/online-surveys-polls-quizzes) ·
  [create a form](https://support.microsoft.com/en-us/forms/create-a-form-with-microsoft-forms) (bundled in M365;
  Choice/Text/Rating/Date/Ranking/Likert/File upload/NPS/Section; branching; quiz mode)
- Formstack — [pricing](https://formstack.com/pricing/) (Forms $83/mo annual, 1 builder, 25 forms, 1,000
  submissions/form, 2 GB; Suite $250)
- Gravity Forms — [pricing](https://www.gravityforms.com/pricing/) (Basic $59/yr, Pro $159/yr, Elite $259/yr;
  Partial Entries, Signature, Survey, Quiz, Conversational Forms are Elite add-ons)
- Wufoo — [pricing](https://www.wufoo.com/pricing/) (free 5 forms/100 entries/10 fields; Starter $16.25/mo annual;
  25 MB/field, 100 MB/form; 100-ish fields practical max)
- Formbricks — [pricing](https://formbricks.com/pricing) (Community Edition free AGPLv3 self-hosted; paid licence
  priced by responses + workspaces, unlimited seats; "one completed or partial answer" counts as a response)

**Internal:** [RFC-FORMS-LAYER](RFC-FORMS-LAYER.md) · [RFC-COMMS-000](RFC-COMMS-000-PROGRAM.md) ·
[RFC-COMMS-001](RFC-COMMS-001-FOUNDATION.md) · [WORKFLOW-BUILDER](WORKFLOW-BUILDER.md) · [WHAT-ARE-WE](WHAT-ARE-WE.md) ·
[RFC-FORM-000](RFC-FORM-000-PROGRAM.md).
