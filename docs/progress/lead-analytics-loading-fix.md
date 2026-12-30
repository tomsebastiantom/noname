# Lead — Analytics settings duplicate loading notice (main direct fix)

**State:** IMPLEMENTED on `main`; round 2 (skeleton loading, stale-scope guard, tab spacing) built and scoped
gates green. Full verify/build and live walk skipped on owner instruction.
**Owner:** lead (root agent, holds both leases for run `2026-12-26-admin-ux-rollout`).
**Base:** `main @ 71ff738e` (stack generation 46). Round 1 commit `43e999d5`; round 2 commit `506d95fd`
(this ledger update follows it).
**Request (owner, 2026-12-29):** On `http://yogastore.localhost:5173/admin/settings/analytics` two visible
`Loading analytics…` notices appeared under the Overview & Events tab; fix in `main`. Follow-up: one loading is
enough, improve the loading UX, and fix the missing space between the tab strip and the cards (compare other
pages).
**Files owned:** `packages/client/src/admin/components/analytics/AnalyticsEventsAdmin.tsx`,
`AnalyticsEventsAdmin.test.tsx`, `packages/client/src/core/actions/analytics.ts`,
`packages/client/src/core/actions/analytics.test.ts`, `packages/client/src/core/admin-state.ts`,
`packages/client/src/lib/analytics-view.ts`, `analytics-view.test.ts`,
`packages/client/src/admin/components/shared/TabList.tsx`, this ledger.

## Root cause — duplicate loading notices

- **Mechanism.** `loadEvents` (`packages/client/src/core/actions/analytics.ts`) loads the summary,
  top-events breakdown and event stream as one scope and cleared `summary`/`aggregations` while
  `ADMIN_STATE.analytics.loading` was true. `renderEvents` in `AnalyticsEventsAdmin.tsx` rendered
  three regions: `renderSummary()` and the Top events card each substituted a visible
  `labels.loadingLabel` paragraph when their data was empty, and the Events list skeleton carried the
  same label as its `sr-only` status text. One load rendered the identical sentence twice visibly
  (plus a third copy for assistive tech).
- **Why it existed.** L146 wrapped only the Events list in the shared `AdminListState`; the two
  overview cards kept bespoke loading paragraphs tied to the coarse page-level `loading` flag, and
  the action discarded stale overview data on every reload.

## Root cause — missing space between tab strip and cards

- **Mechanism.** Tailwind v4 compiles `space-y-*` to `margin-bottom` on every child except the last
  (`:where(.space-y-4 > :not(:last-child))`), while the shared `TabList` carried `-mb-px`. Both are
  utilities; `-mb-px` won, so the tab strip's gap became `-1px` and the card stack sat flush against
  it. Measured live before the fix: tablist margin-bottom `-1px`, panel margin-top `0px`.
- **Why it existed.** `-mb-px` was a Tailwind-v3-era pull-up carried in the shared `TabList`; under
  v4 it silently overrides the parent `space-y-*` gap on every page that uses the shared strip
  (Analytics, AI & LLM settings, Integrations).
- **Fix.** Removed `-mb-px` from `TabList.tsx`. The parent page stack now supplies the gap it
  declares: Analytics `16px` (live-measured after fix, same as Replay / content editor / admin
  routes), AI & LLM `24px` (`space-y-6`), Integrations `12px` + description (`space-y-3`).

## Round 2 — loading UX and stale-scope guard

- **One skeleton state for the Events tab.** `EventsLoadingSkeleton` renders a single
  `role="status"` region labelled `labels.loadingLabel` with one `sr-only` sentence and pulsing
  placeholders shaped like the 3 summary cards, the chart card and the list card. The cards are not
  mounted until data exists, so no section repeats the loading text.
- **Stale-while-refresh.** `loadEvents` keeps `summary`/`aggregations` on a same-scope refresh
  (same `CursorPager` query) and preserves them if the refresh fails, matching the pager and
  `AdminListState` stale-row behaviour (precedent: SWR / TanStack Query `keepPreviousData`). A new
  scope still clears them before the request starts.
- **Loaded-scope identity.** The action writes `ADMIN_STATE.analytics.eventsScope` (from
  `analyticsEventsScopeKey`, keyed by the user-visible controls, not concrete range timestamps) after
  every settled load. The component shows the skeleton immediately when the current URL scope differs
  from the loaded one, closing the pre-effect frame where old-scope cards could paint after a
  filter/range change or Back/Forward. Retained events rows keep the Events card visible during a
  same-scope refresh even when the previous overview failed (`hasEventsData` includes `events`).

## Decisions

| Date | Decision | Options considered | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-29 | One Events-tab loading state instead of per-card loading paragraphs | (a) keep three independent loading placeholders with distinct labels/skeletons; (b) single tab-level state with stale-while-refresh; (c) blank whole tab to one loader on every reload | (b) | Removes the duplicate sentence at the cause; follows existing `CursorPager` / `AdminListState` stale-while-refresh behaviour; (a) still shows three loading regions for one request, (c) discards visible stale rows L146 promised to keep. | Revert commit; overview cards return to per-card loading paragraphs and action clears on reload. |
| 2026-12-29 | Skeleton placeholder instead of loading sentence | (a) plain `Loading analytics…` text; (b) pulsing skeleton mirroring the stat cards, chart and list under one `role="status"` | (b) | Owner asked for improved loading UX with one loading; skeleton communicates page structure, avoids layout jump, and keeps one announcement. | Revert the skeleton function/branch to the single status paragraph. |
| 2026-12-29 | Scope identity in `$state`, not per-render component state | (a) clear data in each view handler; (b) local pending-scope state; (c) action writes loaded scope key consumed by the component | (c) | Handles URL/Back/Forward changes that bypass handlers; prevents one stale-scope frame; one source of truth with the load action. | Delete `eventsScope` state path and component guard. |
| 2026-12-29 | Remove `-mb-px` from shared `TabList` | (a) add per-page top padding in Analytics; (b) `mb-px`/`mb-0` on TabList; (c) delete `-mb-px` from the shared component | (c) | Root cause is the shared class overriding the parent `space-y-*` gap under Tailwind v4; (a) masks it on one page and leaves AI/Integrations broken; (c) restores each page's declared gap. | Re-add `-mb-px`; cards return flush against tabs. |

## Parent-red evidence

Before round 1 (`71ff738e` + new tests):
`bun --no-env-file test packages/client/src/admin/components/analytics/AnalyticsEventsAdmin.test.tsx packages/client/src/core/actions/analytics.test.ts`

- `renders one loading status for the Events tab instead of one notice per section` — expected 1
  `Loading analytics…`, received 3 (overview paragraph, Top events paragraph, list skeleton label).
- `keeps the summary and top events visible while a same-scope refresh loads and after it fails` —
  expected summary retained, received `null`.
- 15 pass / 2 fail. (Review finding fixed: the scope-change assertions are now part of the same
  parent-red action test rather than a separate test that passes on the parent.)

Live parent evidence: on generation 46 / `71ff738e`, a `MutationObserver` during Refresh recorded two
visible `<p>` elements with text `Loading analytics…` (widths 735px and 685px).

Round-2 parent-red checks against round-1 commit `43e999d5`: the skeleton assertion
(`.animate-pulse` present) fails because round 1 rendered text only; `keeps retained events visible
while a refresh runs after the overview failed` fails because the round-1 guard replaced retained
rows with the loading paragraph.

## Gates after round 2

| Gate | Command | Exit | Result |
|---|---|---|---|
| focused tests | `bun --no-env-file test packages/client/src/admin/components/analytics packages/client/src/core/actions/analytics.test.ts packages/client/src/lib/analytics-view.test.ts packages/client/src/admin/list-state-census.test.ts` | 0 | 43 pass / 0 fail, 167 expects |
| client typecheck | `bun run --filter @noname/client typecheck` | 0 | 857 files, no errors |
| lint change | `bun lint --no-script <8 files>` | 0 | no problems in 8 files |
| format check | `bun fmt --no-script --check <8 files>` | 0 | all 8 files formatted |

Live layout check (not the acceptance walk): after HMR on stack generation 47, the analytics tablist
computed `margin-bottom: 16px` and the tabpanel started 16px below it (previously -1px overlap).

## Review findings and resolution

- **Standards (P2 process):** added scope-change test was not parent-red → merged its assertions into
  the parent-red same-scope test; ledger updated.
- **Standards (P2 correctness):** loading guard ignored retained event rows when overview was missing
  → guard now requires no data at all (`!summary && aggregations.length === 0 && events.length === 0`
  via `hasEventsData`) and shows cards when rows are retained; added parent-red component test.
- **Standards (decision cost/blast radius):** added to the Decisions table above.
- **Spec (partial):** old-scope overview could paint for one frame before the load effect → added
  `eventsScope` state and stable scope key guard; skeleton shows until the loaded scope matches the
  URL scope.
- **Spec (scope creep):** none found.
- **Spec (reviewer concerns):** implementation clean for initial loading, refresh, failures,
  pagination, aria and People tab; confirmed 15/2 parent-red independently.

## Skipped checks (owner instruction, 2026-12-29)

- Owner asked us to skip live verification: "no need live verification i will do myself thanks".
- Owner asked us not to run full verify after focused tests + typecheck: "if you did typecheck run
  test on fiel we chande then no need full verify". `bun run verify` was started and aborted; not a
  pass. Build was not run this round. These remain unverified by us and are for the owner's check.

## Resume

**Next action:** owner runs their own verification; no further code work is pending for this request.
**Command:** `bun --no-env-file test packages/client/src/admin/components/analytics/AnalyticsEventsAdmin.test.tsx packages/client/src/core/actions/analytics.test.ts`
**SHA:** `main` at `506d95fd` (round 2; includes `43e999d5`; original base `71ff738e`).
