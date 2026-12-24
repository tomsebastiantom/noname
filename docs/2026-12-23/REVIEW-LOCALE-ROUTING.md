# Review — locale routing, Languages admin and default-locale migration

**Reviewed commit:** `9396978f` on `lane/L85` against `origin/main @ cc0dec88`.
**Reviews run:** `/code-review` (Standards and Spec axes in parallel) and `/ddd-code-reviewer`.
**Follow-up:** fixes are the commit on top of `9396978f`; live walk runs after merge.

## Standards

### Hard findings

- `SiteLocalesForm` was a catalog component that loaded and saved with `fetch` inside `useEffect`.
  **Fixed:** loads use `useMountAction`, loaded settings/preview live in `$state`, saves use
  `useCatalogSubmit`, and all API calls moved to registered action handlers and
  `packages/client/src/documents/site-locales.ts`.
- New code used `tenant` vocabulary (`TenantLocaleSettingsPort`, `platformTenantLocaleRouteTable`,
  comments). **Fixed:** `OrgLocaleSettingsPort`, `platformOrgLocaleRouteTable`,
  `registerOrgLocaleRoutes`, and org wording in the new comments.
- The progress file named gates but not the regression cases. **Fixed:** `docs/progress/L85.md`
  now names the cases that would fail on the parent.

### Smells / judgement calls

- Two policy vocabularies. **Fixed:** `MISSING_LOCALE_POLICIES` and `MissingLocalePolicy` have one
  home in `@noname/contracts`; `@noname/documents` re-exports them and the service validates the
  value.
- Duplicated platform locale handlers and a mirror port. **Fixed:** one `localeTarget` guard and
  `OrgLocaleSettingsPort = SiteLocaleSettingsService`.
- Inline preview-prefix parsing and duplicated `normalizeLocalizedPath` calls in the route service.
  **Fixed:** `stripLocalePrefix` in `@noname/documents`.
- Feature Envy on route-row accessors / the migration planner. **Open (P2):** the planner remains
  in the application service.
- Primitive locale tags and some local draft-state data clumps remain. **Accepted:** locale values
  are canonical strings and the loaded/preview state is now centralized.
- The `readCurrent(..., fresh)` parameter was unused. **Fixed:** removed.
- The `test-imports-resolve` timeout repair is a repository-wide Windows gate repair, not locale
  product scope. **Accepted:** retained because it is required for the full suite to run on this
  host.

## Spec

- Unified content fallback was missing. **Fixed:** exact locale → same-language parent → tenant
  default → no value, shared by `pickLocalizedValue`, published content composition and the
  public content filter.
- Translation identity and SEO were deferred. **Partly fixed:** routes allocate and preserve a
  stable `translationKey`, and creation accepts an existing key. "Add translation" copy,
  language switcher, `hreflang` and sitemap remain future work.
- The bot cache normalized path case. **Fixed:** only query/fragment/duplicate-slash/trailing-slash
  normalization remains.
- The content picker was not locale-scoped. **Fixed:** admin content list accepts a `locale` filter
  (published locale slice) and the route editor passes the route locale.
- Disabling a locale had no impact summary. **Fixed:** locale settings return per-locale route and
  content counts; the panel shows usage and includes it in the removal confirmation.
- A disabled locale was mixed into new route choices. **Fixed:** the route editor shows the stored
  locale separately with a warning and offers only enabled languages.
- There was no shared locale picker. **Partly fixed:** canonical locale helpers and the
  enabled-locale data source are shared; the route/tab/preview controls still have distinct UI
  shapes.
- Invalid stored locale configuration was silently repaired. **Fixed:** the read reports
  `repairNotes`, and the Languages panel displays them.
- `GET /routes/resolve` still accepted `?locale=` as a second authority. **Fixed:** it resolves
  from the URL path only; signed preview sessions remain the only override.
- The prefix-write rule only applied to default-locale routes. **Fixed:** every route write rejects
  an enabled locale's reserved prefix.
- The test guard change was scope creep. **Accepted:** retained as the Windows verification repair.
- Admin seed and browser verification were incomplete. **Pending:** the seed and authenticated
  walk run on the merged stack.

## DDD review

**Initial score: 82/100 (B).** No P0 anti-patterns. The pure locale rules in
`@noname/documents/src/locale-routing.ts`, the shared `SiteLocaleSettingsService`, and the
contract/port boundary were the strongest parts.

### P1 findings

1. **Locale-write invariant owned by the HTTP adapter as well as the service.** **Fixed:** the
   general-settings check is the shared pure `checkGeneralLocaleSettingsWrite`.
2. **Whole-aggregate settings writes could revert concurrent edits.** **Fixed:** locale-owned and
   unrelated fields are preserve-on-omit in the store; the locale service writes only locale
   fields; general settings omit locale fields. Merge and service regression tests cover the
   interleavings.

### P2 findings

- Planner extraction from `locale-settings.service.ts` into pure domain functions: **open**.
- Inline route-prefix parsing: **fixed** (`stripLocalePrefix`).
- Empty-string locale sentinel for dot-segment misses: **fixed** (uses the resolved default).
- Policy union not enforced at the service boundary: **fixed**.
- Read-side policy type weakened to `string`: **fixed** (`MissingLocalePolicy`).
- Port mirror of `SiteLocaleSettingsService`: **fixed** (type alias).
- Tests for invalid policy and concurrent settings writes: **fixed**. Pure migration-planner unit
  tests remain tied to the extraction above.

## Verification after fixes

- `pnpm -r typecheck`: 20 projects passed after the review fixes.
- Owner follow-up: the platform default for a missing localized route is now **404**
  (`DEFAULT_MISSING_LOCALE_POLICY`), while a tenant's stored redirect choice still wins. After this
  change, the affected packages (`contracts`, `documents`, `server`, `client`, `layout-defaults`,
  `catalog`) typechecked and the focused suite passed.
- `pnpm check`: 2794 files clean after formatting.
- `pnpm check:contracts`: 388 routes, 364 responders, 287 validated, 0 outside `@noname/contracts`.
- Focused suite: 26 files / 221 tests passed after the review fixes; after the 404-default and
  default-selection UI changes, 14 files / 149 tests passed. After the `/spec-driven-ui` follow-up,
  a 16-file / 160-test focused suite passed; see `docs/2026-12-23/SPEC-DRIVEN-UI-REVIEW.md`.
- The merged live walk on 2026-12-23 covered the tenant, platform and storefront scenarios and
  cleaned the demo tenant back to `en-US`/404 with its five routes. It exposed existing-published-
  panel label drift (the route editor crashed); the registry seed now merges missing string props
  without overwriting operator values (`030effe0`). The evidence is in
  `docs/2026-12-23/LIVE-WALK-LOCALE-ROUTING.md`.
- The full Vitest suite was not rerun after the review fixes, per the owner's instruction to focus on
  the changed paths. The pre-review run at `9396978f` had no assertion failures (see
  `docs/progress/L85.md`).
