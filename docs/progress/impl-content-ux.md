# impl-content-ux — L11 ENTRIES-UI

**State:** implemented, scoped tests green, uncommitted; ready for lead review/integration
**Branch / SHA:** main @ e4e0de00 (uncommitted; no commit/push allowed)
**Wave:** 2026-12-16
**Owns:** `packages/client/src/admin/components/content/**`, `packages/client/src/core/actions/content.ts`, content keys of `packages/client/src/core/admin-state.ts`, additions to `packages/client/src/documents/content-entries.ts`, `packages/catalog/src/admin-actions.ts` + ContentEntryAdmin flat props in `packages/catalog/src/shared.ts`, content-only keys in `packages/layout-defaults/src/{labels,specs}.ts`.
**Updated:** 2026-12-16

## Done

- Read `docs/AGENT-OPERATING-CONTRACT.md`, L11 in `MASTER-EXECUTION-PLAN.md`, `UX-REVIEW-CONTENT-ENTRIES.md`, localized-publishing evaluation/implementation, existing catalog/layout labels and current content admin/actions/API helpers.
- Replaced the type-picker + inline first-row editor with a full-width URL/state driven Content workspace:
  - `ContentEntryAdmin.tsx`: URL query state, list kept mounted (hidden) for pager/Back preservation, browser-history dirty guard, permission-aware create/editor surface, locale/created/deleted mutation wiring.
  - `content-entry-list.tsx`: shared `CursorPager` against `listContentEntriesPage` (limit 50), type/status/folder/sort toolbar, search debounce + Enter/Escape + `/`, removable chips + Clear all, skeleton/loading/dim/error-retry/empty states, folder column only when folders exist, accessible Name links + clickable keyboard rows, Previous/Next.
  - `content-entry-toolbar.tsx`: always-visible search, multi-select content type, status, optional folder, sort tokens (recent/old updates, new/old creates, type A–Z, relevance only with search), chips.
  - `content-admin-url.ts`: pure parse/build/round-trip helpers for `/admin/content` and legacy `/admin/content/<type>` type prefilter, editor targets (`entry=type:id`, `new=type`, `locale=`), pager query mapping, search-sort defaulting, filter clearing.
  - `content-admin-format.ts`: snake_case type labels, title-case statuses, locale display names, timestamp/preview helpers.
- Dedicated full-canvas editor (`content-entry-editor.tsx`):
  - Header entry name/type/status, Back to entries, Save draft (new: Create draft), Publish primary, destructive Delete secondary.
  - Enabled-locale tabs with server per-locale publication state; URL `locale` persisted/corrected; disabled locales listed but not editable; shared fields rendered once under "Shared for all locales"; only active-locale localizable fields rendered; fallback hints from the default locale never populate values/save payload.
  - Raw draft values loaded per locale (`content-entry-editor-state.ts`) so saving active locale never copies a fallback translation; dirty tracking baseline resets on save/create/publish; confirm before locale switch/Back/history leave; beforeunload guard; 409/server errors surface.
  - Save/Create returns the saved entry; revision/publication refreshed from the response; Publish auto-saves a dirty draft first (draft-only write), then opens the scoped dialog; result message reports exact `publishedLocales`, shared publish, and remaining draft locales; publish uses `locales` for current/selected and `all:true` for all-enabled with `expectedRevision`.
- Scoped publish dialog (`content-publish-dialog.tsx`, `content-modal.tsx`):
  - Current locale only / Selected locales / All enabled locales; default current locale when eligible; changed-valid locales selected by default; "Select changed locales" convenience.
  - Per-locale state, changed fields, missing required fields, errors; invalid/disabled/no-change rows disabled in the selected scope; all-enabled disabled if any enabled locale is invalid or nothing is publishable.
  - Shared-change notice + explanation naming changed fields; shared-missing blocks publish; confirm text names the real consequence (`Publish French`, `Publish 2 locales`, `… + shared changes`); pending/disabled state; dialog error retained.
  - Shared pending makes otherwise unchanged valid enabled rows selectable carriers (server has no shared-only publish); recorded as a decision.
- Labels: added all new flat props to `catalog/src/shared.ts` (`contentAdminExtraLabelsSchema`) and `layout-defaults/src/labels.ts` (`contentAdminExtraLabels`), spread through existing `contentAdminLabels`; content-only `publishLabel: "Publish"` override; no TSX hardcoded editor copy.
- Added `listEnabledContentLocales()` in `documents/content-entries.ts` (tenant settings wrapper for new entries; existing entries derive locales from `publication.locales`).
- Removed unreferenced old UI files: `use-content-entry-actions.ts`, `content-entry-list-panel.tsx`, `content-entry-type-list.tsx`, `content-folder-nav.tsx`. `content-entry-create-form.tsx` remains because the out-of-scope `components/rich-text/collab-scope-guard.test.ts` reads that path; nothing imports it.
- Tests added: `content-admin-url.test.ts` (8), `content-entry-editor-state.test.ts` (8), `content-entry-list-pager.test.ts` (2), `content-publish-dialog.test.tsx` (3), `content-entry-editor.test.tsx` (4).

## In flight

- None for this slice. Lead to review/merge and run live browser gate on the merged stack.

## Next

1. Lead review of the owned diff and merge with concurrent analytics/routes-layouts/sweep lanes.
2. After merge, run live Content walk (search/filter/Next/Previous → editor → locale tabs → publish current/selected/all → storefront published-locale read; drafts/unpublished locales absent).

## Decisions

| Date | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-16 | Editor view is URL state (`entry=type:id` / `new=type`, `locale=`) on the same `/admin/content` route; the list stays mounted hidden so pager history survives Back. | Separate pathname route (forces spec reload/remount), Contentful-style full navigation, query state. | Query state + list mounted hidden. | `/admin/content` is a prefix route; query-only navigation keeps the panel/pager alive. URL is shareable/refreshable. | Remove query keys; component state only. |
| 2026-12-16 | List/editor call typed client document helpers directly; no new catalog actions/admin-state. Existing `contentActions` stay intact for any caller. | Expand catalog actions/state vs direct typed helpers. | Direct helpers. | Contained panel; strict list page client helper already exists and is tested. | Move fetching to catalog actions if another surface needs shared state. |
| 2026-12-16 | Shared changes pending make every publishable enabled locale selectable as a carrier; otherwise no-change rows are disabled. | Disable no-change rows always (shared-only publish impossible), fake shared as local change. | Shared changes unlock valid enabled rows; dialog names shared consequence in notice + confirm. | Server publishes the shared slice whenever any locale is published; keeps shared-only edits publishable without lying per-locale state. | Revert to strict rows if backend adds shared-only publish. |
| 2026-12-16 | Publish click auto-saves dirty draft first, then opens dialog; Publish never fires without explicit dialog confirmation. | Publish unsaved server draft only, open dialog with stale status, or save inside confirm. | Auto-save draft, await fresh revision/publication, then open dialog. | Dialog's per-locale states and `expectedRevision` must describe exactly what will publish. | Make Publish require a separate explicit Save draft first. |

## Gates

| Gate | Command | Exit | Counts |
|---|---|---|---|
| focused vitest (all new content tests) | `pnpm exec vitest run packages/client/src/admin/components/content/content-admin-url.test.ts packages/client/src/admin/components/content/content-entry-editor-state.test.ts packages/client/src/admin/components/content/content-entry-list-pager.test.ts packages/client/src/admin/components/content/content-publish-dialog.test.tsx packages/client/src/admin/components/content/content-entry-editor.test.tsx` | 0 | 5 files, 25 tests passed |
| collab scope guard (reads content surfaces) | `pnpm exec vitest run packages/client/src/components/rich-text/collab-scope-guard.test.ts` | 0 | 6 tests passed |
| layout spec validation (all seeded specs incl. new labels) | `pnpm exec vitest run packages/layout-defaults/src/validate-spec.test.ts` | 0 | 6 tests passed |
| catalog typecheck | `pnpm --filter @noname/catalog typecheck` | 0 | clean |
| layout-defaults typecheck | `pnpm --filter @noname/layout-defaults typecheck` | 0 | clean |
| client typecheck | `pnpm --filter @noname/client typecheck` | 1 | No errors in owned content components/actions; concurrent-lane errors remain (see below) |

## Evidence

- Content tests final run: `Test Files 5 passed (5)`, `Tests 25 passed (25)` at 2026-12-16 ~14:26 ET.
- Publish dialog test proves scope default/disabled rows/`{locales:["fr-FR"]}`, shared-change notice + `+ shared changes` confirm labels, all-enabled `{all:true}`, nothing-to-publish disabled.
- Editor test proves shared fields render once, fallback hint appears only in the missing locale, cancelling confirm preserves dirty English text and switching locale discards after confirm, Save draft calls only `saveContentEntry` with `locale: en-US` and resets dirty state, Publish auto-saves then calls `publishContentEntry("page","e1",{locales:["en-US"], expectedRevision:3})` and reports remaining drafts.
- Pager test proves Next uses `nextCursor`, Previous history is CursorPager-owned, a filter change requests cursor `null` and clears items/history, and a late older query response is discarded after the newer response.
- Client typecheck residual errors are outside this slice: `src/admin/components/layout/LayoutEntryAdmin.tsx`, `pages/PageEntryAdmin.tsx`, analytics/replay/schedules/document-ops/preview code from concurrent lanes, plus `src/documents/content-entries.ts:394` (`listAssets().map`) from another lane changing `assetsDtoSchema` to a cursor page while its client consumer is not yet updated. We did not alter that existing function; our additions in that file are +19 lines only.

## Blockers

- none for this slice; full client typecheck waits on concurrent lanes/lead integration.

## Resume here

> Branch from `e4e0de00`. Read L11 in `docs/2026-12-16/MASTER-EXECUTION-PLAN.md`, UX review D1–D4 and `IMPLEMENTATION-LOCALIZED-PUBLISHING.md`. Start at `packages/client/src/admin/components/content/ContentEntryAdmin.tsx`; focused regression command is the 5-file vitest command in Gates. Do not commit/push/stack/browser/full suite/build/migrate from this lane.
