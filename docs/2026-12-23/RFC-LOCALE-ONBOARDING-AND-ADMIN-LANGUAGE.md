# RFC — explicit site defaults, locale onboarding, and admin-UI language

**Status:** Approved by owner (2026-12-23). The separate `seed:demo` demo-directory step (Q11) is
implemented; no other feature code, contract, seed/layout data, migration or translation JSON is
implemented. Another process picks up M0–M4; this session does not start implementation.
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

- a tenant has **one default locale**; it is the public site's default and unprefixed URL language.
  The admin UI has no tenant default;
- a new tenant's default is explicit at creation: the self-serve public signup captures it, and the
  platform operator chooses it when creating a tenant. There is no tenant-admin onboarding UI in v1;
- the tenant's site locales and default are tenant-owned; the default may be any supported site
  locale, whether or not an admin label pack exists;
- admin-UI languages are platform-owned seeded packs. Platform admin sets a platform fallback admin
  language; each admin user may choose a seeded pack. Resolution is preference → platform fallback →
  base source. The tenant default never controls the admin UI;
- site content missing a locale uses the tenant's missing-locale policy (404 or redirect), never the
  admin-UI fallback;
- admin labels are localized from seeded label packs.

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

1. **One tenant default for the public site.** Remove the implicit new-tenant assumption. The tenant
   `defaultLocale` is the single authority for the public site and unprefixed URLs; the admin UI has
   no tenant default.
2. **Explicit capture at creation.** Self-serve public signup captures the default (with email/slug);
   platform-operator tenant creation requires it. There is no tenant-admin onboarding UI in v1.
3. **Independent admin language.** A per-user profile preference exists; platform admin sets a
   platform-level admin fallback language. Neither changes the public site's default or content
   routing. Site locale availability never limits the admin selector, and admin pack availability
   never limits the site default.
4. **Admin label packs.** Admin copy can be seeded per locale as platform-owned data. The UI keeps
   flat props; a label pack is resolved into the admin manifest/shell, not looked up in TSX.
5. **No silent fallback for public content.** A tenant without a configured site default does not
   serve its public site in any language. No tenant is intentionally created without a default;
   provisioning failure leaves the site unserved. This repository is pre-production: no backfill is
   added; a fresh reset + seed writes explicit site defaults, and the `en-US` tenant fallback is
   removed from live reads.
6. **Add languages later.** After creation, tenants use Settings → Languages to add/remove site
   languages and the existing migration to change the default. A first-login onboarding add-languages
   step can be added later without replacing Languages.

## 4. Non-goals

- Localizing public signup, the public site, transactional email or notification templates.
- RTL, localized currency/number formats, or content authoring translations.
- Per-user public-site language preferences. A visitor's language remains URL/content based.
- A second tenant-level setting for the admin UI.
- A platform-wide/official **tenant/site** default language for all tenants. The operator chooses
  each tenant's default; a platform-level admin-UI fallback language is a different, admin-only
  setting.
- Replacing the L85 default-change migration. The initial default is written by signup/platform
  creation; later changes use the migration and never silently rewrite a configured default.
- Migrating public signup to the tenant Forms product or making signup fields tenant-configurable
  JSON. Signup is a platform-owned auth/provisioning state machine; a custom catalog component is
  the right shape. The chosen signup capture is a contract/table/provisioning/component change (and
  includes moving its direct signup API calls to catalog actions), not a Forms migration.
- An "add more languages" step in first-login onboarding in v1; it can be added later without
  replacing Settings → Languages.
- A separate site-content fallback language in v1. Site content uses the L85 missing-locale policy
  (404 or redirect); an admin-UI fallback never applies to site content.
- Seeding actual non-English admin translations in this RFC. This RFC defines the label-pack
  mechanism and the base/pilot packs; the translation JSON is the owner's follow-up data deliverable.

## 5. Decisions

| # | Decision | Rationale |
|---|---|---|
| D1 | **One tenant `defaultLocale`, for the public site only.** No `adminDefaultLocale` or other tenant-level admin default. | The tenant default is the public site's authority; admin UI language is platform-owned and per-user, not a tenant default. |
| D2 | **Self-serve signup collects email, slug and the site default.** Platform tenant creation requires a default. | Both creation paths capture an explicit default; there is no tenant onboarding capture point. Moving signup's direct API calls into actions is part of this change. |
| D3 | **Every new tenant has an explicit site default; there is no site-default-pending state.** Provisioning readiness gates public serving; a not-ready site returns 404/no language. | No implicit `en-US` is ever served. A default-pending onboarding state is unnecessary once signup/platform creation capture it. |
| D4 | **Platform onboarding requires the default at tenant creation.** The platform-operator onboarding path is the canonical create path; the platform create contract accepts/requires `defaultLocale`. The inline create path cannot bypass this. | A platform-created tenant must not begin with an unconfigured default. |
| D5 | **No tenant-admin onboarding UI in v1.** The first tenant admin lands on the dashboard; platform onboarding is the only new onboarding panel/route. Settings → Languages remains the later control; an optional first-login add-languages step can be added later. | Q1 moved the default capture to signup/platform creation; Q7 keeps Languages as the single language editor. No hand-written route is added. |
| D6 | **Admin-UI language is a per-user profile preference with a platform fallback.** Resolution: user preference (seeded pack) → platform admin fallback language (seeded pack) → base source. The tenant default is never used. | Admin UI is platform-owned; site default is tenant content. The fallback never creates a site default or a tenant admin default. |
| D7 | **The tenant default does not require an admin label pack.** Any supported site locale may be the default; site locale choices and admin-UI packs are independent. | Platform admin labels are a separate translation concern; a site-only locale must still be usable and defaultable. |
| D8 | **Admin labels are localized by platform-owned, seeded label packs** keyed by panel/route/shell location + flat prop name. The pack is applied when the admin manifest/shell is resolved; components still receive flat strings. | Translation data is not TSX. It does not overwrite operator-edited base panel specs, and it keeps components catalogue-driven. |
| D9 | **Both admin surfaces offer all seeded admin packs.** A tenant admin's admin-UI options are not gated by that tenant's site languages; a platform operator's are not gated by any tenant or the platform org's public-site locales. The selector is shown when more than one eligible pack exists. | Admin UI language is platform-owned; site language enablement is tenant content. The two sets are independent. |
| D10 | **Default changes after creation go through the existing preview/confirm migration.** The initial default is written by signup/platform creation; a later change uses Languages/preview/confirm. | One authority for changes; no bypass through onboarding. |
| D11 | **Pre-production reset/seed policy: no backfill.** The developer database is disposable; the fixture bootstrap writes explicit site defaults and ensures the demo tenant's directory row. The `seed:demo` `demo-directory` step now owns that row. No legacy-tenant backfill script is added. | The owner rejected backfill at this stage; a complete seed is the source of truth. A production data migration would be a separate future decision. |
| D12 | **No global platform-wide tenant/site default language is added.** A platform-level admin-UI fallback language (D16) is admin-only and not a tenant default. | A global tenant default would be a second site default and would pull the feature back toward the implicit assumption. |
| D13 | **The admin label packs are platform data, seeded from JSON.** The owner can seed additional translation JSON after the mechanism lands. Unknown pack keys are rejected at seed time; missing translations follow D6 and fall back to the base source text at render time. | Enables the owner's planned language JSON while catching drift and preserving a usable UI. Base-text fallback is a message-level safety net, not a tenant default. |
| D14 | **No public site is served without a chosen default.** A not-ready site returns a setup/unavailable response (404) rather than an English fallback. | Enforces the owner's no-fallback requirement. |
| D15 | **Platform console language preference is not a tenant-locale control.** It changes only that operator's admin labels. L85's per-tenant Languages form remains a separate, tenant-scoped capability; platform operators retain its edit access (Q10). There is no platform-wide tenant-language enable/disable or default. | The console serves many tenants and has no single tenant context; its language preference must not be confused with the per-tenant Languages data it can manage. |
| D16 | **Platform admin sets one platform-level admin-UI fallback language**, chosen from seeded admin packs. It applies to both admin surfaces, never to site content. | Admin UI is platform-owned; the fallback needs one owner. Tenant default and site locale availability do not determine it. |
| D17 | **The admin-UI fallback never applies to site content.** Site missing-locale behavior remains the tenant `missingLocalePolicy`: `not_found` (default 404) or `redirect`. No separate site fallback language is added in v1. | Keeps site content under tenant control and avoids mixed-language pages; matches the existing L85 policy. |
| D18 | **Platform onboarding includes an optional first-admin invitee email.** It is not the operator's email. | Saves a handoff step without making the invite mandatory. |

## 6. Flows

The detailed UI composition and the `/spec-driven-ui` review are in the
[UI design](./UI-LOCALE-ONBOARDING-AND-ADMIN-LANGUAGE.md). The flows are:

### 6.1 Platform-operator onboarding

1. The platform operator opens the onboarding panel from the platform console.
2. They enter the tenant slug, required **default site language**, and optionally the first admin
   email. The default options are autonyms from all supported site locales.
3. Creating the tenant passes `defaultLocale` to provisioning. The site settings are written
   explicitly and the site is marked ready; the public site can serve the chosen default.
4. If an admin email was supplied, the operator invites the owner; the invite login link targets the
   admin dashboard.
5. The tenant list and Languages panel show the tenant and its explicit default. The operator can
   change it later only through Languages/preview/confirm.

The existing inline "New tenant slug" creation form must either become a link to this onboarding or
require the same language field; there must not be an alternate platform UI path that creates a
tenant without a default.

### 6.2 Self-serve signup

1. Public signup collects `{ email, slug, defaultLocale }`. The default options are all supported
   site locales; it is not filtered by admin-pack availability.
2. Verification starts provisioning with the explicit default. The tenant is created with its
   default/locales; the public site is not served until provisioning is ready.
3. The owner's first login lands on the dashboard; there is no tenant-admin onboarding. The admin
   can add site languages or change the default later through Settings → Languages.
4. The admin's own admin-UI language is a profile preference, set from the admin language panel and
   independent of the site default.

### 6.3 Admin-UI language

1. A staff member opens the new Account-section **Admin language** panel (tenant) or its platform
   console equivalent.
2. The panel shows the current user preference and all seeded admin packs. "Use platform default"
   clears the preference and returns to the platform admin fallback language (then base source).
   There is no site-default row; the tenant default never controls admin UI.
3. The action writes only the user's profile preference. Changing it refreshes that user's admin
   labels; it does not change the tenant default, public URLs, content, or another user's UI.
4. Platform admin sets the platform-level admin fallback language in platform settings. It is a
   separate control, not a tenant preference; it never changes site content.

### 6.4 Scope of language controls

| Control | Who can set it | What it affects | What it does not affect |
|---|---|---|---|
| Platform console admin language | each platform console user | that user's platform/admin labels; options are all seeded admin packs | no tenant's enabled site languages, default or public site |
| Tenant admin language | each staff member of that tenant | that user's tenant-admin labels; options are all seeded admin packs | the tenant default, public URLs/content or another user's UI |
| Platform admin fallback language | platform admin | platform-wide fallback for admin UI labels; options are seeded admin packs | any tenant's site languages, default or public content |
| Tenant Languages | tenant admin for their own tenant; platform operator through the per-tenant Languages form | that one tenant's enabled site languages, missing-locale policy and default (default through preview/confirm) | the admin-UI language or another tenant |
| Tenant site missing-locale policy | tenant admin for their own tenant; platform operator per-tenant override | 404 (`not_found`) or redirect; site content only | admin-UI language/fallback |
| Platform-wide tenant/site default | nobody; not in scope | — | — |

The platform operator has two independent language controls: their own console preference (all
seeded packs) and the per-tenant Languages form (that tenant's data). The platform admin's fallback
language affects only admin labels. Tenant admins manage only their own tenant's site languages and
policy.

## 7. Architecture and data

### 7.1 Site-default readiness

The settings read no longer synthesizes `en-US`. Every creation path receives and writes an explicit
default:

- self-serve: signup carries the chosen default through verification/provisioning; there is no
  site-default-pending onboarding state;
- platform-created: the default is written at creation;
- seeded/demo: a fresh reset + seed writes an explicit default and ready state.

A not-ready site (provisioning incomplete/failed) must not resolve/serve publicly and returns
404/no language. Readiness is not inferred from an `en-US` value or an absent settings row; use the
provisioning/readiness state. The admin UI and login continue to work.

The L85 `SiteLocaleSettingsService` remains the owner of the locale update rules. Provide an
initialization operation for the two creation paths; later default changes still use preview/digest
migration. Provisioning carries the default through a port without coupling its domain to documents
adapters.

### 7.2 New tenant creation

- Extend the platform create input/contract with `defaultLocale`; require it on new tenant creation
  through the onboarding path.
- Extend provisioning's inputs (or use a composition callback) to carry the site default for
  platform-created tenants; write the explicit settings and ready state before/at the point the
  tenant can be served.
- Extend the self-serve signup input/contract with `defaultLocale`; the custom signup component
  captures it and provisioning writes it with the tenant. There is no tenant-admin onboarding.
- The platform invite email is optional (D18). A supplied invitee receives the first-admin invite;
  the login destination is the admin dashboard, not an onboarding page.

### 7.3 Admin language preference

- Add a per-user `preferredAdminLocale` (working name) to the user's profile/preferences. It is
  self-service and does not require changing another user's profile.
- Add a platform-level `adminFallbackLocale` (working name), set by platform admin from seeded admin
  packs. It applies to both admin surfaces and never to site content.
- Extend the profile/preferences API or add a dedicated self endpoint to read the effective admin
  language/options and save a preference. Validate the locale against the admin label packs and the
  surface's eligibility.
- Effective admin locale resolution is the same on both admin surfaces:
  1. the user's preference, if it has a seeded pack;
  2. the platform admin fallback language, if it has a seeded pack;
  3. the base/source admin pack.
  No tenant's default or site locale list is consulted.
- The preference is on the user account in v1. There is no per-membership preference and no
  cross-tenant admin login/switcher; the tenant default remains the only tenant default.
- Site missing-locale behavior stays the tenant `missingLocalePolicy` (`not_found` or `redirect`);
  the admin fallback is never applied to site content.
- The admin manifest's labels depend on the user's preference; the admin manifest cache and client
  refresh must key on the effective admin locale / authority. The admin host can reload the manifest
  after saving the preference.

### 7.4 Admin label packs

- The platform admin label packs are platform-owned data, seeded from JSON. Proposed pack shape:
  `{ locale, shell: { shellLabel: "..." }, routes: { seedKey: { title, section } }, panels:
  { panelSeedKey: { elementId: { propName: "translated value" } } } }`.
- The base source labels remain the current platform labels; the pack provides per-locale overrides.
  The manifest/shell resolver merges the effective pack into flat props before rendering. A missing
  key falls back through the platform fallback pack (D6) and then the base source string; seed
  validation catches unknown panel/element/prop keys.
- The admin panels' operator-edited base labels are not overwritten by seeding a pack. Localized
  labels are separate data. The existing example: admin panels are platform-owned; a tenant admin
  cannot alter them.
- Admin shell labels, route/nav titles/sections, and panel props are all in the pack's scope. The
  base `AdminShell` labels are product-owned in the layout catalogue; the host resolves the shell
  labels through the same locale resolver.
- Label packs do not change page structure, action schemas or component props. Components still read
  flat strings.
- The UI adds new labels for platform onboarding, the admin language panels and the platform fallback
  language setting. They must be seeded, and the new panel/route records seeded. The existing
  admin-panel seed's missing-string-prop merge handles label additions to published panels; new
  panels/routes are new seed records.

### 7.5 Seed changes

- Add the new admin panels/routes and English base labels for platform onboarding, tenant admin
  language, platform admin language and the platform admin fallback language setting. Keep platform
  onboarding off the normal nav and link it from the platform console; the language panels belong in
  the Account/platform sections. There is no tenant onboarding panel.
- Add the label-pack seed command/schema: the base pack is the source and alternate packs come from
  the owner's JSON. Onboarding renders base copy without a pack.
- Remove or redirect the platform tenant panel's existing create form to onboarding; no create path
  may bypass the default.
- Seed the demo tenant with an explicit default/locales/site-ready state.
- Add a fresh reset + seed test covering the new panels/routes, labels, packs and explicit default.
  New panels/routes are new seed records; the existing label-prop merge only covers new string props
  on already-published panels.
- **Done:** the demo `tenant_directory` row is written by `seed:demo`'s `demo-directory` CLI step.
  No demo-directory seed work remains; no Backfill.

## 8. Pre-production seed policy (no backfill)

Pre-production uses **recreate + seed**, never backfill. Run `init:zitadel`, then `seed:demo`
(documents/settings plus the `demo-directory` step that writes the demo tenant row), then the
admin-registry seed. The platform console lists `yogastore`; no Backfill step. The remaining seed
work is in §7.5.

**No fallback boundary.** The tenant default has no implicit live fallback. Two safeguards remain
and are not site defaults: (a) the admin-UI fallback chain (D6) ends at the platform fallback pack
and then base source text; (b) an individual missing key in an otherwise valid pack falls back to
that source text. Neither applies to site content; tenant site missing-locale behavior remains
`not_found` or `redirect` (D17).

## 9. Permissions and security

- Platform onboarding requires the platform operator's write permission. There is no tenant
  onboarding permission. The admin-UI preference is self-only for staff; the platform fallback
  language setting requires platform-admin write.
- The public signup default is validated against the shared supported site locale registry; any
  supported site locale may be chosen, with no admin-pack requirement.
- Site missing-locale policy and site locales are tenant-manage; the platform operator can still
  edit the selected tenant's Languages/policy per L85 (Q10).
- The L85 per-tenant Languages permission remains separate: a platform operator with platform write
  can edit the selected tenant's Languages; a tenant admin can edit only their own tenant's
  Languages. The platform console's own language preference grants no tenant-locale control and no
  global enable/disable/default.
- Locale inputs are validated through the shared locale registry and canonicalized. Admin label-pack
  choices are validated against seeded packs; site locale/default choices are not.
- Label packs are platform-owned; no tenant-supplied label content is rendered as trusted admin copy.
  Label values are data, rendered as text; no HTML interpretation.
- The provisioning-readiness gate must be enforced by the public edge/server, not only by the UI.
- Adding the preference, platform fallback, signup default and platform onboarding must not expose
  another tenant's data or allow changing another user's preference. There is no per-membership
  preference and no cross-tenant admin login.

## 10. Implementation phases (approved)

| Phase | Scope | Acceptance / gate |
|---|---|---|
| M0 | Explicit default at both creation paths: signup contract + platform create `defaultLocale`; provisioning carry; no `en-US` synthesis; readiness gate; **seed completeness**: demo directory step already done, explicit demo default/ready, no backfill; contracts/tests. | Fresh reset + init/seed shows `yogastore` with an explicit default; no public serving with missing default; both creation inputs require a default; focused service/contract/seed tests. |
| M1 | Platform onboarding UI/panel/route, all supported site default options, optional invitee email, label seed, remove/bypass the unqualified inline create path. | Platform operator can create a tenant only with a default; optional invitee receives the invite; no tenant onboarding; label/seed tests; focused UI tests. |
| M2 | Self-serve signup default field + provisioning carry + public readiness gate; first admin lands on dashboard; no tenant onboarding route. | Signup with a non-English default serves that default unprefixed after provisioning; no served site while not ready; focused client/service/live tests. |
| M3 | Admin label-pack schema/seed + manifest/shell resolver + profile preference + platform fallback language setting + admin language panels (tenant/platform); all seeded packs eligible on both surfaces. | Alternating packs change admin labels only; preference → platform fallback → base source; manifest cache per effective locale; no TSX label lookups; no hand-written routes. |
| M4 | Seed translation JSON (owner data deliverable) and live walk of signup default, platform onboarding, tenant Languages and admin language. | Seed idempotent; existing panels preserved; label packs cover new surfaces; live walk passes with no site fallback for new tenants. |

Each phase should land with focused tests, typecheck, seed verification and a live browser walk of
the new surface; the full suite should be rerun at the final merged phase unless the owner directs
otherwise.

## 11. Acceptance checklist

- A new self-serve tenant gets its explicit default from public signup; it has no tenant-admin
  onboarding. A tenant is never served with an implicit `en-US`.
- A platform-created tenant cannot exist without an explicit default (UI and API).
- The tenant default is the single authority for the public site and unprefixed URLs; the admin UI
  uses no tenant default.
- A staff member's admin language is stored in their profile and does not change the public site.
  Both admin surfaces resolve preference → platform admin fallback → base source.
- Both admin language selectors contain all seeded admin packs; site locale enablement does not gate
  them. The tenant default may be any supported site locale, with no admin-pack requirement.
- The platform admin fallback language affects admin labels only and never site content; the site
  missing-locale policy remains `not_found` (404) or `redirect`.
- The platform console's own language preference never enables/disables a tenant's site languages.
  The L85 per-tenant Languages form remains separate (platform operator for a selected tenant;
  tenant admin for their own tenant); there is no global tenant default.
- The platform console's own language preference never enables/disables a tenant's site languages.
  The L85 per-tenant Languages form remains a separate permission (platform operator for a selected
  tenant; tenant admin for their own tenant); there is no global toggle/default.
- Admin labels remain flat props; translated labels come from seeded data; no `fetch` in new catalog
  components; no hand-written admin route pages; no `as never` at registry boundaries.
- Existing published panels are not structurally rewritten; the new panels/routes/labels are seeded
  and the label-prop merge handles label additions to published panels.
- A fresh reset + init/seed creates the demo tenant's directory row and explicit site default; no
  backfill is required. Missing admin translation keys have the documented base-source behavior.
- The default-change migration remains the only change path for a configured tenant.
- A live walk covers: platform onboarding with a non-English default; self-serve signup with a
  non-English default; public URL language; adding a later site language; admin language switch,
  platform fallback and their lack of public effect; site 404/redirect policy; legacy tenant
  behavior.

## 12. Owner resolutions (approved 2026-12-23)

| # | Resolution |
|---|---|
| Q1 | Self-serve default is captured in **public signup**; platform tenant creation requires a default. There is no tenant onboarding. |
| Q2 | Admin-UI preference is on the **user account**; no per-membership preference and no cross-tenant admin login. |
| Q3 | The tenant default does **not** require an admin pack. |
| Q4 | Both admin surfaces offer **all seeded admin packs**; no tenant or platform-site locale gate. |
| Q5 | Default options are **all supported site locales**, not a pack-filtered set. |
| Q6 | No pending-default state; a not-ready site returns **404/no language**, never an implicit `en-US`. |
| Q7 | No add-languages step in first-login onboarding in v1; **Settings → Languages** is the control. Optional later. |
| Q8 | Admin UI: platform-set fallback language + per-user preference + base-source key fallback. Site content: tenant missing-locale policy (`not_found`/`redirect`); no separate site fallback language. |
| Q9 | Platform onboarding includes an optional **first-admin invitee email** (not the operator's). |
| Q10 | Platform operators retain the L85 per-tenant Languages edit. |
| Q11 | `seed:demo` owns the demo directory row via its `demo-directory` step; implemented. |

## 13. Risks and mitigations

- **Signup/provisioning failure leaves a self-serve tenant unserved.** There is no onboarding flow to
  finish the default later; the site stays 404/no language and support must complete provisioning.
  The platform console should expose the failure/tenant state. The platform operator can repair the
  tenant's default per L85.
- **Admin fallback is mistaken for site fallback.** Platform admin fallback and per-user preference
  are admin-label behavior only. Site content missing a locale uses the tenant `not_found`/`redirect`
  policy; never reuse the admin fallback there.
- **Admin label packs drift from seeded panel structure.** Seed validation rejects unknown keys; the
  existing seed's missing-label merge and operator-edit preservation remain. The packs are platform
  data, not tenant data.
- **Admin manifest caching per user.** The label resolution varies by preference; the cache key must
  include the effective admin locale. The client must refresh after a preference change.
- **Two sources of "language" confusion.** The admin language panel has no site-default row and says
  the choice affects only the admin UI. Site languages/default live in Languages; the platform admin
  fallback is a separate platform setting. None changes the other.
- **Seed completeness drift.** The demo directory row and explicit defaults must be part of the
  seed; a fresh reset + seed must reproduce them. Backfill cannot repair missing rows (it only
  provisions existing directory rows). Add the seed regression test in M0.
- **Scope.** This spans auth, tenant registry, documents locale, admin registry, layout labels, client
  catalog and seeding. Keep M0–M4 sequential and gate each; do not merge a half-onboarded state.

## 14. Approval

**Approved by owner (2026-12-23); all owner questions Q1–Q11 are resolved.** Implementation proceeds
in phases M0–M4, each with its focused tests and live gate. Another process picks up implementation;
this session does not start it. The separate `seed:demo` demo-directory step is already implemented.
