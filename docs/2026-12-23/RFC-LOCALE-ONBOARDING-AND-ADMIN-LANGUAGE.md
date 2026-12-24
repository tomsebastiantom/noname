# RFC — explicit site defaults, locale onboarding, and admin-UI language

**Status:** Proposal. The separate `seed:demo` demo-directory step (Q11) is implemented; no other
feature code, contract, seed/layout data, migration or translation JSON is implemented. The
remaining implementation starts only after owner approval.
**Date:** 2026-12-23 (America/New_York)
**Area:** signup/tenant-registry provisioning, tenant locale settings, auth profile preferences,
admin registry/layout labels, platform and tenant admin UI
**Reviewed UI:** [UI-LOCALE-ONBOARDING-AND-ADMIN-LANGUAGE.md](./UI-LOCALE-ONBOARDING-AND-ADMIN-LANGUAGE.md)
**Related:** [SIGNUP-SELF-SERVE.md](../2026-12-08/SIGNUP-SELF-SERVE.md) ·
[IMPLEMENTATION-LOCALE-ROUTING.md](./IMPLEMENTATION-LOCALE-ROUTING.md) ·
[LIVE-WALK-LOCALE-ROUTING.md](./LIVE-WALK-LOCALE-ROUTING.md) ·
[SPEC-DRIVEN-UI-REVIEW.md](./SPEC-DRIVEN-UI-REVIEW.md)

## 1. Summary

Today a new tenant gets an implicit `en-US` site default because tenant settings synthesize
`DEFAULT_LOCALES = ["en-US"]` when no locale has been chosen. Neither self-serve signup nor the
platform operator's tenant creation asks for a language. The admin UI is English source copy and has
no user language preference.

This RFC makes that choice explicit:

- a tenant has **one default locale**; it is the public site's default, the unprefixed URL language,
  and the default language of the admin UI;
- a new tenant's default is chosen during onboarding — by the platform operator when it creates a
  tenant, or by the first tenant admin for a self-serve tenant — instead of being assumed;
- the first tenant admin has an onboarding UI; the platform operator has a tenant onboarding UI;
- a staff member can choose a personal admin-UI language; that preference is saved in the user's
  profile and is an override, never a second tenant default;
- admin labels can be localized from seeded label packs; the tenant default drives the default admin
  language, and the user preference overrides it only for that user's admin UI.

The existing tenant default-change migration remains the only way to change a configured default.

## 2. Current behavior (verified)

- Self-serve signup accepts only `{ email, slug }` (`packages/contracts/src/tenant.ts:
  signupRequestSchema`). After verification it starts provisioning with a slug and idempotency key
  (`packages/server/src/domains/tenant-registry/signup/service.ts: materialize`). It has no locale
  field.
- **Signup is a custom catalog component, not the tenant Forms product.** The `/signup` page is a
  product-owned, platform-only layout whose body is the bespoke `SignupForm` catalog component
  (`packages/client/src/signup/SignupForm.tsx`). It implements the request/verification/provisioning
  state machine and currently calls `signup-api` directly. Signup labels are layout props; its
  fields, validation and flow are code. There is no tenant form-definition record or tenant-editable
  JSON column for signup, and tenants cannot manage it. This RFC does not migrate it to the Forms
  product.
- The platform-operator tenant create body accepts `orgId?`, `slug`, `idempotencyKey`, `seed?`
  (`packages/server/src/domains/tenant-registry/provisioning/http/api.ts`). The platform console
  sends only slug and an idempotency key. Provisioning's steps are directory, identity, eval
  account, layouts and invite; none writes locale settings or a tenant-settings row.
- A new tenant's settings are synthesized by
  `packages/server/src/domains/documents/services/tenant-defaults.ts`:
  `locales: ["en-US"]`, `defaultLocale: "en-US"`, with the missing-locale policy defaulting to
  `not_found` (from L85). `tenantSettings.get` returns those defaults when no row exists and does not
  create a row.
- **Demo-seed directory gap.** `init:zitadel` creates the ZITADEL demo org and `seed:demo` seeds the
  demo tenant's documents and sets its tenant-settings slug. That slug write delegates to the
  site-domain service, but `syncDirectory` deliberately returns when the org has no directory row, so
  it never creates one. Only `scripts/init/platform-accounts.ts` ensures the platform org's row. A
  fresh reset + seed therefore leaves `yogastore` out of the platform console. `Backfill existing`
  cannot add it — it only provisions directory rows that already exist. The demo fixture owner
  (`seed:demo`) now writes this row in its `demo-directory` CLI step (separate seed fix).
- Admin panels are platform-owned `admin_panel` documents with flat label props; the account panel
  has an `AccountAdminForm`, and the admin shell has its own product-owned labels. There is no
  admin-UI locale preference and no label-pack mechanism.
- L85 shipped the locale registry, explicit tenant `defaultLocale`, adding languages later, and the
  preview/digest migration for changing a default. It explicitly did not localize the admin UI.

## 3. Goals

1. **One tenant default.** Remove the implicit new-tenant assumption. The tenant `defaultLocale` is
   the single authority for the public site and the admin default.
2. **Two onboarding UIs.**
   - a platform-operator onboarding UI that creates a tenant with an explicit initial default;
   - a tenant-admin onboarding UI that captures/confirms the site default for a self-serve tenant
     and lets the admin set their own admin-UI language.
3. **One admin language per user.** A profile preference exists; it overrides the tenant default for
   the admin UI only. It never changes the public site's default or content routing.
4. **Admin label packs.** Admin copy can be seeded per locale as platform-owned data. The UI keeps
   flat props; a label pack is resolved into the admin manifest/shell, not looked up in TSX.
5. **No silent fallback for public content.** A tenant without a configured site default does not
   serve its public site in any language. This repository is pre-production: no backfill is added;
   a fresh reset + seed must write explicit site defaults, and the `en-US` tenant fallback is removed
   from live reads once the seed path is complete.
6. **Add languages later.** After onboarding, tenants use Settings → Languages to add/remove site
   languages and the existing migration to change the default.

## 4. Non-goals

- Localizing public signup, the public site, transactional email or notification templates.
- RTL, localized currency/number formats, or content authoring translations.
- Per-user public-site language preferences. A visitor's language remains URL/content based.
- A second tenant-level setting for the admin UI.
- A platform-wide/official default language for all tenants. The operator chooses per tenant; the
  code base language is source copy, not a tenant default.
- Replacing the L85 default-change migration; onboarding may initialize a default only before the
  tenant is configured, never silently rewrite a configured default.
- Migrating public signup to the tenant Forms product or making signup fields tenant-configurable
  JSON. Signup is a platform-owned auth/provisioning state machine; a custom catalog component is
  the right shape. If Q1 chooses signup capture, that is a contract/table/provisioning/component
  change (and would include moving its direct signup API calls to catalog actions), not a Forms
  migration.
- Seeding actual non-English admin translations in this RFC. This RFC defines the label-pack
  mechanism and the base/pilot packs; the translation JSON is the owner's follow-up data deliverable.

## 5. Decisions

| # | Decision | Rationale |
|---|---|---|
| D1 | **One tenant `defaultLocale`.** No `adminDefaultLocale` or other tenant-level admin default. | A second default would drift. The public site, unprefixed URLs, and the admin UI fallback all follow the same value. |
| D2 | **Self-serve signup stays email + slug.** The first tenant admin selects the site default in the tenant-admin onboarding UI. | Integrates the existing signup flow without adding a language field to the unauthenticated signup component; the tenant admin onboarding is the requested capture point. |
| D3 | **A self-serve tenant is created in a `site-default pending` state.** Its public site is not served until onboarding selects a default. Platform-created tenants get their explicit default at creation. | No implicit `en-US` is ever served as a new tenant's default. |
| D4 | **Platform onboarding requires the default at tenant creation.** The platform-operator onboarding path is the canonical create path; the platform create contract accepts/requires `defaultLocale`. The inline create path cannot bypass this. | A platform-created tenant must not begin with an unconfigured default. |
| D5 | **The tenant-admin onboarding UI is a seeded admin panel/route, not a hand-written client page.** It is reachable from the signup/invite login redirect and is gated by the site's pending state. | Follows the spec-driven UI pipeline and the skill's no-hand-written-routes rule. |
| D6 | **Admin-UI language is a per-user profile preference, resolved per surface.** Tenant admin surface: preference → tenant default → base pack. Platform console: preference → platform base pack. The platform org's public-site locale list is not the console language gate. | One tenant default plus an explicit per-user override; the console preference does not create a second tenant default or alter a public site. |
| D7 | **The tenant default must have an admin label pack.** The onboarding/default-change language list is the supported site locales that also have an admin pack. Additional site-only locales can be enabled for content later but are not eligible to be the default until they have a pack. | Keeps "one default" true across the public site and admin UI rather than falling the admin UI back to another language. |
| D8 | **Admin labels are localized by platform-owned, seeded label packs** keyed by panel/route/shell location + flat prop name. The pack is applied when the admin manifest/shell is resolved; components still receive flat strings. | Translation data is not TSX. It does not overwrite operator-edited base panel specs, and it keeps components catalogue-driven. |
| D9 | **Admin-UI language options are surface-specific.** A tenant admin sees that tenant's enabled site languages that have a pack. A platform operator sees **all seeded admin packs**, independent of any tenant's enabled site languages and of the platform org's public-site locales. The selector is shown when more than one eligible language exists. | Matches "once they enable more languages"; the platform console has no single tenant context and should not be gated by tenant data. |
| D10 | **Default changes after onboarding go through the existing preview/confirm migration.** The onboarding action may initialize only when the site is pending; on an already-configured tenant it cannot replace the default outside Languages. | One authority for changes; no bypass through onboarding. |
| D11 | **Pre-production reset/seed policy: no backfill.** The developer database is disposable; the fixture bootstrap must write explicit site defaults and ensure the demo tenant's directory row (`seed:demo`-owned upsert or Q11's platform provisioning path). No legacy-tenant backfill script is added. | The owner rejected backfill at this stage; a complete seed is the source of truth. A production data migration would be a separate future decision. |
| D12 | **No global platform-wide default language setting is added.** The platform operator selects each tenant's initial default in onboarding and can edit it in Languages. | A global default would be a second tenant default and would pull the feature back toward the implicit assumption. |
| D13 | **The admin label packs are platform data, seeded from JSON.** The owner can seed additional translation JSON after the mechanism lands. Unknown pack keys are rejected at seed time; missing translations fall back to the base source text at render time. | Enables the owner's planned language JSON while catching drift and preserving a usable UI. Base-text fallback is a message-level safety net, not a tenant default. |
| D14 | **No public site is served without a chosen default.** The public edge returns a setup/unavailable response rather than an English fallback. The exact status/copy is an implementation detail; the invariant is no language fallback. | Enforces the owner's no-fallback requirement. |
| D15 | **Platform console language preference is not a tenant-locale control.** It changes only that operator's admin labels. L85's per-tenant Languages form remains a separate, tenant-scoped capability; Q10 asks whether platform operators should retain its edit access. There is no platform-wide language enable/disable or default. | The console serves many tenants and has no single tenant context; its language preference must not be confused with the per-tenant Languages data it can manage. |

## 6. Flows

The detailed UI composition and the `/spec-driven-ui` review are in the
[UI proposal](./UI-LOCALE-ONBOARDING-AND-ADMIN-LANGUAGE.md). The flows are:

### 6.1 Platform-operator onboarding

1. The platform operator opens the onboarding panel from the platform console.
2. They enter the tenant slug, required **default site language**, and optionally the first admin
   email. The language options are autonyms from the supported site/admin-pack set.
3. Creating the tenant passes `defaultLocale` to provisioning. The site settings are written
   explicitly and the site is marked ready; the public site can serve the chosen default.
4. If an admin email was supplied, the operator invites the owner; the invite login link targets the
   tenant-admin onboarding.
5. The tenant list and Languages panel show the tenant and its explicit default. The operator can
   change it later only through Languages/preview/confirm.

The existing inline "New tenant slug" creation form must either become a link to this onboarding or
require the same language field; there must not be an alternate platform UI path that creates a
tenant without a default.

### 6.2 Self-serve tenant onboarding

1. Public signup remains `{ email, slug }`. Verification starts the existing provisioning pipeline.
2. The tenant is created **site-default pending**. Provisioning still creates directory/identity/eval
   account/layouts and invites the signup owner, but it does not synthesize a public site default.
3. The owner's first login goes to the tenant-admin onboarding panel. Its site-default step is
   required; the public site is not served while pending.
4. On completion, the action writes the explicit site default/locales (missing-locale policy 404)
   and marks the site ready. The admin may optionally choose their own admin-UI language at the same
   time.
5. The admin lands on the dashboard. The public site now serves the explicit default. Additional
   site languages and any later default change use the existing Languages/migration UI.

If the tenant was created by the platform operator with a default, the tenant admin onboarding
shows the default for confirmation; it cannot replace it outside the normal migration. If the tenant
has legacy/no explicit default, the onboarding can initialize it.

### 6.3 Admin-UI language

1. A staff member opens the new Account-section **Admin language** panel (tenant) or its platform
   console equivalent.
2. The panel shows the current user preference and the eligible admin languages. On a tenant
   surface it also shows the effective site default read-only; "Use site default" clears the
   preference. On the platform console there is no tenant default: clearing the preference returns
   to the platform base pack.
3. The action writes only the user's profile preference. Changing it refreshes that user's admin
   labels; it does not change the tenant default, public URLs, content, or another user's UI.
4. The tenant-admin onboarding can set the same preference initially. The admin language panel is
   the later change point.

### 6.4 Scope of language controls

| Control | Who can set it | What it affects | What it does not affect |
|---|---|---|---|
| Platform console admin language | each platform console user | that user's platform/admin labels; options are all seeded admin packs | no tenant's enabled site languages, default or public site |
| Tenant admin language | each staff member of that tenant | that user's tenant-admin labels; options are the tenant's enabled site languages with packs | the tenant default, public URLs/content or another user's UI |
| Tenant Languages | tenant admin for their own tenant; platform operator through the per-tenant Languages form | that one tenant's enabled site languages, missing-locale policy and default (default through preview/confirm) | the platform console's UI language, any other tenant, or any global setting |
| Platform-wide language toggle/default | nobody; not in scope | — | — |

The platform operator therefore has two independent language controls: their own console
preference (all seeded packs) and the per-tenant Languages form (that tenant's data). The console
preference never enables/disables any tenant's site language. Tenant admins can manage only their
own tenant.

## 7. Architecture and data

### 7.1 Site-default setup state

The current settings read synthesizes `en-US`; that cannot distinguish "not chosen" from "chosen
English". Add an explicit, persisted site-default readiness state to the tenant. Recommended:
`siteLocaleReady` (or an equivalent explicit `siteLocaleSetup.state`) on the tenant settings
record. The seed path writes explicit defaults and readiness; no backfill is added. Do **not** infer
readiness from the presence of an `en-US` value or from the absence of a settings row.

- New self-serve tenant: state pending until onboarding completes.
- New platform-created tenant: explicit default written during creation; state ready.
- Seeded/demo tenant: a fresh reset + seed writes its explicit default/locales and marks it ready.
- Public edge: if the tenant has a slug but the site default is not ready, do not resolve/serve the
  public site in any language. The admin UI and login continue to work.
- The exact persistence shape (a field on tenant settings vs a small tenant setup row) is an
  implementation choice; the state must be explicit and readable by the public edge, the admin
  onboarding, and the platform console.

The L85 `SiteLocaleSettingsService` remains the owner of the locale update rules. Add an
initialization operation that sets the first default/locales only while pending; normal default
changes still use preview/digest migration. Provisioning needs a callback/port to initialize the
platform-created tenant's locale state without coupling the provisioning domain to documents
adapters.

### 7.2 New tenant creation

- Extend the platform create input/contract with `defaultLocale`; require it on new tenant creation
  through the onboarding path.
- Extend provisioning's inputs (or use a composition callback) to carry the site default for
  platform-created tenants; write the explicit settings and ready state before/at the point the
  tenant can be served.
- Self-serve provisioning carries no default; the tenant starts pending. The signup service remains
  locale-agnostic.
- The invite/login URL for the first tenant owner includes the onboarding destination. The signup
  `loginUrl` and the platform invite path should use it; the destination is a convenience, while the
  pending-state gate is the enforcement.

### 7.3 Admin language preference

- Add a per-user `preferredAdminLocale` (working name) to the user's profile/preferences. It is
  self-service and does not require changing another user's profile.
- Extend the profile/preferences API or add a dedicated self endpoint to read the effective admin
  language/options and save a preference. Validate the locale against the admin label packs and the
  surface's eligibility.
- Effective admin locale resolution is surface-specific:
  1. tenant admin surface: the user's preference if eligible → that tenant's default (which by D7
     has a pack) → the base/source admin pack for pending/bootstrap;
  2. platform console: the user's preference if it has a seeded pack → the platform base admin
     pack. The platform org's public-site default is not the console fallback, and no tenant's
     locale list is consulted.
  The L85 tenant default remains the only tenant default. The per-user preference is an override,
  not another default.
- The preference is global to the user in v1 (one person, one admin UI language). If per-tenant
  language is required later, the preference can move to membership scope; that is an approval
  question, not assumed here.
- The admin manifest's labels depend on the user's preference; the admin manifest cache and client
  refresh must key on the effective admin locale / authority. The admin host can reload the manifest
  after saving the preference.

### 7.4 Admin label packs

- The platform admin label packs are platform-owned data, seeded from JSON. Proposed pack shape:
  `{ locale, shell: { shellLabel: "..." }, routes: { seedKey: { title, section } }, panels:
  { panelSeedKey: { elementId: { propName: "translated value" } } } }`.
- The base source labels remain the current platform labels; the pack provides per-locale overrides.
  The manifest/shell resolver merges the effective pack into flat props before rendering. Missing
  translation keys fall back to the base source string; seed validation catches unknown panel/element
  /prop keys.
- The admin panels' operator-edited base labels are not overwritten by seeding a pack. Localized
  labels are separate data. The existing example: admin panels are platform-owned; a tenant admin
  cannot alter them.
- Admin shell labels, route/nav titles/sections, and panel props are all in the pack's scope. The
  base `AdminShell` labels are product-owned in the layout catalogue; the host resolves the shell
  labels through the same locale resolver.
- Label packs do not change page structure, action schemas or component props. Components still read
  flat strings.
- The UI will add new labels for onboarding and the admin language panel. They must be seeded, and
  the new panel/route records seeded. The existing admin-panel seed's missing-string-prop merge is
  how label additions to published panels are handled; new panels/routes are new seed records.

### 7.5 Seed changes

- Add the new admin panels/routes for platform onboarding, tenant onboarding, tenant admin language
  and the platform admin language panel. Keep onboarding off the normal nav; link it from the
  invite/login path. The admin language panels belong in the Account/platform sections.
- Add their English base labels to the layout/admin seed.
- Add a platform label-pack seed command/schema. The base pack is the source; alternate packs are
  seeded later from the owner's JSON. No pack is required for the onboarding UI to render its base
  copy.
- The platform tenant panel's existing create form is removed or redirected to onboarding; no
  duplicate create path without a default.
- **Implemented (separate seed fix):** add the demo tenant's `tenant_directory` row to `seed:demo`
  ownership (org id + demo slug, active,
  provisioning-ready). Because seeding profiles are API-only, the contained route is a DB-backed
  step in the seeding CLI after the API profile; the CLI already owns DB clients for other seed
  steps. Alternatively, making `site-domain.syncDirectory` create a missing row would make the
  existing slug write create it, but that changes behavior for every pre-directory org. Do not put
  this in `scripts/init/platform-accounts.ts`; that mixes platform identity bootstrap with the demo
  fixture. `Backfill existing` must not be used for this.
- Seed the demo tenant with an explicit default/locales and site-ready state, or deliberately seed a
  pending tenant for the onboarding test. Do not let a fresh seed depend on the synthesized `en-US`.
- Add a seed regression test that runs the fresh init/seed sequence and asserts the demo directory
  row exists; no backfill step is part of the sequence.
- **Separate UI seed requirement:** the language-selector/onboarding UI adds new admin panels/routes,
  new base labels and label packs. Those must be in the admin-registry/label-pack seed for a fresh
  reset + seed to render them. The existing label-prop merge only handles *new string props on
  already-published panels*; a new panel/route is a new seed record. This is separate from the demo
  `tenant_directory` gap and must be covered by the M3/M4 seed tests.

## 8. Pre-production seed policy (no backfill)

This repository is pre-production and the developer database is disposable. The adoption path for
this RFC is **recreate + init/seed**, not a data migration. No backfill script is added.

**Expected fresh sequence (minimal fixture path):** migrate/recreate the DB → `init:zitadel` (creates
the demo org) → `seed:demo` seeds the tenant's documents/settings and its CLI-owned DB step upserts
the demo tenant's `tenant_directory` row using the same org id and slug → the admin-registry seed
adds platform admin panels/routes. The platform console then lists `yogastore`; there is no Backfill
step. If Q11 instead chooses the platform provisioning path, the tenant creation's directory step
writes the row automatically and the seed step is removed.

**Why not rely on the platform tenant-creation step alone?** The platform provisioning pipeline is
the only current code path that creates a tenant *and* writes its directory row automatically.
The current demo bootstrap does not call it: `init:zitadel` creates the ZITADEL org directly and
`seed:demo` seeds an already-existing org. Reordering those current seed steps therefore does not
invoke platform provisioning and does not create the directory row. The choice is either (a) keep
the fixture bootstrap and have `seed:demo` explicitly upsert the directory row (the minimal
pre-production fix), or (b) change the demo bootstrap to create the demo tenant through the platform
provisioning path so the row is automatic. Option (b) is cleaner authority-wise but is a larger
change to the demo identity/admin setup; Q11 asks the owner to choose.

**Separate quick-fix candidate:** if we keep `init:zitadel` creating the demo org, have `seed:demo`
own the row. Seeding profiles are API-only, so the contained implementation is a DB-backed step in
the seeding CLI after the API profile — the CLI already owns DB clients for other seed steps — using
`ZITADEL_DEMO_ORG_ID` and the demo slug. It stays one `pnpm seed:demo` command and does not mix
platform identity bootstrap with demo fixture state. Changing `site-domain.syncDirectory` to create a
missing row would also make the existing slug write do it, but that broadens behavior for every
pre-directory org. This can ship as a standalone seed fix, with no Backfill and no dependency on this
RFC. It does **not** address the new admin-language UI seed; that is a separate requirement in
§7.5/M3/M4.

1. The `seed:demo` path that owns the demo fixture must ensure:
   - the demo tenant's `tenant_directory` row (org id + demo slug, active, provisioning-ready);
   - the demo tenant's explicit default/locales and site-ready state (or a deliberately pending
     tenant for the onboarding test);
   - the admin panels/routes, base labels and any label packs.
2. **Before the separate seed fix, the seed did not do the first item.** `init:zitadel` creates the ZITADEL demo org and
   `seed:demo` seeds the tenant's documents and sets its settings slug; the site-domain
   `syncDirectory` deliberately returns when the org has no directory row, so the slug write does not
   create one. Only `scripts/init/platform-accounts.ts` ensures the platform org's directory row. A
   fresh reset + seed therefore still leaves `yogastore` out of the platform console. `Backfill
   existing` cannot fix that: it only provisions directory rows that already exist. `seed:demo` must
   create the row, or Q11's platform provisioning path must create the tenant through its directory
   step.
   The historical live-walk gap happened because the demo org predated the directory inventory and
   the seed had never been updated for it; the fix is to add the row to the seed sequence, not to
   backfill existing orgs.
3. The `en-US` tenant fallback is removed from live serving; no old data is preserved to need a
   backfill. The platform base/source admin labels remain for admin-UI bootstrap and untranslated
   keys.
4. The L85 default-change preview/confirm migration remains the product operation for changing a
   configured tenant's default later; it is not a data backfill.
5. If this code later runs in production, a real data migration/backfill must be designed then. It is
   explicitly not part of this pre-production RFC.

**No fallback boundary.** The tenant default has no implicit live fallback. Two different safeguards
remain and are not second defaults: (a) the platform base/source admin labels are used to render
the admin UI when no eligible tenant/admin pack exists (notably before onboarding); (b) an individual
untranslated key falls back to the base source string inside an otherwise valid pack. Both are
translation/rendering safeguards, not a tenant language default. If the owner wants zero key-level
fallback, missing keys must fail the label-pack seed instead of falling back; that is an approval
choice.

## 9. Permissions and security

- Platform onboarding requires the platform operator's write permission; tenant onboarding requires
  tenant-manage (the first owner has it). The admin-UI preference is self-only for staff.
- The L85 per-tenant Languages permission remains separate: a platform operator with platform write
  can edit the selected tenant's Languages; a tenant admin can edit only their own tenant's
  Languages. The platform console's own language preference grants no tenant-locale control and no
  global enable/disable/default.
- Locale inputs are validated through the shared locale registry and canonicalized; the initial
  default must be in the supported site+admin-pack set.
- Label packs are platform-owned; no tenant-supplied label content is rendered as trusted admin copy.
  Label values are data, rendered as text; no HTML interpretation.
- The pending-state gate must be enforced by the public edge/server, not only by the UI.
- Adding the preference and onboarding must not expose another tenant's data or allow changing
  another user's preference.

## 10. Implementation phases (after approval)

| Phase | Scope | Acceptance / gate |
|---|---|---|
| M0 | Explicit site-default readiness state + `defaultLocale` initialization service; **seed completeness**: demo fixture path per Q11 (platform provisioning auto-creates the directory row, or the init/seed writes it) + explicit demo default/ready, no backfill; platform create input gains `defaultLocale`; contracts/tests. | Fresh reset + init/seed shows `yogastore` in the platform console via the chosen path and an explicit default; new pending state distinguishable; no public serving with missing default; focused service/contract/seed tests. |
| M1 | Platform onboarding UI/panel/route, label seed, create/invite sequence, remove/bypass the unqualified inline create path. | Platform operator can create a tenant only with a default; invite/login leads to tenant onboarding; label/seed tests; focused UI tests. |
| M2 | Tenant admin onboarding UI/panel/route, site-default initialization, first-login link, public gate; admin-UI preference usable there. | Self-serve tenant is not served before onboarding; after save the chosen default serves unprefixed URLs; platform-created default is confirmed not overwritten; focused tests/live gate. |
| M3 | Admin label-pack schema/seed + manifest/shell resolver + profile preference endpoint + admin language panels (tenant/platform). | Alternating packs change admin labels only; nonexistent/disabled preferences fall back correctly; manifest cache/per-user behavior tested; no TSX label lookups; no hand-written routes. |
| M4 | Seed translation JSON (owner data deliverable) and live walk of both onboarding UIs + admin language. | Seed idempotent; existing panels preserved; label packs cover new surfaces; live walk passes with no fallback for new tenants. |

Each phase should land with focused tests, typecheck, seed verification and a live browser walk of
the new surface; the full suite should be rerun at the final merged phase unless the owner directs
otherwise.

## 11. Acceptance checklist

- A new self-serve tenant has no served public default until the tenant admin completes onboarding.
- A platform-created tenant cannot exist without an explicit default (UI and API).
- The tenant default is the single authority for the public site and the tenant-admin fallback; the
  platform console uses its own preference/base-pack resolution and has no tenant default.
- A staff member's admin language is stored in their profile and does not change the public site.
  Tenant admins resolve preference → tenant default → base; platform operators resolve preference →
  platform base.
- The tenant admin language selector only contains enabled tenant site languages with admin packs;
  the platform console selector contains all seeded admin packs and is not gated by any tenant's
  sites.
- The platform console's own language preference never enables/disables a tenant's site languages.
  The L85 per-tenant Languages form remains a separate permission (platform operator for a selected
  tenant; tenant admin for their own tenant); there is no global toggle/default.
- Admin labels remain flat props; translated labels come from seeded data; no `fetch` in new catalog
  components; no hand-written admin route pages; no `as never` at registry boundaries.
- Existing published panels are not structurally rewritten; the new panels/routes/labels are seeded
  and the label-prop merge handles label additions to published panels.
- A fresh reset + init/seed creates the demo tenant's directory row and explicit site default; no
  backfill is required. No live tenant is served from an implicit `en-US`. Missing translation keys
  have the documented base-source behavior.
- The default-change migration remains the only change path for a configured tenant.
- A live walk covers: platform onboarding with a non-English default; self-serve signup → tenant
  onboarding; public URL language; adding a later language; admin language switch and its lack of
  public effect; legacy tenant behavior.

## 12. Questions for owner approval (Q4 and Q11 resolved)

| # | Question | Recommendation |
|---|---|---|
| Q1 | Capture the self-serve default at public signup instead of tenant onboarding? | Keep signup email/slug and capture in tenant onboarding (D2). Signup capture would require a new signup field/contract and moving the existing signup form's direct API calls into actions; it would also remove the pending state. It is **not** a Forms-product change or a tenant-configurable JSON field. |
| Q2 | Is the admin-UI preference global to the user or per tenant membership? | Global profile preference in v1; if a person needs different admin languages per tenant, move/form the preference per membership later. |
| Q3 | Must the tenant default have an admin pack (as D7), or may a site-only default use a base admin-language fallback? | Require a pack so there is one default across both surfaces. A site-only fallback is a second display default. |
| Q4 | **Resolved by owner (2026-12-23):** platform-console admin language options. | **All seeded admin packs.** The console has no single tenant context and is not gated by the platform org's public-site locales. The console preference is not a tenant-language control. Tenant admins still get enabled site languages with packs. |
| Q5 | Onboarding site-default options: all supported site locales with an admin pack, or only a smaller initial pilot set? | Start with the site+admin-pack set; seed a pilot pack first, then add packs. |
| Q6 | What exact HTTP status/copy should a pending self-serve public site return? | 404 or a dedicated setup response; must not render a language. Decide in M0. |
| Q7 | Should a tenant admin also be able to add additional languages inside onboarding, or only through Languages? | Only a link to Languages in v1; keep onboarding focused. |
| Q8 | Do we accept base-source fallback for missing translation keys, or make missing keys a seed failure? | Runtime base-source fallback plus seed validation; not a tenant default. |
| Q9 | Should the platform operator onboarding collect the first admin invite in the same flow? | Yes, optional email in the onboarding flow; it improves first-login handoff. |
| Q10 | Should platform operators retain the existing L85 per-tenant Languages edit (add/remove site languages, policy, default), or should only tenant admins edit tenant site languages? | Retain it: L85 grants a privileged, tenant-scoped Languages form; it is not the console language preference. If the intent is that platform operators must not edit tenant languages at all, remove that access as a separate permission change. The console language selector never enables/disables a tenant language either way. |
| Q11 | **Resolved by owner (2026-12-23):** should the demo tenant keep `init:zitadel` plus a `seed:demo`-owned directory row, or be created through the platform tenant-creation/provisioning path? | **`seed:demo` owns the row.** Implemented as a `demo-directory` step in the seeding CLI after the platform profile; it upserts the active/ready non-platform row from `ZITADEL_DEMO_ORG_ID` and the demo slug in one `pnpm seed:demo` run. The slug write's site-domain projection intentionally skips a missing row, so the seed needs this explicit upsert. Platform provisioning remains an alternative but is not used. Do not put the demo row in platform-accounts; that mixes platform identity bootstrap with the demo fixture. |

## 13. Risks and mitigations

- **Onboarding abandonment leaves a self-serve tenant unserved.** This is intentional under no-fallback;
  the platform console should expose pending setup and support can resolve it. The tenant admin can
  complete from the link. The platform operator can set the default on the tenant's behalf.
- **A default language without an admin pack** would make the admin UI display a different language
  than the site default. D7 prevents that; the cost is a smaller initial default set. Q3 asks the
  owner to confirm.
- **Admin label packs drift from seeded panel structure.** Seed validation rejects unknown keys; the
  existing seed's missing-label merge and operator-edit preservation remain. The packs are platform
  data, not tenant data.
- **Admin manifest caching per user.** The label resolution varies by preference; the cache key must
  include the effective admin locale. The client must refresh after a preference change.
- **Two sources of "language" confusion.** The UI copy and distribution (admin-only preference vs
  site default) must be explicit; the language panel shows the site default read-only and says the
  admin UI choice does not change the public site.
- **Seed completeness drift.** The demo directory row and explicit defaults must be part of the
  seed; a fresh reset + seed must reproduce them. Backfill cannot repair missing rows (it only
  provisions existing directory rows). Add the seed regression test in M0.
- **Scope.** This spans auth, tenant registry, documents locale, admin registry, layout labels, client
  catalog and seeding. Keep M0–M4 sequential and gate each; do not merge a half-onboarded state.

## 14. Approval

**No implementation starts until the owner approves this RFC and answers Q1–Q3 and Q5–Q10 (Q4 and
Q11 are resolved).** On approval, the work proceeds in phases M0–M4, each with its focused tests and
live gate.
