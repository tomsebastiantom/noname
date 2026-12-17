# impl-final-auth-scope — final auth/scope cursor pagination

**Lane:** final-auth-scope-2 / sole auth owner after lead reassignment
**Base:** `C:\Workspace\noname` @ `36902bc3` + shared uncommitted prior-lane work
**Status:** COHERENT — server + client auth/scope pages implemented, focused tests green. No commit/push.

## Ownership / constraints

- I am now the sole auth/flag/route owner (lead reassignment). Older `final-auth-scope` /
  `review-residuals-auth` lanes were told to stop; their shared-tree work is preserved here.
- **Never touch/revert** other lanes: documents/content-types/layout/refs pagination, preview comments,
  integrations, tenant installs, content-entries client, `contracts/src/documents.ts`, `contracts/src/edge.ts`,
  `docs/progress/*` other than this file, migration journals.
- No commit/push/stack/browser/full suite/build/DB. Focused tests one at a time.

## DONE — server + contracts

- `packages/server/src/domains/auth/`:
  - existing pagination helper + new `http/page-query.ts`; all `/api/auth/:orgId/users` and scope GETs use
    `parsePageRequest` with per-collection cursor kind + query fingerprint, strict refusal of any non-`limit`/
    `cursor` query (`offset`/`page` → 400 BAD_REQUEST), and response parsing against standard `{items,nextCursor}`.
  - `identity-service.ts` `listTeamUsersPage` ordered `userId ASC`.
  - scope page methods for collections, teams, team bindings, agent bindings, team members, document editors,
    document publishers, user access. Deterministic keyset order:
    collections `(slug,id)`, teams `slug`, team bindings `(collection,team)`, agent bindings
    `(collection,agent)`, team members `userId`, document members `id`, user access teams-first then
    collections by `slug` (cursor position rank `["0",slug]` / `["1",slug]`).
  - **Correction made this turn:** user-access code comment said teams-first but comparator sorted
    `kind:asc` (`collection` before `team`). Added `AUTH_USER_ACCESS_TEAM_RANK`/`COLLECTION_RANK`,
    sort `kind-rank:asc,slug:asc`, updated `assertUserAccessCursorPosition` and contract comment.
  - **Keto page-token loop fixed:** both `listDirectUsers` and `listRelationTuples` now track seen tokens
    (`seenTokens` Set + current token compare) so a repeating or alternating server token throws
    `ServiceUnavailableError` instead of looping forever.
  - `http/routes/scope.ts`: cursor codec resolved once at route registration (not per request).
  - `adapters/zitadel/users.ts` + `kernel/auth/zitadel/authorizations.ts` (prior lane, preserved): remove hard
    page ceilings, detect unchanged full pages and fail loudly; `bootstrap.ts` integration changes are other lane.
- `packages/contracts/src/scope.ts`, `team.ts`: standard page response schemas; user-access is one typed
  `CursorPage<TeamUserAccessEntry>` stream; `packages/contracts/src/index.ts` re-exports `./scope` and `./team`.
- `packages/server/src/domains/flags/service.ts` (prior preserved): evaluation reads all active flags through
  internal `listPage` keyset loop instead of bounded `storage.list` (fixes 500-cap truncation); test fakes updated
  to implement `listPage`.
- Dot-segment canonical route path: already present in shared tree from another lane
  (`packages/server/src/domains/documents/services/routes.service.ts` `hasDotSegmentPath`, tests in
  `routes.service.test.ts`). Left untouched (documents lane owns).

## DONE — client auth conversion

- `packages/client/src/auth/document-scope.ts`: every read returns `CursorPage<T>` and takes
  `{limit,cursor,signal}` (`AuthPageOptions`), URLs via shared `buildPageUrl`; added `fetchAllScopeCollections()`
  for select/option lists (walks cursor pages with repeat-cursor guard) because folder pickers need complete
  options. Writes unchanged.
- `packages/client/src/auth/team-users.ts`: `fetchTeamUsers`/`fetchTeamUserAccess` return `CursorPage`;
  `teamMemberWriteRefusal` now accepts `users: readonly TeamUser[] | null`; null (partial roster) skips the
  client last-admin guess and lets the authoritative server refuse.
- `packages/client/src/core/actions/team-pager.ts` (new): one shared `ActionPager` for `ADMIN_STATE.team.*`
  (`users,nextCursor,pageCursors,loading,error`) used by team page + scope page; preserves load/reload/next/
  previous history and throws refresh errors for the BUG-ADMIN-1 reconcile path.
- `packages/client/src/core/actions/team.ts`: uses shared roster pager; new `changeTeamUsersPage` action.
- `packages/client/src/core/actions/scope.ts`: four `ActionPager`s (collections/teams/bindings/agentBindings)
  mirroring items + nextCursor + pageCursors; `loadScopeAdmin` loads all first pages + roster first page;
  writes reload current pages; new `changeScopePage` action `{list,direction}`; exported
  `resetScopePagersForTests`.
- `packages/client/src/core/actions/content.ts`: `DocumentShareLoaded` extended with next/page cursors; share
  read uses first page of document members + team roster (`items`), grant/revoke refresh first page.
- `packages/client/src/core/admin-state.ts`: added team nextCursor/pageCursors + four scope list cursor paths.
- `packages/client/src/admin/components/team/ScopeAdminForm.tsx`: cursor page controls for four scope lists and
  roster people list; team members now a local `useCursorPager` (query `{team}`) with Previous/Next; reloads on
  grant/revoke.
- `packages/client/src/admin/components/team/UsersAdminForm.tsx`: roster Previous/Next via
  `changeTeamUsersPage`; drawer receives null roster when only a partial page is known.
- `packages/client/src/admin/components/team/TeamMemberDrawer.tsx`: access summary uses local `useCursorPager`
  over `fetchTeamUserAccess` (teams-first stream), Previous/Next; `users` prop nullable.
- `packages/client/src/admin/components/shared/DocumentShareField.tsx` (publish/editor share): members and
  grantable-user roster each use `useCursorPager`, Previous/Next, reload after grant/revoke.
- New reusable `packages/client/src/admin/components/shared/PagerButtons.tsx`.
- Scope sections (`folders-section`, `teams-section`, `bindings-section`, `membership-section`) got pager props
  and render `PagerButtons`; `scope/labels.ts` type gained previous/next labels.
- Catalog/layout labels: `packages/catalog/src/shared.ts` adds `sharePreviousLabel`/`shareNextLabel` to both
  document share label schemas; `packages/catalog/src/admin-components.ts` adds `previousLabel`/`nextLabel` to
  UsersAdminForm and ScopeAdminForm; `packages/layout-defaults/src/labels.ts` defaults added; catalog
  `admin-actions.ts` declares `changeTeamUsersPage` and `changeScopePage`.
- Other `fetchScopeCollections` option pickers now call `fetchAllScopeCollections`
  (`ContentEntryAdmin.tsx`, `DocumentFolderField.tsx`).

## Tests run (all after final code except noted)

| Command | Result |
|---|---|
| `pnpm exec vitest run packages/server/src/domains/auth/pagination.test.ts` | **4/4 passed** |
| `pnpm exec vitest run packages/server/src/domains/auth/authorization-service.test.ts` | **15/15 passed** (4 new page tests) |
| `pnpm exec vitest run packages/server/src/domains/auth/http/routes/scope-pagination.test.ts` | **23/23 passed** |
| `pnpm exec vitest run packages/server/src/domains/auth/http/routes/team-users-pagination.test.ts` | **11/11 passed** |
| `pnpm exec vitest run packages/server/src/domains/flags/evaluation-cap.test.ts` | **1/1 passed** (205 flags, second page) |
| `pnpm exec vitest run packages/server/src/domains/flags/http/routes/evaluate-context.test.ts` | **11/11 passed** |
| `pnpm exec vitest run packages/client/src/core/actions/team.test.ts` | **12/12 passed** |
| `pnpm exec vitest run packages/client/src/admin/components/team/scope-admin.test.tsx` | **2/2 passed** |
| `pnpm exec vitest run packages/client/src/admin/components/team/users-admin.test.tsx` | **22/22 passed** |
| `pnpm exec vitest run packages/client/src/admin/components/content/content-entry-editor.test.tsx` | **4/4 passed** |
| `pnpm --filter @noname/client typecheck` | **exit 0** |
| `pnpm --filter @noname/contracts typecheck` | **exit 0** (final rerun) |
| `pnpm --filter @noname/server typecheck` | **exit 0** (final rerun) |

New tests added this turn:
- `packages/server/src/domains/auth/pagination.test.ts` (tie-break walk, limit continuation, position validation)
- `packages/server/src/domains/auth/http/routes/scope-pagination.test.ts` (offset refusal, limit errors/cap, all 8
  route bindings, wrong kind/query, tampered cursor, malformed position, cross-tenant before guard, guard before
  pagination)
- `packages/server/src/domains/auth/http/routes/team-users-pagination.test.ts` (same for roster GET)
- `packages/server/src/domains/flags/evaluation-cap.test.ts` (flag beyond adapter 200-row page is evaluated)
- Extended `authorization-service.test.ts` with page walks (collections, team members, team bindings, user access).

Updated existing client tests for page envelopes: `core/actions/team.test.ts`, `team/scope-admin.test.tsx`,
`team/users-admin.test.tsx`, `content/content-entry-editor.test.tsx` (partial auth mock now supplies page read
fns). Flag test fakes updated: `flags/contract.test.ts`, `flags/evaluation-publish.test.ts`,
`flags/http/routes/evaluate-context.test.ts`.

## Residual / not done

- No commit/push/stack/browser/full suite/build/DB (per lane constraints; lead owns these gates).
- No dedicated new auth client action test beyond updated existing tests + shared `lib/pagination` suite; if a
  reviewer requires an explicit auth `changeScopePage` history/stale-response test, add one next.
- DDL/indexes: auth pages read authoritative sets in memory (ZITADEL/Keto have no keyset API); no new SQL
  predicate/index was added, so no migration/DDL required. Records this decision; no migration journal edit.
- `fetchAllScopeCollections` intentionally loops cursor pages to populate folder option selects; it is not a
  filtered list simulation and guards against stalled cursors. If reviewers reject any all-pages option loader,
  replace pickers with server-side search/paged selects as a separate redesign.
- Keto and ZITADEL tests for repeated tokens not added (logic fixed; existing adapter tests exercise normal
  paging). No DB-gated/query-plan test for auth because no SQL keyset path exists.
- `packages/server/src/domains/flags` existing `evaluation-publish.test.ts` and `contract.test.ts` were updated
  for `listPage` but not rerun individually this turn after the edit.

## Resume

Start at `C:\Workspace\noname` @ `36902bc3` + current uncommitted tree. Read this file. Re-run:
`pnpm --filter @noname/server typecheck`; `pnpm --filter @noname/client typecheck`;
`pnpm exec vitest run packages/server/src/domains/auth/pagination.test.ts packages/server/src/domains/auth/authorization-service.test.ts packages/server/src/domains/auth/http/routes/scope-pagination.test.ts packages/server/src/domains/auth/http/routes/team-users-pagination.test.ts`.
Next owner: lead to inspect diff, run full gates/browser walks, commit/push. Do not revert other lanes.
