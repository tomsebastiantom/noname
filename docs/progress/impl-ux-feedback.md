# impl-ux-feedback — owner live-feedback fixes

**State:** implemented, focused verification green; not committed (lead integrates)
**Branch / SHA:** main @ 93000333 (working tree)
**Wave:** live-feedback follow-up
**Owns:** Content/Routes/Layouts admin client UX, related labels/catalog schema, route tests
**Updated:** 2026-12-17T11:06:00-05:00

## Done

- **Content toolbar** (`ContentEntryToolbar`, `ScopeCollectionPicker`): replaced the loose flex row with a responsive
  labelled form (`<search>` → `<form>`, 1/2/4-column grid at base/sm/xl), visible labels above every filter, equal
  `h-9` controls, wrap-safe folder search + "Search folders" action, explicit "Search content" submit button, grouped
  bottom actions. Preserved 300 ms debounce, Enter/Escape, chips, clear-all, sort, rows-per-page and folder paging.
  Added `searchEntriesLabel` / `searchEntriesActionLabel` flat props and `folderSearchActionLabel = "Search folders"`.
- **Routes URL canonicalization**: `/admin/routes`, `/admin/routes/new`, `/admin/routes/:id`; nav href in
  `adminShellNavConfig`; all `PageEntryAdmin` links/redirects; `routing-entries` path parsing; `platform-routes`
  tests; `use-app-page-loader` test paths; seeding printed URL; edge filter-spec test fixtures. Removed the
  `admin_pages_tree` `/admin/pages/tree` alias/spec. Renamed layout key/spec `admin_pages` →
  `admin_routes` / `adminRoutesSpec`; nav id `pages` intentionally kept (permission key).
- **New layout creation** (`LayoutEntryAdmin`, `documents/layout-entries`): prominent New layout button in the
  Layouts list header (also visible when wrapped at narrow widths), inline creation panel with Template name,
  Segment (default `default`), normalization/validation, helper copy, typed `formatApiError` display, and blank
  catalogue-valid `StackBase` starter spec. POSTs `/api/documents/layout`, returns row, navigates to
  `/admin/layout/:template` (non-default segment uses `?segment=` and the editor now loads it). Creation sits inside
  `AdminWriteScope` so denied/unavailable sessions get the disabled fieldset. Added Template vs Segment help on list
  and detail.
- **Routes list toolbar**: New route is in a consistent top-right header row; filter fields are a responsive grid
  with visible labels, `h-9` controls and a stable action group. Layout picker now queries only published layouts,
  labels its search action "Find layouts", and shows empty/no-match guidance plus an `Open Layouts` link. Top
  actions say "Apply filters" / "Clear filters"; helper text explains the layout filter.
- **Route locale dropdown**: loads enabled tenant locales via `listEnabledContentLocales`, canonicalizes option
  values, labels each option with `Intl.DisplayNames` + `(code)`, defaults new routes from tenant default (if
  enabled), preserves an existing route's locale even when it is no longer enabled, and renders an explicit
  disabled "No enabled locales" state + validation copy when there are none. Adds the required helper
  "One route per path and locale; a duplicate combination is rejected." Locale is still canonicalized on submit.
- **Route layout picker**: helper says "The published layout that renders this route."; empty/no-result states
  point to Layouts; search/paging/value preservation retained. Content picker search button is now
  "Search content".
- **Copy pipeline**: all new copy is in `catalog` flat schemas and `layout-defaults` label defaults, consumed via
  flat props; no hardcoded-copy guard violation. No Page-vs-Route explanatory copy/banner was added per owner's
  correction.

## In flight

- None; handoff for lead integration and live walk.

## Next

1. Lead reviews working-tree diff (note concurrent seeding edits below), then commits and runs the live walk.
2. Focused commands: `pnpm vitest run packages/client/src/admin/components/layout/LayoutEntryAdmin.test.tsx`,
   `pnpm vitest run packages/client/src/documents/layout-entries.test.ts`,
   `pnpm vitest run packages/client/src/data/routing-entries.test.ts`,
   `pnpm vitest run packages/client/src/platform-routes.test.ts`,
   `pnpm vitest run packages/client/src/no-hardcoded-copy.test.ts`,
   `pnpm vitest run packages/server/src/domains/documents/services/routes.service.test.ts`.

## Decisions

| Date | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-17 | Routes layout key | Keep `admin_pages` key / rename to `admin_routes` | Rename key+spec; keep nav id `pages` | Only a handful of code references; URL and catalogue identity now match, avoids an obsolete alias; nav id stays to avoid permission-key churn | Revert four key/spec references |
| 2026-12-17 | Layout creation UX | Modal / new route / inline panel | Inline panel in list | No modal infra in spec-driven panel; reuses existing fieldset write gate; easily testable | Remove panel block |
| 2026-12-17 | Layout picker source | All statuses / published only | Published only, preserve current value via extras | Route API requires published live layouts for org-owned layouts; prevents saving a draft pick while never dropping an existing value | Remove `status: "published"` query arg |
| 2026-12-17 | Locale choices | Free text / enabled locales only + preserve current | Enabled tenant locales, union current route locale, explicit empty state | Matches tenant configuration and cannot erase a legacy locale on edit | Revert to Input |
| 2026-12-17 | Non-default segment editor URL | Drop segment / add `?segment=` | Add query parsing in editor | Keeps required `/admin/layout/:template` path for default while making created variants editable | Ignore query, default segment |

## Gates

| Gate | Command | Exit | Counts |
|---|---|---|---|
| Client typecheck (final) | `pnpm --filter @noname/client typecheck` | 0 | tsc no errors |
| Catalog typecheck | `pnpm --filter @noname/catalog typecheck` | 0 | tsc no errors |
| Layout-defaults typecheck | `pnpm --filter @noname/layout-defaults typecheck` | 0 | tsc no errors |
| Server typecheck | `pnpm --filter @noname/server typecheck` | 0 | tsc no errors |
| Layout create panel | `pnpm vitest run packages/client/src/admin/components/layout/LayoutEntryAdmin.test.tsx` | 0 | 3 passed |
| Layout client wire/create | `pnpm vitest run packages/client/src/documents/layout-entries.test.ts` | 0 | 6 passed |
| Route client wire | `pnpm vitest run packages/client/src/data/routing-entries.test.ts` | 0 | 6 passed |
| Platform routes | `pnpm vitest run packages/client/src/platform-routes.test.ts` | 0 | 35 passed |
| Page loader order | `pnpm vitest run packages/client/src/platform/use-app-page-loader.order.test.tsx` | 0 | 4 passed |
| Hardcoded copy guard | `pnpm vitest run packages/client/src/no-hardcoded-copy.test.ts` | 0 | 2 passed |
| Layout catalogue | `pnpm vitest run packages/client/src/layout-catalogue.test.ts` | 0 | 7 passed |
| Admin nav | `pnpm vitest run packages/layout-defaults/src/admin-nav.test.ts` | 0 | 5 passed |
| Server routes | `pnpm vitest run packages/server/src/domains/documents/services/routes.service.test.ts` | 0 | 17 passed |
| Edge filter spec | `pnpm vitest run packages/server/src/domains/edge/filter-spec.test.ts` | 0 | 14 passed |
| Biome changed files | `pnpm exec biome check <changed files>` | 0 after fixes | no errors; 2 pre-existing warnings in labels.ts (`noTemplateCurlyInString`) |

## Evidence

- Route tests already cover duplicate create (`routes.service.test.ts` "refuses a duplicate canonical path+locale across
  trailing-slash spellings") and duplicate update/move ("updates in place ... rejects a move onto another route");
  no new server test was needed.
- New tests: `LayoutEntryAdmin.test.tsx` (empty-name validation, normalized name/default segment + onCreated, typed
  API error/no navigation); `layout-entries.test.ts` (normalization, valid blank spec, POST body, error propagation,
  editor path/segment query); `routing-entries.test.ts` (canonical route path parsing + `Intl.DisplayNames` option
  label).
- No browser/restart/full suite/build/commit/push/seed/DB reset was run, per lead instruction.

## Blockers

- None for code handoff. Live walk is owned by lead.

## Notes / concurrent work

- Working tree also contains concurrent seeding changes by lead removing the `page` content type/demo page
  (`packages/seeding/src/profiles/platform/demo-content-types.ts`, `index.ts`, `content-type-drift.test.ts`). The
  Routes console URL line in `profiles/platform/index.ts` is mine; the other hunks there are not.
- Tenant locale settings currently have no dedicated admin UI link; copy refers to tenant settings without a link.
  Server routes service validates locale canonicalization but does not restrict to enabled locales; UI does the
  dropdown listing and preservation, backend behavior left unchanged.

## Resume here

> Start from `main @ 93000333` plus the uncommitted working tree. Lead: review `git diff`, commit, run focused gates
> above, then live-walk `/admin/routes`, `/admin/routes/new`, `/admin/layout` and the New layout flow. No remaining
> implementation item in this lane.
