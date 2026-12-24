# Implementation — locale-aware routing, locale admin and default-locale migration

**Status:** Implemented on `lane/L85` (not merged).
**Date:** 2026-12-23 (America/New_York).
**Baseline:** started at `origin/main @ 0974e10f`; final branch base is `origin/main @ 421e2694`
(includes the committed locale evaluation, route draft preview, layout-spec validation and L87 page
publish/preview).
**Evaluation:** recorded in the owner checkout's `docs/2026-12-23/EVALUATION-LOCALE-ROUTING.md`
after the evaluation turn; that file was not part of `origin/main` when this lane started.

## What shipped

### Canonical URLs and locale-relative routes

- A route stores its path **within one locale**; public URLs are derived:
  - tenant default locale: `/about`, `/test`;
  - non-default locale: `/fr-ca/about`, `/fr-ca/test`.
- The locale URL prefix is lowercased from the canonical BCP 47 tag; canonicalization redirects
  (301) the wrong casing, a duplicated/trailing slash, and the default locale's prefixed spelling.
- The public URL is the locale authority. An anonymous `?locale=` no longer overrides it; a signed
  preview session may still use the preview axis.
- Route writes reject an unenabled locale and default-locale paths that start with a reserved
  locale prefix. Enabling a locale checks existing default-locale prefixes and refuses a conflict.
- The route list supports an exact locale filter.

### Missing localized page policy

- `missingLocalePolicy` is stored on tenant settings:
  - `not_found` (platform default): a missing non-default route answers 404;
  - `redirect`: the same request answers 302 to the matching default-language canonical URL when
    one exists.
- The tenant's stored choice wins over the platform default. Both admin surfaces can change it for
  that tenant, so a tenant that explicitly selects redirect gets fallback; a tenant with no stored
  choice (or one that selects 404) does not.
- A missing default-language route is always 404. The resolver never renders the default layout
  under a localized URL and then reports the wrong language.
- The SPA receives a `redirect` instruction for 301/302 and navigates; crawler/bot SSR turns the
  same instruction into a real HTTP redirect. A 404 now becomes a real not-found state instead of a
  generic load error.

### Locale registry and admin

- Tenant settings now expose the locale registry with server-side validation:
  canonical BCP 47, unique entries, default included, policy enum. General settings writes cannot
  silently change the locale list or the default.
- New Settings → Languages panel (`/admin/settings/languages`):
  - add/remove languages;
  - choose the missing-page policy;
  - see the current default;
  - review and confirm a default-locale migration.
- The same form is available per tenant in the platform admin console. Both surfaces call the same
  `SiteLocaleSettingsService`; the platform routes require platform read/write permissions.
- The tenant Settings → Languages panel is a seeded admin panel/route (`admin_site_locales` /
  `/admin/settings/languages`). A deployment must run the admin-registry seed (the same step that
  publishes every other admin panel/route) for the entry to appear; it is not created on API boot.
- The route editor shows the derived public URL, collapses a one-option locale into a fixed value,
  and uses the tenant default rather than a hard-coded `en-US`.
- The content editor hides its locale tab row when only one locale is enabled; the preview locale
  menu no longer duplicates the default; forms use the configured default, not `locales[0]`.

### Guided default-locale migration

- Changing the default is refused through ordinary settings. The dedicated flow:
  1. previews every canonical URL that moves (old default → prefixed, target default → unprefixed);
  2. reports URLs that would have no target route and would return 404;
  3. reports target routes whose paths collide with a reserved locale prefix and blocks them;
  4. pins the preview to a digest and applies only if the locale/route snapshot is unchanged.
- Applying changes only `defaultLocale`; route rows stay locale-relative and neither data nor route
  paths are rewritten. The old default's URLs become prefixed, the new default's become unprefixed.

### Review follow-up (same day)

- The Languages form uses registered catalog actions and `$state`; the wire client is
  `packages/client/src/documents/site-locales.ts`.
- Locale writes are partial: the store preserves omitted locale/seo/auth/integrations fields, and the
  locale service no longer echoes unrelated settings. The general-settings locale invariant is shared
  through `checkGeneralLocaleSettingsWrite`.
- Locale settings report per-locale route and content usage for the removal/disable impact, and report
  invalid stored configuration as `repairNotes` instead of silently repairing it.
- Content fallback is one chain: requested locale → same-language parent → tenant default → none.
  The public content read uses the same chain, including the Postgres list path.
- Routes allocate and preserve a stable `translationKey`; creation accepts an existing key. The
  language switcher, `hreflang`, sitemap and "Add translation" copy action remain future work.
- The route content picker filters to the route locale, the route editor shows a saved disabled locale
  separately, and non-default route writes reject reserved locale prefixes.
- Bot schema cache keys preserve path case. The route resolve API no longer accepts a locale override;
  the signed preview session remains the only override.
- The `test-imports-resolve` guard now uses `statSync(..., { throwIfNoEntry: false })` and a 60s test
  timeout; this is a Windows verification repair.
- L87 integration after rebasing: the signed page-draft preview keeps precedence at its path/locale;
  published routes use the locale-aware `resolveUrl`; page-address conflict checks resolve the
  localized address; the agent composer uses the tenant default locale instead of a removed
  hard-coded constant.
- Combined live walk on main (2026-12-23) exposed an existing-panel migration gap: published
  `admin_platform` and `admin_routes` panels predate the new labels. The platform disclosure now
  falls back to its heading and its label prop is optional; the registry seed now merges missing
  string props from the current seed into the same published element while preserving operator
  values. Rerunning the seed updated `admin_routes`, `admin_agents` and `admin_platform`, and the
  route editor recovered. The platform tenant directory also lacked `yogastore`; Backfill only
  provisions existing directory rows, so the demo row was upserted through the platform API and
  left in place. The walk and final clean state are recorded in
  `docs/2026-12-23/LIVE-WALK-LOCALE-ROUTING.md`.

## Data compatibility note

Route records before this change were stored as full paths by convention but the code did not parse
locale prefixes. The live development database was read before the change and contained five route
rows, all `en-US` and all unprefixed (`/`, `/test`, `/search`, `/collections/all`,
`/products/demo-sneakers`). No route data rewrite was required there. A production deployment should
run the same audit before enabling a locale or changing the default; an existing route whose
default-locale path starts with a locale prefix is reported as a conflict and is not silently
rewritten.

## Explicitly not in this slice

- The `translationKey` group identity exists on route data, but the "Add translation" copy action,
  language switcher, `hreflang` alternates and sitemap remain separate capabilities.
- The default-locale migration URL-preview planner still lives in the locale settings service rather
  than a pure `@noname/documents` function (P2 follow-up).
- The content picker now scopes to published locale slices; it does not yet label an existing entry
  that has no source value in the route locale.
- Admin-UI translation, RTL, localized currency and notification-template language.

## Verification

- `pnpm check` (Biome, 2794 files) and `pnpm check:contracts` (388 routes/364 responders/287 validated)
  passed after the review fixes and the 404-default change.
- `pnpm -r typecheck` (20 projects) passed after the review fixes; after the 404-default change the six
  affected packages passed.
- Focused verification after review: 26 files / 221 tests; after the 404 default and
  default-selection UI: 14 files / 149 tests; after the `/spec-driven-ui` follow-up: 16 files / 160
  tests. The full Vitest suite was not rerun after the review fixes, per owner instruction to focus
  on changed paths. The pre-review run at `9396978f` had no assertion failures (1041 files passed,
  7187 tests passed, 131 skipped; two unrelated Vitest worker-startup timeouts, both files passing
  directly).
- After the final rebase onto `421e2694`, the 20-file L87 + locale integration suite passed (250
  tests) with the 20-project typecheck.
- The merged-stack live walk completed scenarios A–F. Final tenant state: `locales: ["en-US"]`,
  default `en-US`, policy `not_found`, original five routes, no `/a-propos`. The live-walk
  follow-up focused suite (9 files) passed 107 tests; seeding and client typechecks and Biome on
  the changed files passed. A second `pnpm seed:admin-registry` was idempotent
  (0 updated / 27 unchanged panels; 0 updated / 34 unchanged routes).
- Live lane API check on an isolated temp tenant: `/test` and `/fr-ca/test` resolved to the correct
  locales; `/en-us/test` redirected 301 to `/test`; missing non-default `/fr-ca/only-en` redirected
  302 to `/only-en` under `redirect` and 404 under `not_found`; missing routes 404'd. After changing the
  temp default to fr-CA, `/test` resolved fr-CA and `/en-us/test` en-US. The temporary tenant and its
  rows were removed and the lane API/worker stopped.
- The combined tenant-admin, platform-admin and storefront walk is pending on the merged stack; the
  scenarios are in `docs/2026-12-23/LIVE-WALK-LOCALE-ROUTING.md`. The browser/admin surfaces are
  otherwise covered by rendered component tests and the admin-registry seed/manifest tests.
