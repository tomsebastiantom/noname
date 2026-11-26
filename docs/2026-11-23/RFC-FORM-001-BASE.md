# RFC-FORM-001 — The base: a form you can author, publish, submit and read

**Status:** **Implemented — the base (L0/L1) shipped**; the three decisions below were taken as proposed. Corrected
2026-11-26 against [`BUILD-STATUS`](../2026-11-26/BUILD-STATUS.md). The browser pass is recorded in
[the build log](RFC-FORM-001-BUILD-LOG.md) rather than re-run here.
**Date:** 2026-11-23
**Baseline:** `43d4a6e` — every "we have" claim below was read in source at this commit.
**Series:** [RFC-FORM-000](RFC-FORM-000-PROGRAM.md) · **this is L0/L1** · [RFC-FORM-002](RFC-FORM-002-LOGIC-AND-COMPUTE.md) ·
[RFC-FORM-003](RFC-FORM-003-FIELDS-CAPTURE-OPS.md) · [RFC-FORM-004](RFC-FORM-004-AI-AUTHORING.md)
**Evidence:** [FORM-BUILDER-MARKET-STUDY](FORM-BUILDER-MARKET-STUDY.md)
**Related:** [RFC-FORMS-LAYER](RFC-FORMS-LAYER.md) (the why) · [RFC-COMMS-001](RFC-COMMS-001-FOUNDATION.md) (the contact
record) · [SPEC-DRIVEN-UI](../2026-07-25/SPEC-DRIVEN-UI.md) · [PUBLIC-ACCESS-MODEL](../2026-09-07/PUBLIC-ACCESS-MODEL.md)

---

## 1. What this RFC decides

A tenant operator, with no developer and no vendor, can **author a form in the admin, publish it on a page, receive a
submission from an anonymous visitor, and read that submission back** — and the submission is a row in *our* database,
attributed to the right tenant, validated against the form as it was when the visitor filled it in.

Everything else in this series assumes this works. This RFC deliberately does **not** cover conditional logic,
multi-step, file upload, payments, signatures, partial capture, popups or AI authoring; those are
[002](RFC-FORM-002-LOGIC-AND-COMPUTE.md), [003](RFC-FORM-003-FIELDS-CAPTURE-OPS.md) and
[004](RFC-FORM-004-AI-AUTHORING.md). The reason to draw the line here is in [RFC-FORM-000](RFC-FORM-000-PROGRAM.md) §3:
the base is a *reliability* problem (validation, versioning, idempotency, retention), and reliability is not something
you retrofit onto a form builder that already has twenty features.

---

## 2. What already exists (code-verified)

The claim in [RFC-FORMS-LAYER](RFC-FORMS-LAYER.md) §2 — "a forms layer here is mostly composition" — holds for the
plumbing and **fails for the two things the base is actually made of**. Both halves matter, so both are listed.

| Piece we already have | Where | What it gives the base | Gap it does **not** close |
|---|---|---|---|
| One versioned document table, types discriminated by `type` | `domains/documents/schema.ts:34–92` (`documents`; `type` ∈ content, content_type, page, page_tree, layout, tenant_settings, asset, …) | a form is a row; versioning, draft/publish, `org_id`, segment, `base_version` exist | nothing defines a `form` type yet |
| Content-type fields as data, validated per type | `packages/documents/src/schema.ts:1–32` (`FieldType` × 12, `ContentFieldSchema`, `ContentTypeSchema`) | the **field schema vocabulary already exists and is tenant-owned** | it is a *content* vocabulary (richText, media, reference), not a *form input* vocabulary (email, phone, choice, consent) |
| A field validator that builds a Zod schema per field | `domains/documents/validator.ts:23–146` | the pattern to copy: schema → Zod → `{valid, errors}`; already handles localizable + unknown-key rejection | no `required` enforcement outside the content service, no cross-field rules, no input normalisation |
| Catalog props are Zod, validated at publish time | `packages/catalog/src/index.ts:31–112` (`catalogComponentSchemas`, `validateCatalogElement`) | a new block type is a schema entry; dynamic (`$…`) props are deferred, static ones validated | **no field component exists** — the catalog has 5 core + 9 commerce + 27 admin blocks, and the only input primitives are `Input`/`Label`/`Button`/`Card`/`Table`/`Alert`/`Badge`/`Separator` under `packages/client/src/components/ui/` |
| Two-way binding and conditional expressions in a spec | `skills/spec-driven-ui/SKILL.md` §json-render patterns (`$bindState`, `$state`, `$cond`, `$template`) | the form's *state* needs no new runtime | the form's *submission contract* is not a renderer concern, and must not depend on the client being honest |
| Anonymous transport + per-call key check | `workers/src/routes/public-routes.ts` (`POST /api/capabilities/*` admitted); `shared/public-actor.ts` (`requirePublicActor`, timing-safe compare against the edge-resolved org's `publishableKey`) | a public submit needs **no edge change and no new key type** | nothing registers `forms.submit` |
| Command idempotency | `domains/capabilities/schema.ts` (`capability_idempotency`, unique on `org, capability, key`) | retries of a submit can be made exactly-once at the transport | the semantic key (one visitor, one submit) is ours to define |
| Policy on a capability | `domains/capabilities/registry.ts:14–24` (`publicAccess?: "publishable-key"`, `permission`, `extension`, `authorize`) | the descriptor can say "public, publishable-key, this tenant" | — |
| Message delivery | `domains/notifications/ports.ts:31–39` (`NotifyInput { trigger, to, phone?, variables?, userId?, locale?, idempotencyKey? }`), `notifications/service.ts:101` (`notify`) | confirmation + operator alert are one call each | `notify()` addresses a **string**, not a contact record — see [RFC-COMMS-001](RFC-COMMS-001-FOUNDATION.md) |
| Event fan-out to every replica | `shared/event-bus.ts` (Redis pub/sub, per-subscriber failure counter), `domain-events.ts` (`DOMAIN_EVENT_SOURCES`, `DomainEventName`) | one `forms.submitted` event reaches analytics, webhooks and future subscribers | a new event module must be added to `DOMAIN_EVENT_SOURCES` or analytics will not auto-subscribe |
| Webhooks, analytics ingest, machines | `domains/webhooks/outbound-router.ts` (3 platform events), `PWA analytics track` (public), `domains/machines` (versioned definitions) | parity escape hatches exist | no form events; no form analytics; machines are not needed for a single-step form |
| Per-tenant domain + theming | [PUBLIC-ACCESS-MODEL](../2026-09-07/PUBLIC-ACCESS-MODEL.md); tenant settings | the form renders on the tenant's own origin | — |

**What does not exist (verified by grep at `43d4a6e`):** no `form` or `submission` document type, no submissions
table, no `forms.*` capability, no field blocks in any catalog registry, no `comms_contacts` table (so a submission
cannot yet attach to a contact), and no admin surface that lists submissions.

**The two real work items, and why the estimate is not a surprise:** a **field catalogue** (a block per input type,
with props that are copy + behaviour, state bound by `$bindState`, and the same value the server will validate) and a
**submission contract** (one server-side interpretation of a form, used by the public handler, the admin preview and
the export). The database is a day; the builder surface is the schedule.

### 2.1 Spike result (2026-11-24) — falsifier 1 is resolved, and in our favour

§10 asked one question before B2 could be scheduled: *does `@json-render/react` 0.20 give a component two-way
`$bindState` without a controlled-component workaround?* **Yes — natively, and the field catalogue is smaller than this
RFC assumed.** Evidence, read in `node_modules` at `43d4a6e`:

| Fact | Where |
|---|---|
| `$bindState` is a built-in directive: resolves the value **and** enables write-back | `@json-render/core` (`isBindStateExpression`, `resolveBindings` → `bindings`) |
| Components receive `bindings: Record<prop, statePath>` and bind with a hook | `@json-render/react` exports `useBoundProp(propValue, bindingPath): [value, setValue]` |
| Validation is built in and already mounted by our shell | `JSONUIProvider` wraps `ValidationProvider`; `useFieldValidation` returns `{errors, validate, isValid}` |
| Field validation vocabulary already exists | `required`, `email`, `url`, `numeric`, `min`, `max`, `minLength`, `maxLength`, `pattern`, `matches`, `equalTo`, `lessThan`, `greaterThan`, `requiredIf` (`@json-render/core` `check`) |
| Form-level validate-all is a built-in action | `validateForm` → `validateAll()`, writes `{valid, errors}` to a state path |
| **Seven input components already ship and are already in our catalog + registry** | `@json-render/shadcn` 0.20: `Input`, `Textarea`, `Select`, `Checkbox`, `Radio`, `Switch`, `Slider` — each with `checks` + `validateOn`; `platform/catalog.ts` and `platform/registry.ts` already spread `shadcnComponentDefinitions` / `shadcnComponents` |

**Consequence for the plan:** B2 is not "build 13 components". It is:

1. **Use the seven shipped blocks as-is** for text, long text, email, number, select, single choice and boolean.
2. **Add only the blocks the shadcn set lacks** — `FieldPhone` (tel input), `FieldDate`, `FieldRating`, `FieldConsent`,
   `FieldHoneypot`, `FieldChoiceGroup` (multi-select) — each a small wrapper over `useBoundProp`, reusing the same
   `checks` vocabulary.
3. **`FormBlock`** (real `<form>`, submit → catalog action, success/error/closed state) — the only block with behaviour.
4. **The server validator stays exactly as planned.** It is the authority; the client's `checks` are UX. Nothing in the
   client is trusted for a submission.

**Revised B2: 2–3 d (not 4–5), and the total drops to ≈15–18 d.** The lesson is worth keeping: the estimate's biggest
line item was a dependency we already pay for. Verify the dependency before estimating the work.

---

## 3. Decision D1 — a form is a document **and** a field schema

A form needs two things that look similar and are not: a **submission contract** (what is asked, what is required,
what is valid) and a **presentation** (order, steps, copy, layout). Vendors conflate them in one JSON blob; that is why
editing a form after 500 responses is dangerous for them. We keep them apart but store them together:

```jsonc
// documents row: type = "form", key = <slug>, status = draft|published|archived, version = N
{
  "title": "Spring intake",
  "description": "…",
  "fields": [                                     // the CONTRACT — validated per submission
    { "key": "email", "type": "email", "label": "Email", "required": true },
    { "key": "name",  "type": "text",  "label": "Name",  "required": true,
      "constraints": { "minLength": 1, "maxLength": 120 } },
    { "key": "topic", "type": "select", "label": "Topic", "required": false,
      "options": ["studio", "tuition"] },
    { "key": "consent", "type": "consent", "label": "…", "required": true,
      "constraints": { "consentPurpose": "marketing", "consentVersion": "v1" } }
  ],
  "presentation": {                               // the SPEC — json-render, replaceable without touching fields
    "root": "form",
    "elements": {
      "form":   { "type": "FormBlock",   "props": { "submitLabel": "Send", "successMessage": "…" }, "children": ["email","name","topic","consent","submit"] },
      "email":  { "type": "FieldEmail",  "props": { "name": "email", "label": "Email", "required": true } },
      "name":   { "type": "FieldText",   "props": { "name": "name",  "label": "Name",  "required": true } },
      "topic":  { "type": "FieldSelect", "props": { "name": "topic", "label": "Topic", "options": ["studio","tuition"] } },
      "consent":{ "type": "FieldConsent","props": { "name": "consent", "label": "…", "consentVersion": "v1" } },
      "submit": { "type": "ButtonBase",  "props": { "label": "Send", "action": "submitForm" } }
    }
  },
  "settings": { "successAction": "message", "notifyEmails": ["ops@…"], "confirmationTrigger": "form.submitted" }
}
```

Three properties this buys, all of which a single merged blob loses:

1. **`presentation` can change without changing the contract** (reorder fields, restyle, translate). A submission
   validated against `fields` is still interpretable.
2. **`fields` is the only thing the server trusts.** The renderer can be wrong, stale or hostile; the handler re-reads
   `fields` from the **published version** and validates against it.
3. **`fields` uses the platform's existing vocabulary where it fits** (`text`, `longText`, `number`, `date`, `enum` →
   `select`, `array`, `json`, `boolean`, `media`), and adds only what a form needs and content does not have:
   `email`, `phone`, `url`, `consent`, `rating`. No parallel schema language.

**Why a `form` document type rather than a new table:** the `documents` table already gives us draft/publish, per-type
versioning, `org_id`, segment, an audit trail (`document_ops`, `documents/schema.ts:143–178`) and a per-type event
namespace. A form is exactly that shape. Adding `"form"` to `DocumentType` is one row per tenant — the schema comment
at `documents/schema.ts:30` says so: *"Adding a type = one `documentTypes` row + one handler; NO migration, NO new
table."*

**Non-goal in this RFC:** a `form` version is **immutable once published**; editing creates version N+1. That is not a
feature request, it is what makes "which questions did this respondent actually see" answerable. Enforcement is a
guard in the form service, not a new table.

---

## 4. Decision D2 — submissions are a table, not documents

This is the one place the base deliberately does **not** follow the document pattern, and the reason should be stated
plainly because it looks inconsistent.

| | Forms | Submissions |
|---|---|---|
| Write pattern | rare, human, must be audited per field | constant, anonymous, append-only |
| Read pattern | fetch one by key | range scan by `(org, form, time)`, filter, export |
| Lifecycle | draft → published → archived → new version | submitted (immutable) → deleted (retention) |
| Volume | 10²–10⁴ per tenant | 10⁵–10⁷ per tenant per month ([RFC-FORM-000](RFC-FORM-000-PROGRAM.md) §4) |
| Optimised for | version history + edit audit | insert throughput + range scan + purge |

Documents carry `version`, `status`, `segment`, `base_version` and a `document_ops` write for **every change**, because
content is edited by humans and history is the point. A submission has none of those properties: it is never edited,
never versioned, never staged. Putting a time series in an edit-history table means paying the edit machinery per
response and then fighting it at purge time.

```sql
-- drizzle: domains/forms/schema.ts
CREATE TABLE form_submissions (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id             text NOT NULL,
  form_id            uuid NOT NULL,              -- documents.id of the form
  form_version       integer NOT NULL,           -- the version the respondent saw
  status             text NOT NULL DEFAULT 'submitted',  -- submitted | partial | spam | deleted
  data               jsonb NOT NULL,             -- validated field values, keyed by field.key
  meta               jsonb NOT NULL DEFAULT '{}',-- page, locale, utm, referrer, sessionId, ipHash, userAgentHash
  consent_at         timestamptz,                -- when consent was given (null = no consent block)
  consent_version    text,                       -- the exact text version shown
  client_key         text,                       -- idempotency: one visitor, one submit
  parent_submission_id uuid,                     -- reserved: lineage for an imported/migrated row (normal partial→complete is the same row)
  retention_until    timestamptz,                -- null = tenant default; purge is a query, not a cron
  created_at         timestamptz NOT NULL DEFAULT now(),
  deleted_at         timestamptz
);
CREATE UNIQUE INDEX form_submissions_client_key
  ON form_submissions (org_id, form_id, client_key) WHERE client_key IS NOT NULL;
CREATE INDEX form_submissions_form_time
  ON form_submissions (org_id, form_id, created_at DESC) WHERE status <> 'deleted';
CREATE INDEX form_submissions_org_time
  ON form_submissions (org_id, created_at DESC);
```

Notes that are decisions, not details:

- **`form_version` is mandatory.** It is the single field that makes the submission interpretable after the operator
  edits the form. Every export and every admin detail view resolves fields against that version, not the current one.
- **`client_key` is the semantic idempotency key** (a random UUID minted by the client when the form mounts). The
  capability's transport idempotency protects a retried HTTP request; `client_key` protects a *re-rendered* form that
  posts twice — two different failures with the same symptom.
- **`ip_hash`, not `ip`.** The rate limiter and spam analysis need correlation, not identification. Hashing at write
  time means the raw address never lands in a row an operator can export.
- **`retention_until` is nullable and per-row** so a tenant-level default can change without rewriting history, and so a
  purge is `DELETE … WHERE retention_until < now()` — a query, not a bespoke job.
- **Partial rows are in the same table** (`status='partial'`) rather than a side table. The market's best-paid feature
  ([FORM-BUILDER-MARKET-STUDY](FORM-BUILDER-MARKET-STUDY.md) §5) is "the same submission, earlier"; a second table would
  mean a second export, a second retention rule and a second deletion path — and "delete this person's data" would
  fail, which is the exact failure mode [RFC-COMMS-001](RFC-COMMS-001-FOUNDATION.md) exists to avoid.

---

## 5. Decision D3 — the public path is a capability, unchanged

`POST /api/capabilities/forms.submit` with the tenant's `x-publishable-key`. The verified facts that make this cheap:

- the edge admits **every** `POST /api/capabilities/*` without a JWT (`workers/src/routes/public-routes.ts`);
- the origin already validates the key against the **edge-resolved org** (`shared/public-actor.ts:20–46`), so a
  submission cannot be replayed against another tenant;
- capability descriptors already express exactly the policy needed (`registry.ts:14–24`):

```ts
register("forms.submit", {
  kind: "command",
  publicAccess: "publishable-key",   // anonymous, key-scoped, per tenant
  handler: async (input, context) => { /* context.orgId is the only trusted tenant identity */ },
});
```

There is **no new route, no new key type, no edge change, and no CORS surface to invent**. That is the whole reason the
base is estimated in days rather than weeks.

### 5.1 The handler, in order

1. **Resolve** the form by `formId` within `context.orgId`. Reject unless `status = 'published'` and not archived.
2. **Pin the version.** Accept the client's `formVersion`; if it differs from the published version, apply the
   version-drift policy (§5.2). Never silently validate against a different contract than the respondent saw.
3. **Validate** `data` against `form.fields` at that version. Same shape as `domains/documents/validator.ts`: unknown
   keys rejected, required enforced, options checked against the pinned list, `email` parsed, `consent` must be present
   and its `consentVersion` must equal the pinned text version.
4. **Spam gate** (L1 only): honeypot field present-and-empty, timing floor (a submit faster than a human can fill
   is a bot), and a Redis token bucket. On a trip: write `status='spam'` and return the **same success body** — a spam
   wall that tells the bot it failed is a tuning oracle. Captcha is [RFC-FORM-003](RFC-FORM-003-FIELDS-CAPTURE-OPS.md).
5. **Insert** the submission with `form_version`, `meta`, `consent_at`/`consent_version`, `client_key`. On
   `client_key` conflict, return the existing row — a retry is not a duplicate submission.
6. **Publish `forms.submitted`** (one event, §6). The insert is the transaction; the fan-out is a subscriber.
7. **Return** `{ submissionId, next }` — never echo the submitted data back.

**Why the fan-out is an event and not inline work:** the response must not wait for an email, a webhook or an analytics
ingest. Inline fan-out couples the p95 of a public POST to the slowest downstream provider — the classic form-vendor
outage mode where "the form is down" means "Resend is slow".

### 5.2 Version drift, stated as a policy

| Case | Behaviour |
|---|---|
| Client posts the currently published version | validate, insert |
| Client posts an **older** published version, and every key still exists with a compatible type | validate against that version, insert with that `form_version` (the respondent's answers are honest) |
| Older version has a key that is now `required` and was added later | reject with `{ code: "form_changed" }` and let the client re-fetch — the respondent never saw that question |
| Client posts a **newer** version than published, or an unpublished/archived one | reject `404` |

This table is the difference between "the form works while you edit it" and "editing the form silently loses responses".

### 5.3 Rate limiting, sized

The limiter is not per-form-only; it is **tenant-first, then IP**, because a tenant under attack must not be able to
take the platform down and a single form must not be able to exhaust a tenant's budget.

| Bucket | Key | Default | Purpose |
|---|---|---|---|
| Tenant write budget | `forms:sub:{orgId}` | 50 rps sustained, burst 200 | protects Postgres and the event bus from one tenant |
| Per-IP per-form | `forms:ip:{orgId}:{formId}:{ipHash}` | 10/min | protects one form from one source |
| Global ceiling | `forms:sub:global` | configured | last-resort backpressure |

Defaults live in tenant settings with a platform maximum; a tenant cannot raise its own ceiling. Redis is already the
rate-limit/short-lived-state dependency (`shared/bullmq-queue.ts`), so this is a bucket, not infrastructure.

---

## 6. The event and the fan-out

One domain event, published after the insert. It joins the existing event system rather than inventing a dispatch path:

```ts
// domains/forms/events.ts
export const FormEvents = { SUBMITTED: "forms.submitted", DELETED: "forms.deleted" } as const;
// domain-events.ts: add FormEvents to DOMAIN_EVENT_SOURCES so analytics auto-subscribes
```

| Subscriber | Does | Why this one first |
|---|---|---|
| **Analytics** (auto-subscribed by `DOMAIN_EVENT_SOURCES`) | records `forms.submitted` with `org_id`, `form_id`, `form_version`, page, locale, UTM | completion and drop-off become events, not a vendor dashboard (L3) |
| **Webhooks** (`outbound-router.ts`) | `deliverOutbound("forms.submitted", …)` | parity for tenants who already live in HubSpot/Zapier — and the escape hatch, not the default |
| **Notifications** | `notify({ trigger: "form.submitted", to: respondentEmail })` for the confirmation, and one to `settings.notifyEmails` for the operator | the "you have a lead" email is the feature operators actually ask for; the platform already owns templates, localization and delivery logs |
| **Audiences** | `processActivity({ type: "forms.submitted", version: 1, subjectUserId })` | makes "submitted the lead magnet" a **segment rule**; the activity registry validates the type/version pair (`audiences/activity-registry.ts`) and rejects duplicates |
| **Contact** ([RFC-COMMS-001](RFC-COMMS-001-FOUNDATION.md)) | upsert `comms_contacts` from the email/phone field **only when a consent block is present and ticked** | until COMMS-001 lands this subscriber does not exist — which is why §9 sequences F0 first |

**Ordering rule, enforced by the subscriber order and by the data:** the submission row is committed **before** any
subscriber runs. A failed email is a retry; a lost submission is a lost customer. Conversely, the contact upsert must
precede the message send, because a message enqueued before the contact exists cannot be retroactively suppressed —
the argument [RFC-FORMS-LAYER](RFC-FORMS-LAYER.md) §5.3 makes and this RFC adopts unchanged.

---

## 7. The client: a field catalogue, and nothing clever

The form spec is rendered by the existing `<Renderer>`. What is new is a **field block vocabulary** in the catalog, and
one block that owns the session.

### 7.1 Field blocks (L1 — 13 types)

Every block is flat props (per [props-contract](../../skills/spec-driven-ui/props-contract.md)), binds its value with
`$bindState` to `/form/<name>`, and owns no copy.

| Block | Props (flat) | Notes |
|---|---|---|
| `FieldText` | `name, label, required, placeholder, helper, minLength, maxLength, autocomplete` | one-line input |
| `FieldLongText` | … + `rows`, `maxLength` | textarea |
| `FieldEmail` | … + `autocomplete` | server re-parses; client parse is UX only |
| `FieldPhone` | … + `defaultCountry` | stored as the string the visitor typed + a normalised form in `data.__phone` |
| `FieldNumber` | `min, max, step, prefix, suffix` | |
| `FieldUrl` | — | |
| `FieldDate` | `min, max, dateFormat` | ISO storage, locale display |
| `FieldSelect` | `options: [{value,label}]`, `placeholder` | native select first; combobox later |
| `FieldChoiceGroup` | `options`, `multiple: boolean`, `layout: "stack" \| "inline"` | radios/checkboxes; `array` in data when `multiple` |
| `FieldCheckbox` | `label` | single boolean |
| `FieldRating` | `max: 3..10`, `icon` | |
| `FieldConsent` | `label, consentPurpose, consentVersion, policyHref` | writes `{granted, version, at}`; **never** renders a pre-ticked box |
| `FieldHoneypot` | `name` (human-invisible) | anti-spam; see §5.1 |

`FormBlock` is the only component with behaviour: it wraps the fields in a real `<form>`, validates on submit (UX
only), calls `executeAction("submitForm", …)` through the catalog (never `fetch` — the spec-driven rule), and renders
the success / error / closed state from the action result.

### 7.2 Why this does not become a second design system

The market study's warning ([FORM-BUILDER-MARKET-STUDY](FORM-BUILDER-MARKET-STUDY.md) §4) is that a field catalogue
is where a platform drifts into a parallel component kit. Three constraints prevent it:

1. Fields compose the existing `components/ui/` primitives; a block that needs a new primitive adds it **there**, not
   in a `forms/` folder.
2. Every field block's props are **declared in `packages/catalog`**, so the bundler, the eval service and the editor
   agree on what a form block is (`catalog/index.ts` header states exactly this contract).
3. Copy is flat props from the spec, never TSX literals — the same rule every admin panel follows.

### 7.3 Admin surface

| Screen | What it does | Built as |
|---|---|---|
| **Forms list** | list/create/duplicate/archive forms; status + version + submission count | new admin block `FormsAdmin` + layout entry |
| **Form editor** | edit `fields` (add/remove/reorder/required), see a live preview | `FormEditor` block: fields table + `<Renderer>` preview of `presentation` |
| **Publish** | draft → published; refuses to publish a form with no `email`/`phone` field and no consent block | action `publishForm`; uses `useCatalogSubmit` |
| **Submissions** | list, filter by status/date, open one, export CSV, delete | `FormSubmissionsAdmin` (L1: list + detail + CSV + single delete) |
| **Embed** | the tenant's form URL + copy-paste snippet | [RFC-FORM-003](RFC-FORM-003-FIELDS-CAPTURE-OPS.md) |

The admin side is a **panel in the existing admin shell**, not a new app: [SPEC-DRIVEN-UI](../2026-07-25/SPEC-DRIVEN-UI.md)
forbids a hand-written route per screen, and a form builder is exactly the "settings form" case the rule names.

---

## 8. Sequence, effort, acceptance

| # | Workstream | Days | Depends on | Ships |
|---|---|---|---|---|
| B0 | `form` document type + `DocumentType` union + form service (create/update/publish/archive) | 1.5 | — | a form exists and versions |
| B1 | `fields` schema for forms (`packages/documents` + server validator) incl. `email`/`phone`/`url`/`consent`/`rating` and `required` | 1.5 | B0 | a contract the server can enforce |
| B2 | 6 field blocks + `FormBlock` + state binding (7 inputs already ship — §2.1) | 2–3 | — | a renderable form |
| B3 | `form_submissions` table + migration + repository (insert, list, get, soft-delete, CSV) | 1.5 | — | submissions persist |
| B4 | `forms.submit` capability: version pin, validation, honeypot + timing + rate limit, idempotent insert | 2.5 | B1, B3 | a public submit |
| B5 | `forms.submitted` event + analytics + webhooks + two `notify()` calls | 1.5 | B4 | the loop is visible |
| B6 | Admin: `FormsAdmin`, `FormEditor`, `FormSubmissionsAdmin`, layout entries, actions | 3–4 | B0, B2, B3 | an operator can run it |
| B7 | Retention: `retention_until` default, purge job, `deleted` filter on every read | 1 | B3 | deletion is a query |
| | **Total** | **≈ 15–18 d** | | |

**Pass bar — one operator, no developer, no vendor, no JSON:**

1. Create a form in `/admin/forms`, add name, email, topic and a consent checkbox, **publish** it.
2. Put it on a page and open the public URL on the tenant's domain.
3. Submit it as an anonymous visitor; the browser gets a success state.
4. The submission appears in **Submissions** within a second, with the page, locale and UTM source.
5. The respondent gets a confirmation email; the operator gets one too; both appear in the delivery log.
6. The CSV export opens in a spreadsheet with the field labels as headers.
7. Delete the form's responses; the rows stop appearing in admin and are gone from the table after purge.
8. Edit the form (add a question) → publish → the **old** submission still shows its own question set, not the new one.

If (1)–(8) hold, the base is done and every feature RFC is additive. If (3) needs a curl, the RFC is not done — the same
pass-bar rule as [RFC-COMMS-000](RFC-COMMS-000-PROGRAM.md).

---

## 9. Sequencing against the comms program

The dependency is real but narrower than [RFC-FORMS-LAYER](RFC-FORMS-LAYER.md) §6 implies: **the base does not need
the contact record to ship; the *loop* does.**

| Milestone | Needs | Can ship |
|---|---|---|
| Form authored, published, submitted, stored, listed, exported | B0–B4, B6, B7 | ✅ without COMMS-001 |
| Confirmation + operator email to a raw address | `notify()` (`to` is a string) | ✅ without COMMS-001 |
| Submission creates/updates a **contact** | COMMS-001 `comms_contacts` | ⏳ |
| Submission makes someone **marketing-eligible** | COMMS-001 consent ledger + [RFC-FORM-003](RFC-FORM-003-FIELDS-CAPTURE-OPS.md) double opt-in | ⏳ |
| Submitting **puts someone in an audience** | `forms.submitted` activity registration | ✅ once the activity type is registered |
| That audience receives a broadcast | [COMMS-000](RFC-COMMS-000-PROGRAM.md) broadcast fan-out | ⏳ |

So the honest plan is **B0–B6 now**, and the contact join lands when COMMS-001 does. What must not happen is shipping
the base *after* the contact record and then discovering the base is a month, because that inverts the whole program's
risk order. The base is the one piece with no external dependency; it should start first.

---

## 10. Options

| Option | What it is | Cost | Verdict |
|---|---|---|---|
| **A. This RFC** | form document + field schema + table + capability + admin | ≈17–20 d | **Recommended.** Every later feature is additive; nothing here is throwaway. |
| **B. Extend the content-type editor into a form builder** | reuse `ContentEntryAdmin` + `content_type` fields as the form definition, submit through a new route | ~8 d | **Rejected.** Content fields are an *authoring* vocabulary (richText, media, reference); a form needs an *input* vocabulary, server-side required checks, and a public path. It also makes "delete my data" span two systems and makes publishing a content schema change, which is an operator-visible, platform-level action. |
| **C. Embed Typeform/Tally** | iframe + webhook | ~5 d | **Rejected** — same reasoning as [RFC-FORMS-LAYER](RFC-FORMS-LAYER.md) §7 option B, plus it makes every feature RFC impossible. |
| **D. Build submissions as documents too** | consistency with content | +2 d now, unbounded later | **Rejected.** §4. A time series in an edit-history table pays the edit machinery per response and fights it at purge. |

**Falsifiers (check before committing the estimate):**

1. **Does `@json-render/react` 0.20 actually give a component two-way `$bindState` without a controlled-component
   workaround?** If not, B2 is a renderer task, not a component task, and the estimate doubles. This is a **one-hour
   spike**, and it is the first thing to do.
2. If a field type in §7.1 cannot be expressed with the existing `components/ui/` primitives, add the primitive first
   and stop — do not let a field block own its own input styling.
3. If the rate limiter cannot key on `ipHash` because the edge does not forward a client address today, that is a
   worker change and belongs in B4's estimate, not discovered in production.

---

## 11. Non-goals (this RFC)

| Not building | Why | Where it goes |
|---|---|---|
| Conditional show/hide, steps, calculations | the base must be correct before it is clever | [002](RFC-FORM-002-LOGIC-AND-COMPUTE.md) |
| File upload, payments, signatures, matrix, rating scale | each is a storage or money boundary | [003](RFC-FORM-003-FIELDS-CAPTURE-OPS.md) |
| Partial/abandoned capture, save & resume | a privacy decision first | [003](RFC-FORM-003-FIELDS-CAPTURE-OPS.md) |
| Embeds, popups, custom domains, QR, prefill | distribution, not collection | [003](RFC-FORM-003-FIELDS-CAPTURE-OPS.md) |
| AI form generation | authoring convenience | [004](RFC-FORM-004-AI-AUTHORING.md) |
| A second contact table | two records is how "delete my data" fails | reuse `comms_contacts` (COMMS-001) |
| Per-response pricing / seats / form caps | we are the platform, not a meter | [RFC-FORM-000](RFC-FORM-000-PROGRAM.md) §5 |
| Quiz scoring | no vertical asked | [002](RFC-FORM-002-LOGIC-AND-COMPUTE.md) if two ask |
| PDF generation of a submission | not a conversion problem | export + webhook |

---

## 12. Risks

| Risk | Likelihood | Mitigation |
|---|---|---|
| **The renderer cannot bind field state the way §7 assumes** | medium | the one-hour spike in §10, before B2 is scheduled |
| **The field catalogue becomes a parallel design system** | medium | §7.2 constraints; PR checklist item "new field block composes an existing primitive" |
| **Editing a published form loses or corrupts responses** | medium | immutable published versions + §5.2 drift table + acceptance (8) |
| **A public form becomes a spam sink on day one** | high | honeypot + timing floor + tenant-first rate limit **before** B4 ships; captcha later |
| **Fan-out makes the submit path slow** | medium | insert-only transaction; subscribers after; p95 budget in [RFC-FORM-000](RFC-FORM-000-PROGRAM.md) §4 |
| **Retention is forgotten until a customer asks to be deleted** | medium | `retention_until` from day one + B7 purge + acceptance (7) |
| **Two idempotency mechanisms are confused** (HTTP retry vs re-render) | low | both documented in §4 and implemented in B4; test both |
| **A tenant exceeds storage and nobody notices** | medium | per-tenant byte accounting in [003](RFC-FORM-003-FIELDS-CAPTURE-OPS.md); quota is not a L1 concern but the metric is |

---

## 13. Open questions

1. **Where does the form render?** A dedicated `form` template (`/f/:slug`) or a block inside any page? Recommendation:
   **block inside any page for L1** (a form is content on a page), with a canonical `/f/:slug` URL added by
   [003](RFC-FORM-003-FIELDS-CAPTURE-OPS.md) for sharing/embedding.
2. **Does an anonymous submission create a `userId`?** Recommendation: **no** in this RFC; `meta` carries the browser
   session id, the contact join arrives with COMMS-001.
3. **Should the operator be able to edit a published form's `presentation` without a version bump?** Recommendation:
   yes — presentation does not change the contract (that is the whole point of D1). The version bumps only when
   `fields` changes.
4. **What is the default retention?** Recommendation: 365 days, tenant-overridable, `null` meaning "tenant default" so
   policy changes are retroactive without a rewrite.
5. **CSV or XLSX first?** Recommendation: CSV (no dependency, opens everywhere). XLSX only if a vertical's acceptance
   test says so.

---

## 14. Sources

**Repo (read at `43d4a6e`):** `domains/documents/{schema,ports,validator}.ts`,
`domains/documents/routes/{content,content-types,assets}.ts`, `packages/documents/src/schema.ts`,
`packages/catalog/src/{index,core,admin-components}.ts`, `shared/{public-actor,event-bus}.ts`, `domain-events.ts`,
`domains/capabilities/{registry,schema,routes}.ts`, `domains/notifications/{ports,service}.ts`,
`domains/webhooks/outbound-router.ts`, `domains/audiences/activity-registry.ts`,
`workers/src/routes/public-routes.ts`, `packages/client/src/components/ui/`, `packages/client/src/components/index.tsx`.

**Internal:** [RFC-FORMS-LAYER](RFC-FORMS-LAYER.md) · [RFC-COMMS-001](RFC-COMMS-001-FOUNDATION.md) ·
[RFC-FORM-000](RFC-FORM-000-PROGRAM.md) · [FORM-BUILDER-MARKET-STUDY](FORM-BUILDER-MARKET-STUDY.md) ·
[PUBLIC-ACCESS-MODEL](../2026-09-07/PUBLIC-ACCESS-MODEL.md) · [SPEC-DRIVEN-UI](../2026-07-25/SPEC-DRIVEN-UI.md) ·
[props-contract](../../skills/spec-driven-ui/props-contract.md).
