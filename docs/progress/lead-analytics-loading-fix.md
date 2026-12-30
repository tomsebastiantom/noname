# Lead — Analytics settings duplicate loading notice (main direct fix)

**State:** IMPLEMENTED on `main` working tree; awaiting pinned-commit dual review and live verification.
**Owner:** lead (root agent, holds both leases for run `2026-12-26-admin-ux-rollout`).
**Base:** `main @ 71ff738e` (stack generation 46, healthy).
**Request:** On `http://yogastore.localhost:5173/admin/settings/analytics` there are two visible
`Loading analytics…` notices stacked under the Overview & Events tab; fix in `main` itself.
**Files owned:** `packages/client/src/admin/components/analytics/AnalyticsEventsAdmin.tsx`,
`AnalyticsEventsAdmin.test.tsx`, `packages/client/src/core/actions/analytics.ts`,
`packages/client/src/core/actions/analytics.test.ts`, this ledger.

## Root cause

- **Mechanism.** `loadEvents` (`packages/client/src/core/actions/analytics.ts`) loads the summary,
  top-events breakdown and event stream as one scope and clears `summary`/`aggregations` while
  `ADMIN_STATE.analytics.loading` is true. `renderEvents` in `AnalyticsEventsAdmin.tsx`
  unconditionally rendered three regions: `renderSummary()` substituted a visible
  `labels.loadingLabel` paragraph when `summary` was null, the Top events card substituted the same
  `labels.loadingLabel` paragraph when `aggregations` was empty, and the Events list's
  `AdminListState` skeleton carried the same label as its `sr-only` status text. One load therefore
  rendered the identical loading sentence twice visibly (plus a third copy for assistive tech).
- **Why it existed.** L146 wrapped only the Events list in the shared `AdminListState`; the two
  overview cards kept bespoke loading paragraphs tied to the coarse page-level `loading` flag, and
  the action discarded stale overview data on every reload instead of keeping it while refreshing.
- **Why this shape fixes it.** The Events tab now owns one loading state for the whole scope: while
  the initial/scope-change load is in flight and no overview data exists it renders a single
  `role="status"` paragraph, and the cards are not mounted until data exists. A same-scope refresh
  keeps the previous summary/aggregations (and events via the pager) on screen and the Refresh
  button reports `Refreshing…`; a failed refresh keeps the previous overview instead of blanking
  it. A new scope still clears the overview so stale data from another filter is never shown.

## Decisions

| Date | Decision | Options considered | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-29 | One Events-tab loading state instead of per-card loading paragraphs | (a) keep three independent loading placeholders with distinct labels/skeletons; (b) single tab-level status for first/scope load and stale-while-refresh for same-scope reloads; (c) blank whole tab to one loader on every reload | (b) | Removes the duplicate sentence at the cause (three regions reading one flag); follows the existing `CursorPager` / `AdminListState` stale-while-refreshing behavior (same as TanStack Query `keepPreviousData`/SWR stale-while-revalidate precedent); (a) still shows three loading regions for one request, (c) discards visible stale rows that L146 promised to keep. | Revert the commit; overview cards return to per-card loading paragraphs and action clears on reload. |

## Parent-red evidence (before the fix)

Command on parent tree with the new tests applied:
`bun --no-env-file test packages/client/src/admin/components/analytics/AnalyticsEventsAdmin.test.tsx packages/client/src/core/actions/analytics.test.ts`

- `renders one loading status for the Events tab instead of one notice per section` — expected 1
  `Loading analytics…`, received 3 (overview paragraph, Top events paragraph, list skeleton label).
- `keeps the summary and top events visible while a same-scope refresh loads and after it fails` —
  expected summary `{...}` after starting same-scope refresh, received `null`.
- 15 pass / 2 fail.

Live parent evidence: on generation 46 / `71ff738e`, a `MutationObserver` during Refresh recorded two
visible `<p>` elements with text `Loading analytics…` (widths 735px and 685px in the card content).

## Gates after the fix

| Gate | Command | Exit | Result |
|---|---|---|---|
| focused tests | `bun --no-env-file test packages/client/src/admin/components/analytics packages/client/src/core/actions/analytics.test.ts packages/client/src/lib/analytics-view.test.ts packages/client/src/admin/list-state-census.test.ts` | 0 | 43 pass / 0 fail, 159 expects |
| client typecheck | `bun run --filter @noname/client typecheck` | 0 | 857 files, no errors |
| lint change | `bun lint --no-script <4 files>` | 0 | 4 files, no problems |
| format check | `bun fmt --no-script --check <4 files>` | 0 | all 4 formatted |

## Open / next

- Dual review (Standards + Spec) pinned to the code commit; fix findings at root cause.
- Live verification in the DSH sidebar browser on `/admin/settings/analytics` (loading state and
  loaded state, reload/refresh, console errors).
- Full gates (`bun run verify`, build) and push `main`.

## Resume

**Next action:** collect the Standards and Spec reviews of the pinned commit, apply any root-cause
fixes, rerun the scoped gates, then run the live browser check against the dev stack.
**Command:** `bun --no-env-file test packages/client/src/admin/components/analytics/AnalyticsEventsAdmin.test.tsx packages/client/src/core/actions/analytics.test.ts`
**SHA:** `main` at the code commit recorded in the commit message; base `71ff738e`.
