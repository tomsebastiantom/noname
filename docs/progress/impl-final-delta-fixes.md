# impl-final-delta-fixes — fix final-delta review findings

**State:** IMPLEMENTED (uncommitted slice on `C:\Workspace\noname` main @ `5e97e21e`; tree was clean at start).
No commit/push/stack/browser/full suite/build/DB was run (lead instructions). Focused tests/typechecks green.
**Owner:** final-delta-fixes (delegated by lead).
**Updated:** 2026-12-16

## Prompt (early, concise)

Fix three final-delta-review findings:
1. `scope.ts` bound trimmed raw `q`, service lowercased `q` before rebuilding fingerprint → first-page
   `nextCursor` bound to lowercase, replay with original mixed-case `q` was `wrong_query`. Normalize once
   (trim+lowercase) at route and service; mixed-case round-trip must work, wrong `q` still `INVALID_CURSOR`.
2. `listAudiencesWithVersions` fetched one definitions page then sequentially every version page for every
   definition (and `listAudienceVersions` looped all pages). Replace with summary-only definitions page;
   fetch versions only for selected definition via a paged action/load with explicit Previous/Next history.
3. `ScopeAdminForm` filtered only visible `users` client-side; page/filter changes left `selectedUserIds`
   from the prior page. Move search server-side (`q` on team users, filter-bound cursor), clear selection on
   page/filter changes, wire search.

## Root causes + fixes

### 1. Mixed-case collection search cursor

- **Mechanism:** HTTP route fingerprinted `q.trim()` (raw case) while `listCollectionsPage` lowercased `q`
  before filtering and before `pageSortedRows` rebuilt the fingerprint. First page emitted a cursor bound to
  lowercase; replaying `q=Marketing` with that cursor computed a mixed-case fingerprint → `wrong_query`.
- **Fix:** new `normalizeAuthListSearch(q)` in `packages/server/src/domains/auth/pagination.ts`
  (trim + lowercase). Used by `authScopeCatalogFingerprint`, the collections route (before length check /
  binding / service call), and `listCollectionsPage`. Route now passes the canonical lowercase term to the
  service; service re-applies the same idempotent normalizer so all callers bind the same term.
- **Tests:** HTTP `scope-pagination.test.ts` round-trips the first page `nextCursor` for `q="  Marketing  "`
  then `q=Marketing` (200, position decoded, service receives `q: "marketing"`), and asserts `q=marketing-ops`
  is 400 `INVALID_CURSOR`/`wrong_query`. Service `authorization-service.test.ts` uses mixed-case on both
  pages and asserts wrong/unfiltered bindings throw `InvalidCursorError`.

### 2. Audience client N+1 version fan-out

- **Mechanism:** `listAudiencesWithVersions` awaited `listAudienceVersions` for every definition on the page;
  `listAudienceVersions` itself walked all version pages (`limit=200`) with a `do/while`. Definitions were
  typed as full `AudienceDefinition` with `versions` even though the API serves summaries.
- **Fix:**
  - Deleted `listAudiencesWithVersions` and `listAudienceVersions` from `data/audiences.ts`. The list action
    now calls `listAudiences` and the definitions pager/state is `AudienceDefinitionSummary` (no versions).
  - New action-owned `audienceVersionsPager` (`ActionPager` over `listAudienceVersionsPage`, keyed by
    `{audienceKey}`) mirrors `ADMIN_STATE.audiences.versions*` (`versions`, `versionsNextCursor`,
    `versionsPageCursors`, `versionsLoading`, `versionsError`, `versionsAudienceKey`).
  - New actions `loadAudienceVersions`, `nextAudienceVersionsPage`, `previousAudienceVersionsPage`.
    `createAudienceVersion` / `activateAudienceVersion` refresh the selected definition's current version
    page only when it is the loaded key. `resetAudienceDefinitionsPagerForTests` resets both pagers.
  - `AudiencesAdmin` renders `AudienceVersionsLoader` inside the selected definition panel (mount only when
    selected); history card shows server page rows (descending version within page), loading/error/empty
    states, and shared `PagerButtons` Previous/Next from cursor history.
- **Tests:** new `packages/client/src/core/actions/audiences.test.ts` asserts the definitions action makes
  exactly one `/api/audiences/definitions` request and zero `/versions` calls, returns summary rows; then
  versions load only on explicit `loadAudienceVersions`, Next sends `cursor=versions-v2`, Previous re-requests
  first page and cursor history is `[null]`. `AudiencesAdmin.test.tsx` extended to assert no
  `loadAudienceVersions` dispatch before selection; selecting dispatches
  `{action:"loadAudienceVersions", params:{audienceKey:"recent_buyer"}}`, renders version rows, and
  Next/Previous buttons dispatch the paged actions.

### 3. Scope roster filtering / hidden selection

- **Mechanism:** `ScopeAdminForm` memo-filtered only `ADMIN_STATE.team.users` (one page) and kept
  `selectedUserIds` across page/filter changes; Grant submitted stale ids no longer visible.
- **Fix (server):** `teamUsersQuerySchema` in contracts (`pageQueryFields` + bounded `q` max 200) attached to
  `teamRouteTable.users`; new `AuthTeamUsersPageWindow`; `authTeamUsersFingerprint(q)` binds the normalized
  search; `GET /:orgId/users` accepts only `q` extra (`rejectUnknownAuthPageQuery(c, ["q"])`), normalizes
  trim+lowercase before 200-length check / fingerprint / service, and `listTeamUsersPage` filters the full
  roster (email/displayName/role, case-insensitive contains) before deterministic `userId ASC` paging and
  emits a page cursor bound to the canonical `q` (wrong q → `INVALID_CURSOR`/`wrong_query`).
- **Fix (client):** `fetchTeamUsers` accepts `q` and builds it into the single page URL (trimmed, omitted when
  blank); roster pager query is `{q?: string}`, relays `q` on every page, mirrors `ADMIN_STATE.team.query`;
  new `searchTeamUsers` action (`searchTeamUsersPage`) resets pager on changed term; mutations reload the
  current roster page with the same query (via `pager.getState().query`), not the unfiltered list.
  `ScopeAdminForm` removed client-side `filteredUsers` memo, passes server rows directly, submits search via
  `searchTeamUsers`, clears `selectedUserIds` immediately on users page/search actions and in a guarded
  effect keyed on `team`, applied server search and cursor page signature; grant success clears search via
  the action too. `MembershipSection`/`PersonSearchPicker` now render the roster rows as returned and have
  an explicit server-search form + Search button, using new label `memberSearchActionLabel` (catalog schema
  + layout-defaults; placeholder updated to name, email or role).
- **Tests:** server `team-users-pagination.test.ts` mixed-case q round-trip/wrong-q/overlong; new
  `identity-team-users-page.test.ts` service filters whole roster over email/name/role, pages `userId ASC`
  across mixed-case q, and fails on wrong/unfiltered fingerprint. Client `auth/team-users.test.ts` q URL
  encoding/blank omission; new `core/actions/team-pager.test.ts` server-search first page, Next/Previous
  cursor replay preserving q, changed search resetting history, mutation refresh preserving q; extended
  `scope-admin.test.tsx` submits search (dispatch + selection cleared + Grant disabled) and clears selection
  before roster Next.

## Decisions

| Date | Decision | Alternatives considered | Chosen | Why |
|---|---|---|---|---|
| 2026-12-16 | Collection search normalization | (a) normalize only in service; (b) lowercase fingerprint internally; (c) shared `normalizeAuthListSearch` used by route + service + fingerprint + team users | (c) | One canonical term feeds filtering and cursor binding; route-visible value matches service value; same helper reused for roster q. |
| 2026-12-16 | Audience version history | (a) keep eager fan-out; (b) attach versions to summary page server-side; (c) action-owned `ActionPager` per selected `{audienceKey}` with cursor UI | (c) | UI only shows selected history; one bounded request per page, explicit Next/Previous, matches existing action-pager pattern; no unbounded client loop. |
| 2026-12-16 | Roster search/selection | (a) label search page-scoped + clear selection only; (b) component-local pager; (c) strict server `q` on existing pages + shared action pager + explicit clear | (c) | Search must find people outside the visible page; reuses auth cursor/fingerprint pattern; Grant can only act on current server page selection. |

## Focused tests actually run (each file its own invocation; all green)

| Command | Result |
|---|---|
| `pnpm exec vitest run packages/server/src/domains/auth/http/routes/scope-pagination.test.ts --config vitest.config.ts` | 26/26 passed (was 25; + mixed-case round-trip/wrong-q) |
| `pnpm exec vitest run packages/server/src/domains/auth/authorization-service.test.ts --config vitest.config.ts` | 16/16 passed (mixed-case second-page q + wrong-q decode assertions) |
| `pnpm exec vitest run packages/server/src/domains/auth/http/routes/team-users-pagination.test.ts --config vitest.config.ts` | 13/13 passed (was 9; + q round-trip/wrong-q/overlong) |
| `pnpm exec vitest run packages/server/src/domains/auth/identity-team-users-page.test.ts --config vitest.config.ts` | 2/2 passed (new service q/roster cursor test) |
| `pnpm exec vitest run packages/client/src/core/actions/team-pager.test.ts --config vitest.config.ts` | 2/2 passed (new server roster search paging test) |
| `pnpm exec vitest run packages/client/src/auth/team-users.test.ts --config vitest.config.ts` | 16/16 passed (was 14; + q URL/blank omission) |
| `pnpm exec vitest run packages/client/src/admin/components/team/scope-admin.test.tsx --config vitest.config.ts` | 4/4 passed (was 2; + search/selection clear tests) |
| `pnpm exec vitest run packages/client/src/core/actions/audiences.test.ts --config vitest.config.ts` | 2/2 passed (new definitions one-request + selected versions pager test) |
| `pnpm exec vitest run packages/client/src/admin/components/audiences/AudiencesAdmin.test.tsx --config vitest.config.ts` | 3/3 passed (was 2; + selected history loader/pager test) |
| `pnpm exec vitest run packages/client/src/core/actions/team.test.ts --config vitest.config.ts` | 12/12 passed |
| `pnpm exec vitest run packages/client/src/admin/audiences-contract.test.ts --config vitest.config.ts` | 6/6 passed |
| `pnpm exec vitest run packages/layout-defaults/src/validate-spec.test.ts --config vitest.config.ts` | 6/6 passed (new label key validates layout) |
| `pnpm --filter @noname/server typecheck` | exit 0 (rerun after Biome formatting) |
| `pnpm --filter @noname/client typecheck` | exit 0 (rerun after Biome formatting) |
| `pnpm --filter @noname/contracts typecheck` | exit 0 |
| `pnpm --filter @noname/catalog typecheck` | exit 0 |
| `pnpm --filter @noname/layout-defaults typecheck` | exit 0 |
| `pnpm exec biome check --write <changed TS/TSX files>` | formatted/imports fixed; final check only 2 pre-existing warnings on unchanged `form` labels lines 2450-2451 (template `${/form/...}` strings), no errors in lane lines |

## Residual / not run

1. Per lead instruction: no commit, push, stack restart, browser walk, full suite, production build, or DB/migration
   was run. All results above are focused unit/component/typecheck evidence only.
2. Roster search still reads the authoritative ZITADEL roster (`loadTeamUsers`, including per-user MFA fan-out)
   and filters `q` in memory server-side — the identity port has no provider-side search API. The HTTP wire is
   bounded and cursor-bound; pushing `q` into the provider query is a larger identity-port change.
3. Collection search likewise still filters the tenant's full collection set in memory (pre-existing residual).
4. `listAllExperienceBindings` (experience bindings for the selected audience) still walks all binding pages after
   selection/mutation; it is not a version loop and was outside these three findings, but remains an all-page
   client loop on the audience surface.
5. Version-history UI reuses existing `loadingLabel` and shows `versionsError` message in an Alert; no new
   loading/error labels were added. Versions are rendered newest-first within the server's ascending version page.

## Files changed by this lane

- New: `packages/client/src/core/actions/audiences.test.ts`,
  `packages/client/src/core/actions/team-pager.test.ts`,
  `packages/server/src/domains/auth/identity-team-users-page.test.ts`, this ledger.
- Modified: `packages/client/src/admin/components/audiences/AudiencesAdmin.tsx`,
  `packages/client/src/admin/components/audiences/AudiencesAdmin.test.tsx`,
  `packages/client/src/admin/components/team/ScopeAdminForm.tsx`,
  `packages/client/src/admin/components/team/scope-admin.test.tsx`,
  `packages/client/src/admin/components/team/scope/{labels.ts,membership-section.tsx,person-search-picker.tsx}`,
  `packages/client/src/auth/team-users.ts`, `packages/client/src/auth/team-users.test.ts`,
  `packages/client/src/core/actions/{audiences.ts,team-pager.ts,team.ts}`,
  `packages/client/src/core/admin-state.ts`, `packages/client/src/data/audiences.ts`,
  `packages/contracts/src/team.ts`, `packages/catalog/src/admin-components.ts`,
  `packages/layout-defaults/src/labels.ts`,
  `packages/server/src/domains/auth/{pagination.ts,ports.ts,identity-service.ts,authorization-service.test.ts}`,
  `packages/server/src/domains/auth/http/routes/{scope.ts,team.ts,scope-pagination.test.ts,team-users-pagination.test.ts}`,
  `packages/server/src/domains/auth/scope/collections.ts`.

## Resume

1. Start at `C:\Workspace\noname` (main @ `5e97e21e` + this uncommitted slice).
2. Lead: review the diff above and run coordinator full gates/live walk. If any gate fails after review, the
   change set is uncommitted; no working state depends on the ledger.
3. Next actions if extending: move roster `q` into the ZITADEL identity port; replace the remaining
   `listAllExperienceBindings` all-page client loop with a selected-audience binding pager.
