# RFC — My account, display language, and account-level user preferences

**Status:** Accepted and implemented — code at `9c9bc09e` (plus docs `e4836ad3`); dual reviews
signed off with fixes applied; full gates green and live reset/seed/browser walk passed on the
final code (`WALK-MY-ACCOUNT-AND-USER-PREFERENCES.md`).
**Date:** 2026-12-24 (America/New_York)
**Area:** tenant and platform My account, personal display language, account-level preferences,
admin registry seeds, admin-UI label resolution
**Supersedes (for this scope only):**
[RFC-LOCALE-ONBOARDING-AND-ADMIN-LANGUAGE.md](../2026-12-23/RFC-LOCALE-ONBOARDING-AND-ADMIN-LANGUAGE.md) §6.3
(the separate Account-section Admin language panel and its data shape),
[UI-LOCALE-ONBOARDING-AND-ADMIN-LANGUAGE.md](../2026-12-23/UI-LOCALE-ONBOARDING-AND-ADMIN-LANGUAGE.md) §C,
and the Admin language placement in
[LOCALE-ONBOARDING-LANE-PLAN.md](./LOCALE-ONBOARDING-LANE-PLAN.md) P11.
**Related:**
[RFC-AVATAR-STORAGE-AND-DELIVERY.md](../2026-12-09/RFC-AVATAR-STORAGE-AND-DELIVERY.md) ·
[H1-AVATAR-POINTER-PROJECTION.md](../2026-12-10/H1-AVATAR-POINTER-PROJECTION.md) ·
[RFC-WORKFLOW-008-PUBLISH-COMPILE.md](../2026-12-11/RFC-WORKFLOW-008-PUBLISH-COMPILE.md)

## 1. Summary

The existing "Admin language" setting is a **personal display-language preference**. It is stored
per account, applies only to the admin-interface labels the signed-in user sees, and is unrelated
to the tenant's public-site languages. It was implemented as a separate Account-section panel only
to avoid changing the already-published `admin_account` panel, and its name makes it sound like an
administrator-only or tenant-wide setting. Both are wrong for the product.

This RFC settles three things together, before more personal preferences are added:

1. **Placement:** the display-language control becomes a card inside **My account** on both admin
   surfaces. The tenant console already has My account; the platform console gets a new **My
   account** page (the first of its personal account items, not a separate language page). The
   separate Account/Platform "Admin language" nav items, panels and routes are deleted.
2. **Account-level storage:** replace the feature-named, one-column `admin_user_preferences` table
   with a generic `user_preferences` table keyed by `user_id` only. Its first field is
   `display_locale`; future **account-level personal UI preferences** add columns to this same
   table. It does not absorb tenant/org-scoped notification preferences or ZITADEL identity.
3. **Naming:** the visible control is **Display language**. The person-facing API is the generic
   account resource `GET/PATCH /api/me/preferences`, shared by both admin surfaces; future account
   preferences extend the same resource instead of adding a new personal-preference endpoint per
   setting. The platform-wide operator fallback stays a separate policy resource, renamed to
   `/api/platform/admin/admin-language-fallback`.

This is a pre-production change. There is **no data migration and no compatibility layer**: the old
table, rows, API paths, seeded panels/routes and preference data are discarded, and the database is
reset and reseeded. The label-pack mechanism, fallback resolution, public-site languages and
permissions for operator settings do not change.

## 2. Current behavior (verified)

- **The preference is account-level.** `admin_user_preferences` has `user_id` primary key,
  `preferred_admin_locale` nullable text and `updated_at`; it has no org column
  (`packages/server/src/domains/platform-admin/schema.ts`). `NULL` means "use platform default".
- **The self API is already self-service.** `GET/PUT /api/admin/language` requires only an
  authenticated human; there is no admin permission and no target user id. Non-human identities
  get 403. The platform fallback is a different resource at `GET/PUT /api/platform/admin/language`
  and requires the platform-only `platform:admin_language_manage` permission
  (`packages/contracts/src/admin-language.ts`,
  `packages/server/src/domains/platform-admin/http/routes.ts`).
- **The separate panel is the UX problem.** `admin_account_language` is seeded as
  `/admin/settings/account/language`, with `nav: true`, under the Account section; the platform
  equivalent is `admin_platform_language` at `/admin/platform/language`. The tenant My account
  route is already `account` (`{}` permission — self-service), but the language control is a
  sibling panel gated by the staff-only `account_language` rule. The platform console has no
  My account page at all (seed rows in
  `packages/seeding/src/profiles/platform/admin-registry-seed-data.ts`).
- **The panel is a seeding compromise.** The seed's merge into an existing published spec adds
  missing **string props** only; it never adds elements. A new Account panel therefore avoided
  structurally changing the published `admin_account` panel
  (`packages/seeding/src/profiles/platform/admin-registry-seed.ts`,
  `packages/layout-defaults/src/specs.ts`). The panel's own comment says it is "not a structural
  edit to the published account panel".
- **Resolution already belongs to the admin-label mechanism.** Per request, admin labels resolve
  as personal preference → platform fallback → base labels. Packs live in
  `admin_language_packs`; the platform fallback lives in `platform_admin_settings`; the manifest
  carries `adminLanguage` / `effectiveAdminLocale` and translated shell labels. The tenant's site
  default never drives admin labels.
- **Notification preferences are not a generic profile store.** `notification_preferences` is
  keyed `(org_id, user_id)` and belongs to the notifications domain. Identity (name, email,
  password/MFA) is ZITADEL-owned. The avatar pointer is tenant-scoped and belongs to auth. None is
  a suitable home for a personal account-level display language.

## 3. Terminology and scope

| Term | Meaning |
|---|---|
| **Display language** | The personal account preference that selects the admin-interface label language the signed-in user sees. |
| **Account-level UI preference** | A personal setting that belongs to the account (`user_id` only) and is shown in My account. Display language is the first one. |
| **Admin label pack** | A platform-owned translation pack for admin-interface labels (`admin_language_packs`). Still correctly named "admin": it describes the translated surface. |
| **Platform admin fallback** | The platform-wide fallback label pack set by a platform operator. Not a personal preference. |
| **Site languages** | The tenant's public-site enabled locales, default locale and missing-locale policy (`Settings → Languages`). Not a personal preference and not admin labels. |

In scope:

- Tenant My account card for display language; remove the separate tenant Admin language
  nav/route/panel.
- A platform My account page, with the display-language card first; remove the separate platform
  Admin language nav/route/panel. The page is where future platform personal-account items go.
- A generic account-level `user_preferences` table and one generic self endpoint
  `GET/PATCH /api/me/preferences`.
- Renaming the platform fallback endpoint to
  `GET/PUT /api/platform/admin/admin-language-fallback`.
- Retiring the old table, routes, panels, permissions and label-pack keys without compatibility.

Out of scope:

- Notification preferences, avatars, and identity/profile fields (they stay in their current
  owners and scopes).
- Making the public storefront consume a per-user language preference. The display-language card
  only localizes admin-interface labels; site languages remain tenant settings and URL routing.
- Changes to seed label-pack resolution order, admin pack selection, or the platform fallback
  semantics.
- Moving the platform fallback into My account (it stays a platform operator setting) or moving
  Settings → Languages.
- Adding further My account items in this change.

## 4. Decisions

### D1 — Tenant: display language is a card inside My account

The tenant `admin_account` panel gains two elements:

- a `MountAction` loading the caller's account preferences;
- a `DisplayLanguageForm` element using the shared display-language labels.

The new card appears inside the existing "My account" page. The separate
`admin_account_language` panel, the `account.language` route/nav item, its path
`/admin/settings/account/language`, and the language-specific staff gate are removed. The My account
route's existing self-service permission applies. The tenant `account` page remains the only
Account item.

The card is an account-level setting for anyone who can open My account, not an admin-only
permission. A storefront-only customer who can open the page may set it; it has no effect on the
public storefront. The API is self-only, so it never changes another user's labels.

### D2 — Platform: create My account, with display language first

The platform console gets a new seeded panel and route:

- panel: `admin_platform_account`, titled **My account**;
- route: `/admin/platform/account`, section **Account**, nav item **My account**;
- visible to platform-console users by the same platform-read capability the console already
  uses (`READ_PLATFORM`); the old language-only route permission is removed.

The panel contains the same preference load and `DisplayLanguageForm` card. It is the home for
future personal account items on the platform surface. The separate `admin_platform_language`
panel and route `/admin/platform/language` are removed. The platform operator fallback setting
stays exactly where it is (`Platform → Admin fallback language`).

### D3 — One generic account preferences resource

**Storage:** new `user_preferences` table, keyed by `user_id` only:

```sql
user_preferences(
  user_id        text primary key,
  display_locale text null,          -- null = use platform fallback -> base
  updated_at     timestamptz not null default now()
)
```

- Account-level, not per tenant. Do not add `org_id`.
- One table for account-level UI preferences. The next personal preference adds a typed column
  to this table; it does not create a table per preference.
- Keep it typed (columns, constraints) rather than a single JSONB preferences blob. A
  read-modify-write JSON blob would make independent preference writes conflict and hide the
  field contract; typed columns keep the self-patch contract and DB checks explicit.
- Ownership: the account-preferences store in `platform-admin` owns the table and raw read/write
  service for the first consumer; `platform-admin` also resolves the admin label packs. No other
  domain reads the table directly. A dedicated `user-preferences` domain can be extracted when a
  second domain contributes an account preference; until then a new module would add plumbing
  without a second owner (recorded as an implementation decision in `docs/progress/L92.md`).
  Future preference owners add a typed field/module, not a second account-preferences table.

**API:** one self-service resource shared by the tenant admin and platform console:

```http
GET /api/me/preferences
PATCH /api/me/preferences
```

It is self-only: the actor comes from the verified token; no `orgId`, `userId` or other target
appears in the path, query or body. Any authenticated human may read and patch their own row;
authentication is required (401), non-human actors are refused (403), and the body is strict
(unknown keys and target ids are rejected).

First response shape (extended, not replaced, by future preferences):

```json
{
  "preferences": {
    "displayLocale": "fr-CA"
  },
  "displayLanguage": {
    "effectiveLocale": "fr-CA",
    "fallbackLocale": "fr-CA",
    "baseLocale": "en-US",
    "options": [
      { "locale": "en-US", "label": "English (United States)", "isBase": true }
    ]
  }
}
```

- `preferences.displayLocale` is the stored personal value; `null` means "use platform default".
- `displayLanguage` is derived, read-only context for the form: the effective label locale
  (preference → platform fallback → base), the platform fallback and base locales, and every seeded
  admin pack as an option. Future preference fields appear in `preferences` and, if they have
  derived context, under their own read-only block.
- `PATCH` accepts a strict partial body, e.g. `{ "displayLocale": "fr-CA" }` or
  `{ "displayLocale": null }`; at least one known preference field is required. A non-null locale
  must name a seeded admin pack. Unknown packs are 400. `null` clears the preference and resolves
  back through the fallback chain.
- The endpoint is not org-scoped; both admin surfaces call the same path.

**Endpoint boundary:** future account-level personal preferences extend this endpoint. They do
not receive a new preferences endpoint of their own. The platform fallback is not a personal
preference and stays outside it.

### D4 — Platform fallback gets an explicit name; it does not move

Rename the platform-operator fallback resource to:

```http
GET /api/platform/admin/admin-language-fallback
PUT /api/platform/admin/admin-language-fallback
```

Body: `{ "fallbackLocale": string | null }`. Permission remains
`platform:admin_language_manage` (platform-only, never tenant-grantable). Its table
`platform_admin_settings` and its visible control (`Platform → Admin fallback language`) stay.
The generic personal-preferences endpoint never exposes a fallback write.

This naming cleanup is done now, with no compatibility aliases: the old
`/api/admin/language` and `/api/platform/admin/language` paths are deleted. Two paths called
"language" for two different scopes were the ambiguity this RFC removes.

### D5 — Keep the admin-label vocabulary where it describes the surface

The following remain named for the admin interface because that is what they are:

- `admin_language_packs` — platform-owned admin-interface label packs;
- the manifest's admin-label resolution metadata and `effectiveAdminLocale`;
- the platform fallback table and permission;
- the admin label resolver and label-pack seeds.

The personal preference and its storage/API are generic (`user_preferences`,
`display_locale`, `/api/me/preferences`); the label packs are not renamed to "user display" packs.
The visible card is **Display language**, not "Admin language".

Client naming follows the same split:

| Concern | Name |
|---|---|
| Visible card | **Display language** |
| Component | `DisplayLanguageForm` |
| Labels bundle | `displayLanguageLabels` |
| Catalog load/action names | `loadUserPreferences`, `saveDisplayLanguage` |
| Client state | `ADMIN_STATE.userPreferences` |
| Manifest-label refresh signal | `ADMIN_LABELS_CHANGED_EVENT` / `notifyAdminLabelsChanged` (shared by the personal display language and the platform fallback, since both re-resolve admin labels) |

No "Admin language" card title, nav item or panel label remains on either admin surface. The
platform fallback keeps its "Admin fallback language" label because it is an operator policy.

### D6 — Pre-production reset: replace, do not migrate

The repository is pre-production and the database is disposable. This change does **not** preserve
the existing preference data or keep the old names:

- Drop `admin_user_preferences` and create `user_preferences`. No rows are copied or backfilled;
  existing users fall back to the platform fallback/base until they choose again.
- Delete the old self/fallback API paths; no aliases, no dual-write, no compatibility view.
- Delete the old seeded panels/routes and their permissions; no redirects from
  `/admin/settings/account/language` or `/admin/platform/language`.
- Because the admin registry seed is additive and its published-panel merge does not add
  elements, the local/pre-prod database is **reset and reseeded** rather than expecting a normal
  re-seed to produce the new card. The acceptance procedure starts from a fresh database.
- The schema change is a destructive replacement (drop old + create new), not a data migration.
  Keep migration history truthful for the fresh-reset path; do not leave the old table or a
  compatibility shim in the final schema.

This is a deliberate pre-production product decision, not a deferred cleanup.

### D7 — unchanged behavior

- Site language controls remain **Settings → Languages** and remain tenant-owned.
- Platform fallback remains platform-only and only affects admin-interface labels.
- Resolution order remains preference → platform fallback → base labels, with per-key fallback
  inside the pack chain.
- The option list is every seeded admin pack on both surfaces, independent of the tenant's enabled
  site languages.
- The manifest still never applies the preference to public content or site locale routing.

## 5. UI and seed changes

### Tenant admin registry

- `adminAccountSpec` keeps its existing elements and adds `displayLanguage` (type
  `DisplayLanguageForm`) in the root children. The card loads through its own `useMountAction`
  (the spec does not also carry a `MountAction`, which would issue the load twice).
- Delete `adminAccountLanguageSpec`, the `admin_account_language` panel seed, the `account.language`
  route seed, and the constants `ACCOUNT_LANGUAGE_PANEL_KEY` / `ACCOUNT_LANGUAGE_PATH`.
- The former `admin_account_language` label keys are removed from the fr-CA pilot; the
  display-language copy moves under `admin_panel.admin_account.displayLanguage`.
- The Account nav contains only **My account**.

### Platform admin registry

- Add `adminPlatformAccountSpec`, the `admin_platform_account` panel seed, and the
  `platform.account` route seed (`/admin/platform/account`, title **My account**, section
  **Account**, nav on, platform-only, `READ_PLATFORM`). It renders the `AccountPage` container
  with `DisplayLanguageForm`; the card loads through its own `useMountAction`.
- Delete `adminPlatformLanguageSpec`, the `admin_platform_language` panel seed, the
  `platform.language` route seed, and their language-specific permission entries.
- Platform label changes: remove the old `admin_panel.admin_platform_language` pack block; add the
  platform-account card under `admin_panel.admin_platform_account.displayLanguage`; add the
  `admin_route.platform.account` route title/section translation.
- Keep `admin_platform_language_settings` and `/admin/platform/language-fallback` unchanged.
- The platform Account section appears after the Platform section in nav order and is the future
  home for platform My account items.

### Permissions

- Remove `ADMIN_ROUTE_PERMISSIONS.account_language` and
  `ADMIN_ROUTE_PERMISSIONS.platform_language` (the old language-only routes).
- Keep the tenant My account route self-service (`{}`).
- The new platform My account route is platform-console accessible with `READ_PLATFORM`.
- `COMPONENT_PERMISSIONS.DisplayLanguageForm = {}` (self-service, like `AccountAdminForm`).
- `saveDisplayLanguage` is self-service (`{}`); no org permission or admin permission is needed.
- `platform:admin_language_manage` and the platform fallback write stay platform-only.

## 6. Contracts and route changes

- Replace the self `adminLanguageRouteTable` / `adminLanguageStateSchema` with the generic
  `userPreferencesRouteTable` (`GET/PATCH /api/me/preferences`) and its response/patch schemas.
- Replace `PLATFORM_ADMIN_LANGUAGE_PATH` usage for the fallback with
  `PLATFORM_ADMIN_LANGUAGE_FALLBACK_PATH = "/api/platform/admin/admin-language-fallback"`.
- The self route is mounted once at `/api/me` and is reachable from both admin surfaces; it does
  not need an org id. Update the edge route policy and contracts snapshot for the new path/method.
- Keep the manifest's admin-label fields (`adminLanguage`, `effectiveAdminLocale`, `shell`) and
  admin pack schemas; they describe admin-label resolution.
- Update the client preference module (`documents/admin-language.ts` → a user-preferences module),
  catalog actions and routes to the new names; the old action names are deleted, not aliased.
- The self preference route requires only an authenticated human. `platformAdminLanguageRouteTable`
  remains for the fallback, with the new path and the existing platform permission.

## 7. Alternatives considered

| Question | Option | Result |
|---|---|---|
| Keep the old table name (`admin_user_preferences`) | Smallest diff; no migration; current UI. | **Rejected.** It is account-level, not admin-only; future personal preferences would have to join a feature-named table or create more tables. The owner wants the generic model now. |
| Keep the old API path (`/api/admin/language`) | Smallest API diff; existing clients/tests. | **Rejected.** It names a personal account preference as an admin resource, is not org-scoped, and would become the wrong name for every future personal preference. |
| One endpoint per personal preference | Display language at `/api/me/display-language`, theme later at `/api/me/theme`, etc. | **Rejected for account preferences.** My account is one account resource; one `/api/me/preferences` read/patch contract avoids endpoint sprawl and keeps future personal preference discovery in one place. Platform fallback stays separate because it is not personal. |
| Generic JSONB preferences blob | `user_preferences(user_id, preferences jsonb)` with code validation. | **Rejected.** Independent preference writes would read/modify/write the same blob; per-field constraints/indexes vanish; a future owner boundary is hidden. Typed columns are the default. |
| Combine notification preferences + display language | One `(user_id, ...)` table with notification data nested. | **Rejected.** Notification preferences are per-store membership `(org_id, user_id)` and owned by notifications; display language is account-level and owned by account preferences. Combining changes semantics and couples domains. |
| Put display language in ZITADEL profile | Use IdP user metadata/locale. | **Rejected.** The admin manifest is a hot read path; earlier work removed ZITADEL metadata from it (H1). Label packs are app-owned. |
| Keep the separate Account panel | Smaller seed/UI change. | **Rejected.** It is still a personal account setting; a sibling nav item for one field is the UX defect this RFC fixes. |
| Keep the platform language panel but put it under Settings | Move the page but not into My account. | **Rejected.** Platform personal preferences belong in platform My account; the fallback setting stays under Platform. |
| Keep a compatibility alias for old URLs/API | Avoid breakage in pre-production. | **Rejected.** Pre-production is disposable; no dual paths. The reset-and-reseed procedure is the migration. |

## 8. Implementation slices (not started)

1. **Storage and generic preferences API.** Add the `user-preferences` module/table and self
   `GET/PATCH /api/me/preferences`; drop `admin_user_preferences`; wire tests and schema/route
   contracts. No backfill.
2. **Admin-label resolution and fallback.** Adapt the admin language service to read the display
   locale through the user-preferences port; keep pack/fallback resolution unchanged; rename the
   platform fallback endpoint and update its contract, routes and tests.
3. **Admin registry, specs and client.** Add the tenant account card and platform My account panel;
   delete the two old language panels/routes and their permissions; rename labels/actions/state;
   update seed data, label packs and tests.
4. **Reset, reseed and verify.** Fresh database reset/migrate/seed, static gates, focused suites,
   and a live walk of tenant and platform My account on both surfaces.

Each slice is incomplete on its own until the migration/reset and seed cutover land; the final
state is one coherent fresh-reset build.

## 9. Acceptance criteria

- A fresh database has `user_preferences` (with `display_locale`) and no
  `admin_user_preferences`. No preference data is copied.
- Tenant `/admin/settings/account` shows a **Display language** card inside **My account**. The
  Account nav has no separate Admin language item, and `/admin/settings/account/language` is not
  a route.
- Platform console nav has **Account → My account** at `/admin/platform/account`, with the
  Display language card first. There is no separate Admin language item or
  `/admin/platform/language` route.
- `GET /api/me/preferences` returns the caller's preference plus resolved display-language
  context. `PATCH` sets/clears only the caller's preference; strict body; no target id; any
  authenticated human; no admin permission. Non-human actors are refused.
- Two users in the same tenant (including non-admin staff) can choose different display languages;
  one user's change does not alter another user's labels or any site setting.
- Clearing the preference resolves through the platform fallback to base labels. All seeded admin
  packs are options, independent of the tenant's site locales.
- Platform fallback remains visible only to platform operators and remains a separate resource at
  `/api/platform/admin/admin-language-fallback`.
- Site languages (`Settings → Languages`) and the platform fallback behavior are unchanged.
- No old panel/route/permission/action/endpoint or label-pack key remains; a fresh
  `seed:admin-registry` + `seed:admin-language` publishes the new panels/routes and valid packs.
- The rendered labels in the new cards are translated by the pilot pack where covered, with no
  mojibake or placeholder drift.

## 10. Open review points

- Confirm whether `README`/the older locale RFC should carry an explicit superseded-by link after
  this RFC is accepted. This document records the supersession; no older prose is edited here.
- The exact route-permission key for the new platform My account nav item must follow the
  existing admin route-id convention; it is not a new permission name, it maps to
  `READ_PLATFORM`.
- If the platform console has an account route in the future beyond My account, the new page is
  already its home; no new nav item is required for each card.

No code, seed, migration, test, or API change is included in this RFC document.
