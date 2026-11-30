# RFC-FORM-001 — build log

**Baseline:** `43d4a6e`. **Started:** 2026-11-24. **Plan:** [RFC-FORM-001](RFC-FORM-001-BASE.md) §8.

This is the implementation record: what exists now, what was verified, and where the code deviates from the RFC (with
the reason). The RFC remains the design; this file is the state.

---

## Status

**Overall:** the base is **implemented and running**. Seven of the eight acceptance cases in
[RFC-FORM-001 §8](RFC-FORM-001-BASE.md) pass against the live stack; the eighth (confirmation + operator email) is
**blocked on a comms provider credential**, not on forms code. Feature RFCs 002–004 are **not started** — they were
gated on a separate decision.

| # | Workstream | State | Evidence |
|---|---|---|---|
| — | Spike: `$bindState` / field primitives | **done** | RFC §2.1 — B2 cut from 4–5 d to 2–3 d |
| B0 | `form` lifecycle: create / update / publish / archive / revisions | **done** | 13 tests · live publish rev 1–5 |
| B1 | Form contract: field types, publish gate, submission validator, client checks | **done** | 28 tests incl. localization |
| B2 | Field blocks + `FormBlock` + catalog wiring | **done** | browser: public page renders + submits |
| B3 | `form_submissions` table + repository | **done** | table + 4 indexes created in the k3s DB; 14 tests |
| B4 | `forms.render` / `forms.submit` + spam gate + rate limits | **done** | 21 live API checks incl. both idempotency layers |
| B5 | `forms.submitted` fan-out (webhooks, notifications, audience) | **done** (email needs a provider) | 7 tests; deliveries + contacts created live |
| B6 | Admin surfaces: list / editor / submissions, actions, layout, route | **done** | browser 8/8: render → create → publish → submissions |
| B7 | Retention: `retention_until`, purge schedule, soft-delete filters | **done** (purge not exercised live) | rows carry +365 d / +30 d; schedule defined |
| — | Public page `/f/<slug>` + seeded demo form | **done** | `/f/contact` on the tenant domain |
| — | Localized field labels | **done** | `fr` labels via API and browser; `de` falls back |
| — | Pinned-revision labels in the admin | **done** | rev-1 row keeps "Message", rev-2 shows the new label |
| — | **Pass bar case 5** — confirmation + operator email | **blocked** | `failed: No comms credentials configured` — connect a provider |

**Verified:** `pnpm typecheck` clean (all packages) · `pnpm test` **1479 passed / 13 skipped** ·
`biome lint` clean on every touched path (repo-wide lint has pre-existing errors in unrelated files).

**Host/identity fixes made along the way** (they blocked the browser pass, none were forms bugs):
`accessTokenRoleAssertion` on the OIDC app, and the assertion-path staff-role expansion. Both are described below.

---

## Remaining work

| Item | Why it is not done | Where it goes | Size |
|---|---|---|---|
| **A comms provider for the demo tenant** | Delivery rows fail with `No comms credentials configured (resend)`; the fan-out, templates and contacts are correct | Integrations → Comms (a Resend/Postmark/etc. key), or the comms program | minutes, no code |
| **Scheduled retention purge run** | Soft delete verified; the sweep is dry-run by default and no one has executed it | `forms-retention-purge` schedule (flip dry-run) | minutes, ops |
| **RFC-FORM-002 — logic & computation** | gated on a decision; not started | conditional visibility, steps, computed values, endings | 9–13 d |
| **RFC-FORM-003 — fields, capture, distribution, ops** | gated on a decision; not started | file uploads, payments, signatures, embeds, partial capture, drop-off | 14–20 d |
| **RFC-FORM-004 — AI authoring** | gated on a decision; not started | prompt → validated draft | 3–5 d |
| **Rotate `WORKER_SERVER_SECRET`** | the old value is still in git history (`147b900`); the file is now untracked | ops; rotate if this history is shared | minutes, ops |

---

## What was built, by file

| File | What it is |
|---|---|
| `packages/documents/src/forms.ts` | The contract: 12 field types, `validateFormDefinition`, `validatePublishableForm`, `validateFormSubmission`, `fieldChecks`, `identifyingAnswer`, `consentAnswers`, `defaultFormPresentation`, `blockForFieldType`. Pure — imported by server and client. |
| `packages/documents/src/forms.test.ts` | 23 tests: authoring, publish gate, submission validation (unknown key, required, email/phone/url/date/options/ranges), consent versioning, derived checks, spec generation. |
| `packages/server/src/domains/forms/service.ts` | Form lifecycle over `documents` (type `form`) + frozen `form_version` snapshots. |
| `packages/server/src/domains/forms/service.test.ts` | 13 tests: slug, duplicate slug, publish snapshot, revision pinning after edit, publish gate, archive, tenant isolation. |
| `packages/server/src/domains/forms/submissions.service.ts` | `render`, `submit` (rate limit → spam signals → pin revision → validate → idempotent insert), `list` (keyset), `get`, `softDelete`, `exportCsv`, `purgeExpired`. |
| `packages/server/src/domains/forms/submissions.service.test.ts` | 14 tests: happy path, unknown/required, honeypot, too-fast, idempotency, version pinning after republish, unknown revision, tenant rate limit, fail-open, pagination, CSV quoting, soft delete. |
| `packages/server/src/domains/forms/schema.ts` | `form_submissions` (drizzle): `form_version`, `status`, `data`, `meta`, `consent_at`, `consent_version`, `client_key` (partial unique), `retention_until`, `deleted_at`; indexes for form/org time and retention. |
| `packages/server/src/domains/forms/adapters/postgres.ts` | Repository; insert is idempotent on `(org, form, client_key)`; bounded purge. |
| `packages/server/src/domains/forms/capabilities.ts` | `forms.render` (query) + `forms.submit` (command), both `publicAccess: "publishable-key"`; input zod; per-org address hashing. |
| `packages/server/src/domains/forms/outbound.ts` | Subscriber: webhook delivery, confirmation `notify()`, operator alerts, `forms.submitted` audience activity — isolated effects, ids-only event. |
| `packages/server/src/domains/forms/outbound.test.ts` | 7 tests: subscription, webhook, both notifications, activity for signed-in only, failure isolation, missing row. |
| `packages/server/src/domains/forms/activity.ts` | `forms.submitted` v1 activity type (`form_id`, `form_version`, `consent_granted`). |
| `packages/server/src/domains/forms/routes.ts` | Admin API: forms CRUD, publish/archive, submissions list/detail/delete, CSV export (permission-gated). |
| `packages/server/src/domains/forms/routes.test.ts` | 7 tests: org scoping, create validation, 404, publish/archive, submission filters, soft delete, CSV content type. |
| `packages/server/src/domains/forms/events.ts` · `index.ts` | Event names, public exports. |
| `packages/server/src/domains/forms/test-storage.ts` | In-memory `DocumentStorage` for the lifecycle tests. |
| `packages/catalog/src/core.ts` | Catalog schemas: `FieldPhone`, `FieldUrl`, `FieldDate`, `FieldRating`, `FieldConsent`, `FieldChoiceGroup`, `FieldHoneypot`, `FormBlock`; actions `loadPublicForm`, `submitForm`. |
| `packages/client/src/core/components/forms/field-controls.tsx` | Presentational controls (text, long text, select, checkbox, phone, url, date, rating, consent, choice group, honeypot). |
| `packages/client/src/core/components/forms/field-blocks.tsx` | Catalog blocks for the 7 types shadcn does not ship, bound with `useBoundProp`. |
| `packages/client/src/core/components/FormBlock.tsx` | The session: loads by slug, renders from the definition, validates with the **same** validator, submits via the catalog action, success/error states. |
| `packages/client/src/core/forms-state.ts` · `forms-api.ts` · `actions/forms.ts` | State paths, capability transport (publishable key + `Idempotency-Key`), action handlers. |
| `packages/workers/src/routes/proxy.ts` | Forwards the client address as `x-client-address` (rate limiting only, never identity). |
| `packages/server/src/domains/capabilities/{registry,routes}.ts` | `CapabilityContext.clientAddress`. |
| `packages/server/src/platform/redis-counter.ts` | Fixed-window counter (fail-open at the call site). |
| `packages/server/src/domains/schedules/definitions.ts` | `forms-retention-purge` schedule (dry-run by default, 500 rows/run). |
| `packages/server/src/bootstrap.ts` · `drizzle.ts` · `drizzle.config.ts` · `domain-events.ts` | Wiring, schema registration, `FormEvents` in the analytics event sources. |
| `packages/client/src/admin/components/forms/FormsAdmin.tsx` | The operator surface: **list** (create, publish, archive, submissions), **editor** (title/description/settings + a field table with type, required, options, reorder, remove), **submissions** (filter, expand to label→answer, CSV, delete). |
| `packages/client/src/core/actions/forms-admin.ts` | Panel actions: load/create/save/publish/archive forms, load/delete/export submissions. Publish saves the supplied draft first, so "Publish" never ships a stale revision. |
| `packages/catalog/src/{admin-components,admin-actions}.ts` | `FormsAdmin` panel schema (flat props, 34 labels) and the eight admin action schemas. |
| `packages/layout-defaults/src/{labels,specs,index}.ts` | `formsAdminLabels`, `adminFormsSpec`, the `admin_forms` catalogue entry, and the sidebar item. |
| `packages/client/src/{platform-routes,auth/admin-routes}.ts` | `/admin/forms` → template `admin_forms`, route id `forms`. |
| `packages/auth/src/capabilities.ts` | `FormsAdmin` classified: visible with `CONTENT_DRAFT_WRITE`; the publish call itself needs `CONTENT_PUBLISH` at the route. |

---

## Deviations from the RFC (and why)

1. **Forms are written directly through `DocumentStorage`, not the `content` service.** The content service requires a
   registered `content_type` row, which would make "can this tenant have forms" depend on a seed step. Forms carry
   their own validator, so the row is created with `storage.createDocument` and the contract lives in one place.
2. **Versioning is `data.revision` + `form_version` snapshot rows** (`type: "form_version"`, `key: formId`,
   `segment: r{n}`) rather than successive `documents.version` rows. Content updates are in-place and do not bump
   `version`, so the RFC's "publish creates version N+1" needed an explicit snapshot; the snapshot is also what
   `resolveVersion` reads when a submission arrives against an older revision.
3. **`forms.render` is a POST capability, not a new public GET route.** It keeps the "no new edge route" property;
   a GET would have meant a new `PUBLIC_ROUTES` pattern (a worker change) for the same result.
4. **A slug is stable across renames.** Renaming a form keeps the URL already shared; changing it is explicit.
5. **A consent field is implicitly required.** A consent checkbox a visitor can skip does not record a decision.
6. **Public capabilities also declare `permission: STOREFRONT_VIEW`.** The capability route refuses an authenticated
   caller when a descriptor has `publicAccess` but no `permission`; without it a signed-in visitor submitting a form
   would get a 403.
7. **The client address is forwarded by the edge** as `x-client-address`. The origin hashes it with the org as salt
   before storing; it is used only for the per-address rate limit.
8. **`FormBlock` renders from the form definition**, not from a stored `presentation` spec. The spec is what the
   operator will customise later ([RFC-FORM-002](RFC-FORM-002-LOGIC-AND-COMPUTE.md)); for the base, one source of
   truth (the fields) is the safer default, and the catalog field blocks remain available for composed pages.

---

## Live verification (2026-11-25, Rancher k3s + host API)

The local stack is **infra in Rancher k3s, app on the host** (`docs/2026-11-11/LOCAL-RANCHER-ENV.md`), not podman.
Port 3000 is unbindable on this machine (Windows excluded range), so the API runs on **3100** — the port
`packages/workers/wrangler.toml → API_ORIGIN` expects.

```
k8s: postgres/redis/clickhouse/zitadel/vault/keto/nango/s3 (namespace noname)
host: PORT=3100 pnpm --filter @noname/server dev · pnpm --filter @noname/workers dev (:8787)
db:   pnpm --filter @noname/server db:push  → form_submissions + 4 indexes created
```

Path exercised: `edge :8787 → API :3100 → k3s Postgres`, org resolved from `x-org-id` (the edge's fallback when the
host does not resolve). Two harnesses, 21 checks, all passing:

| Check | Result |
|---|---|
| catalog → publishable key · operator login (PKCE body) | PASS |
| create form → publish rev 1 | PASS |
| `forms.render` anonymous | PASS (version 1, 4 fields) |
| `forms.submit` anonymous | PASS |
| replay with the **same** `Idempotency-Key` | PASS — same submission id |
| replay with a **new** transport key, same `clientKey` | PASS — same submission id (repository dedupe) |
| unknown field (`isAdmin`) | PASS — 400 with both field errors |
| honeypot filled | PASS — 200, row stored as `spam`, 30-day retention |
| list submissions | PASS — one row, `consent_version = v1` |
| CSV export | PASS — labels as headers (`Name,Email,Topic,I agree to be contacted`) |
| edit → publish rev 2 | PASS |
| old client still on rev 1 | PASS — accepted against v1 |
| rev-2 client sending a v1-only field | PASS — 400 |
| old submission keeps `form_version = 1` | PASS (versions `1,1`) |
| soft delete | PASS — hidden from the list, the other row remains |

Database evidence (`form_submissions`): submitted rows carry `consent_version = v1`, `meta.locale = en-US`,
`retention_until = +365 days`; spam rows carry no consent and `retention_until = +30 days`.

**One failure, by design and now proven:** the operator alert fails with
`Notification template not found: form.submitted` — caught and logged, the submission still succeeds. There is no
seeded template for that trigger yet, so the email half of the fan-out is silent. Seeding one (and a confirmation
trigger on the form) is the next piece of work.

## Public form page and browser verification (2026-11-25)

**`/f/<slug>` now exists.** `FormBlock` takes `slugFromPath`, so the last path segment is the form slug; `form_page` is
a product-owned standalone layout, and `ROUTE_TABLE` maps `/f` (prefix) to it with `requiresAuth: false`. The demo
seed publishes a `contact` form, so a fresh install has a working public URL instead of an empty panel.

**Browser pass (headless Chrome, Playwright vendored in the workspace, store host mapped by a resolver rule — no hosts
edit):**

```
PASS  public form page renders              /f/contact
PASS  fields come from the definition       Name * · Email * · What is about? · Message * · consent · honeypot
PASS  anonymous submission succeeds
PASS  success message shown                 "Thanks — we will be in touch."
PASS  no console errors
```

Database row from the browser: `status=submitted`, `form_version=1`, `consent_version=v1`,
`meta.page=/f/contact`, `meta.locale=en-US`, `data.email=visitor@example.com`.

The client now sends `page`, `locale`, `referrer` and `utm_*` with every submission (previously `meta` was empty from
the browser), which is what makes the admin's attribution columns meaningful.

**Admin panel browser pass: blocked by the environment, not by forms.** The session token from
`/api/auth/yogastore/login` carries **no project-roles claim** (`urn:zitadel:iam:org:project:roles` is absent), so the
permission projection drops every panel. Evidence: `/admin` and `/admin/content` show "You do not have access to this
panel" for the demo admin as well, while `/admin/forms` renders the shell with no panel body. `/admin` and
`/admin/content` are pre-existing surfaces, so this is an identity/env issue (grants or scope after the ZITADEL pod's
11 restarts), not a forms regression. Fixing it needs the demo users' project grants re-established (re-run
`init:zitadel` + seed, or re-grant the admin role), after which the same browser script should be re-run.

## Fan-out templates and pinned-revision labels (2026-11-25)

**Notification templates.** The fan-out was failing to find its templates for a subtle reason: `template_key` must match
`^[a-z0-9]+(?:-[a-z0-9]+)*$` ([email-template.ts](../../packages/server/src/domains/notifications/email-template.ts)),
so dotted keys like `form.submitted` are rejected and the lookup falls through to "not found". The platform convention
is kebab-case (`agent-task-complete`, `welcome`), so the forms notifications now follow it:

| Trigger | Template (seeded) | Category |
|---|---|---|
| `form-submitted` | `form-submitted` — "New form submission" | operational |
| `form-confirmation` (a form opts in via `settings.confirmationTrigger`) | `form-confirmation` — "Thanks for your answer" | transactional |

The **event** stays `forms.submitted` (analytics, webhooks, audiences), only the notification trigger is kebab-case.
`resolveTemplateId` falls back to the trigger name when no trigger map is configured, so no tenant-settings mapping is
needed. The demo seed publishes the `contact` form with `notifyEmails` and that confirmation trigger, and now
**republishes after every upsert** — the fan-out reads the frozen revision, so updating only the draft left the
published contract with the old settings (which is exactly what the first test run hit).

Verified on the running stack, after a browser submission:

```
comms_deliveries: form-submitted    → ops@example.com     queued (resend)
                  form-confirmation → visitor@example.com queued (resend)
comms_contacts:   ops@example.com, visitor@example.com     source "send"
```

So the submission → contact join the comms program needed is exercised by the forms path.

**Pinned-revision labels.** The submissions page now returns `definitions` keyed `${formId}:${formVersion}` — the field
labels of the exact revision each row was validated against — and the panel labels each expanded answer from that, with
`rev N` shown next to the timestamp. Proven with a purpose-built form: publish rev 1, submit, rename `Message` →
`How can we help?`, publish rev 2, submit again. The rev-1 label stays `Message`, the rev-2 label is the new one, and
both rows resolve their own snapshot.

## Why the admin panel was blank — two root causes, both fixed (2026-11-25)

The browser pass for the admin panel was blocked for a while. It turned out to be **two independent defects**, neither of
them in forms:

**1. The OIDC app never asserted roles into the access token.** `projectRoleAssertion` was on (roles go into the *ID*
token), but ZITADEL's *application* setting `accessTokenRoleAssertion` — default **false** — was never set by any of our
provisioning paths. The server verifies the **access token** and projects permissions from its roles claim, so every
token arrived with the project in `aud` and `urn:zitadel:iam:org:project:roles` missing.
Fixed in `scripts/init/zitadel-oidc.ts` (`createOidcApp` + `ensureOidcAppConfig`), so `pnpm init:zitadel` repairs an
existing app instead of only new ones. Verified: the token now carries `roles: { admin: {…} }`.

**2. The edge-assertion path mapped staff roles through the service-role table.** With stage 2 identity (the edge mints
a signed assertion instead of forwarding the bearer token), `resolveSchemaPermissions` expanded the asserted roles with
`permissionsForServiceRoles` — which only knows `platform_operator`, `eval_operator`, `eval_reader`. A human `admin`
expanded to **zero permissions**, so the projection dropped every panel. This is why enabling the assertion made the
blank panel *worse*, and why `/admin`, `/admin/content` and `/admin/forms` failed identically.
Fixed in `domains/edge/schema-permissions.ts`: asserted role keys are expanded through **both** tables (staff roles via
`expandPermissionsFromKeys`, service roles via `permissionsForServiceRoles`), in the org branch and the platform
branch. Regression test: `schema-permissions.test.ts` (staff role grants write permissions, read-only role does not,
service role still expands, unknown keys ignored).

**Environment side (not committed — gitignored):** stage 2 also needed a key pair locally. `.tools/forms-edge-assertion-setup.mts`
generates one and writes the edge half into `packages/workers/.dev.vars` and the verification half
(`EDGE_ASSERTION_JWKS_URL/ISSUER/AUDIENCE`) into `.env`; the edge then serves `/.well-known/jwks.json` (verified 200).

**Result:** with both fixes, `GET /api/edge/schema/yogastore?template=admin_forms` returns the panel
(`elements: StackBase, MountAction, FormsAdmin`), and the browser pass covers render → create → publish → submissions.

## Localized labels, dev-loop retry, and the outbox that was not (2026-11-25)

**Localized field labels.** A field's `label` is now `string | Record<locale, string>`. Resolution lives in one place
(`resolveFieldLabel` in `@noname/documents`: exact locale → base language → fallback → any non-empty), and `forms.render`
takes an optional `locale`, resolving labels **before** the browser sees them — so the renderer never carries locale
logic. The client asks for the visitor's locale (`?lang=` wins, then `navigator.language`). The admin editor shows a
"Translations" disclosure with one input per tenant locale (loaded from tenant settings). CSV headers and the pinned
submission labels use the default-locale label.

Verified live: `Email → Courriel`, `Name → Nom` published on the demo form, then
`forms.render` with `locale=fr` returns `Nom · Courriel · …`, with `locale=de` falls back to English, and the browser at
`/f/contact?lang=fr` renders the French labels (6/6 browser checks).

**Dev outbox — removed on request.** I had added a local fallback that wrote emails to `.mail/` and marked the delivery
`sent` when no comms credentials exist. That was wrong: it reports "sent" for a message that never left the machine, and
a delivery log is only useful if `sent` means sent. Reverted (`worker.ts`, the adapter, the ignore entry). The honest
state stays: a tenant without comms credentials gets `failed: No comms credentials configured`, which is accurate and
visible in the delivery log; connecting a provider is what makes mail leave.

**Dev-loop retry.** The edge now retries a **GET/HEAD** upstream request up to three times on a thrown network error
(150 ms, 300 ms backoff) — the dev API restarts on every save, and a read landing in that window used to surface as a
502 mid-page-load. Writes are never replayed, and an HTTP response is never retried (a 500 from the origin is an
answer, not a transport failure). Tests: a GET that fails once then succeeds makes two upstream calls; a POST that
fails makes exactly one.

**Repository hygiene.** `packages/workers/.dev.vars` was tracked by mistake (`147b900`) while holding
`WORKER_SERVER_SECRET`; the edge assertion keys would have landed in it too. It is now untracked and ignored, with a
`.dev.vars.example` template. **The committed secret remains in git history** — rotate `WORKER_SERVER_SECRET` if that
history is shared.

**Browser harness.** The combined pass now fills every control and covers login → admin panel → create → publish →
submissions → public page → submit (8/8, no console errors). The earlier failures on the public step were the harness
leaving a required field empty (the form correctly rejected it) plus dev-server restarts surfacing as 502s — neither was
a form defect.

- **Admin panel browser pass** — unblocked (see above): the panel renders and create → publish → submissions all pass.
