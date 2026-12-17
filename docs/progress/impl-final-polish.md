# final-polish — final-review residuals

**State:** COHERENT slice in the shared `C:\Workspace\noname` tree on `main` @ `a756888c` (uncommitted). Items 1, 2,
3 and 6 are implemented and focused-tested. Items 4 and 5 are explicit residuals. No commit/push/stack/browser/full
suite/build/DB apply was run.

**Owner:** final-polish (delegated by lead). **Baseline:** `a756888c45b581a17bbc22d84588a0d78a370cda`.
**Constraint:** focused tests one at a time; no all-page loops/no silent truncation going forward.

## Completed

### 1. Layout picker in the Route editor (and route list filter)

- `packages/client/src/documents/layout-entries.ts`: removed the single-page `listLayoutSummaries` (it forced 200 and
  dropped `nextCursor`). New `listLayoutSummariesPage(query, options)` returns `{items, nextCursor}` from **one**
  `listLayoutsPage` request, dedupes a template name within that page (draft wins), and preserves the server cursor.
- `packages/client/src/admin/components/pages/PageEntryAdmin.tsx`: new local `LayoutPicker` built on
  `useCursorPager` + `listLayoutsPage` (limit 25). It has a server-search input (`q`), a select, and Previous/Next
  buttons driven by the factual `nextCursor`/cursor history. It keeps the current value and layout refs of visible
  route rows as options even when they are on another page. The Route editor selector and the route-list layout
  filter both use it; no client loop over all cursors.
- Labels added (`layoutSearchLabel`, `layoutSearchPlaceholder`, `layoutNoMatchesLabel`) in `packages/catalog/src/
  admin-components.ts` and `packages/layout-defaults/src/labels.ts`.
- `packages/client/src/editor/layout-entries.ts` re-exports the page helper instead of the removed summary array
  helper.
- **Remaining consumer (not complete):** `packages/client/src/core/actions/audiences.ts` `loadAudienceBindings`
  now calls `listLayoutSummariesPage({status:"published", limit:200})` and still stores only `items`; the audience
  binding picker does not render that page's `nextCursor` yet (explicit residual, parity with old 200 ceiling).

### 2. Approval queue + editor agent picker first-100

- `packages/client/src/core/actions/agent-review.ts`: the approval-queue load now stores each task's
  `fetchToolApprovals` page `nextCursor` in `approvalQueueDecisionNextCursors` and mirrors it to client state
  (`ADMIN_STATE.agentReview.approvalDecisionNextCursors`). New `loadMoreAgentTaskApprovals({taskId})` action
  appends the next cursor page, dedupes by approval id, preserves rows/cursor on error, and surfaces the error.
- `AgentDraftsAdmin.tsx` renders an explicit **Load more approvals** button per card while that task's cursor is
  non-null; the first 100 is no longer presented as the complete decision history.
- Catalog action `loadMoreAgentTaskApprovals` + `loadMoreApprovalsLabel` (catalog component schema and
  `layout-defaults` default) added.
- `packages/client/src/editor/hooks/use-editor-agent-panel.ts`: the agent registry is now a `useCursorPager`
  (limit 100, enabled-query) instead of one effect fetch. It returns `hasNextAgentsPage`, `hasPreviousAgentsPage`,
  `nextAgentsPage`, `previousAgentsPage`; `AgentPanel.tsx` renders Previous/Next agent-page buttons and keeps a
  selected agent id visible as an option even when it is not on the current page. `VisualEditorShell.tsx` forwards
  the new props. Labels `runAgentPreviousLabel`/`runAgentNextLabel` added to catalog editor schema + defaults.
- No silent top-100 remains on these two surfaces.

### 3. Content-list exact data filter; remove auth/editor all-page loops

- `packages/contracts/src/documents.ts`: `contentEntriesQuerySchema` gains optional `dataField` + `dataValue`
  (both together; `superRefine` rejects a half-pair). `dataField` is bounded to a top-level identifier
  (`/^[A-Za-z_][A-Za-z0-9_]*$/`, max 128); `dataValue` max 512.
- Server path: `kernel/documents/ports/content-entry-list.ts` request gets `filter`; `content-services.ts`
  signature updated; `content.service.ts` passes the filter to storage and binds it into
  `contentEntryListFingerprint(type, filter)` (cursor from a different filter is rejected); `http/routes/content.ts`
  parses the contract query and forwards `{field, value}`. `adapters/postgres.ts` adds a parameterized
  `documents.data ->> <field> = <value>` predicate under the existing `org_id + type + environment='live'`
  conditions (tenant/type scoping preserved).
- Client `documents/content-entries.ts` `listEntriesPage` accepts `dataField`/`dataValue` and puts them in the
  page URL.
- `auth/auth-settings.ts` `loadAuthProviderEntries`: removed the cursor walk over all `auth_provider` pages; it
  now makes exactly three exact lookups (one per fixed built-in provider, `limit:1`, `dataField:"provider_key"`,
  `dataValue: provider`) and returns them in the built-in order. Failures still degrade to `[]` as before.
- `editor/editor-prefs-api.ts` `findPrefsEntryForUser`: removed the cursor walk over all `editor_prefs` pages; one
  request with `limit:1, dataField:"userId", dataValue:userId`.
- No new DDL/index was added for these two filters (the predicate is an exact jsonb text match under the type/org
  scope; an expression index for either field would be a further optimization). Flagged as a residual below.

### 6. Migration 0016 (generated, not applied)

- Schema declarations updated:
  - `packages/server/src/domains/documents/schema.ts`: `document_versions_document_published_id_idx` on
    `(document_id, published_at DESC, id DESC)`.
  - `packages/server/src/domains/preview/schema.ts`: `preview_comments_org_page_created_id_idx` on
    `(org_id, page_key, created_at, id)`.
- Ran `pnpm --filter @noname/server exec drizzle-kit generate --name=documents_preview_keyset_indexes` (exit 0):
  generated `packages/server/drizzle/0016_documents_preview_keyset_indexes.sql`, `meta/0016_snapshot.json`, and
  appended idx 16 to `meta/_journal.json`. SQL is exactly the two CREATE INDEX statements above.
- `pnpm --filter @noname/server exec drizzle-kit check` — exit 0 (`Everything's fine`).
- `pnpm exec vitest run packages/server/src/migration-journal.test.ts --config vitest.config.ts` — 4/4 passed.
- **No DB apply.** Coordinator owns `db:migrate`.

## Tests / checks actually run (final state unless noted)

| Command | Result |
|---|---|
| `pnpm --filter @noname/client typecheck` | exit 0 |
| `pnpm --filter @noname/server typecheck` | exit 0 |
| `pnpm --filter @noname/contracts typecheck` | exit 0 |
| `pnpm --filter @noname/catalog typecheck` | exit 0 |
| `pnpm --filter @noname/layout-defaults typecheck` | exit 0 |
| `pnpm --filter @noname/server exec drizzle-kit check` | exit 0 |
| `pnpm exec vitest run packages/server/src/migration-journal.test.ts --config vitest.config.ts` | 4/4 passed |
| `pnpm exec vitest run packages/contracts/src/documents.test.ts --config vitest.config.ts` | 16/16 passed |
| `pnpm exec vitest run packages/client/src/auth/auth-settings.test.ts packages/client/src/core/actions/agent-review-queue.test.ts packages/client/src/core/actions/agent-review-pagination.test.ts packages/client/src/admin/agent-review-surface.test.ts --config vitest.config.ts` | 4 files / 15 tests passed (before adding the new pagination case); final rerun: `agent-review-pagination.test.ts` 4/4 + editor-prefs test 1/1 passed |
| `pnpm exec vitest run packages/server/src/domains/documents/services/content-paging.test.ts packages/server/src/domains/documents/http/routes/routes.test.ts --config vitest.config.ts` | first run 1 new expectation failed (wrong expected cursor row), fixed; final `content-paging.test.ts` 4/4 passed + `routes.test.ts` 8/8 passed |
| `pnpm exec vitest run packages/client/src/auth/auth-settings.test.ts packages/client/src/editor/editor-prefs-api.test.ts packages/client/src/documents/layout-entries.test.ts packages/client/src/core/actions/agent-review-pagination.test.ts --config vitest.config.ts` | first run 2 failures in new test harness (missing session mock export / expected AbortSignal), fixed; final `editor-prefs-api.test.ts` 1/1 + `content-paging.test.ts` 4/4 passed; layout-entries 2/2 and auth-settings 5/5 passed in the same earlier run; agent-review-pagination final 4/4 passed |

New tests added:
- `packages/client/src/documents/layout-entries.test.ts` (nextCursor preserved, page dedupe draft-wins, q/cursor forwarded)
- `packages/client/src/editor/editor-prefs-api.test.ts` (one exact `userId` request)
- `packages/client/src/auth/auth-settings.test.ts` (three exact provider lookups with `limit=1`, no cursor walk)
- `packages/client/src/core/actions/agent-review-pagination.test.ts` (load-more appends; failure keeps cursor/rows)
- `packages/server/src/domains/documents/services/content-paging.test.ts` (filter passed; cursor filter-bound)
- `packages/server/src/domains/documents/http/routes/routes.test.ts` (paired filter forwarded; half filter and bad
  field name 400 with no service call)

## Residual (explicit; not claimed done)

### 4. `fetchAllScopeCollections` is unbounded and NOT a fixed catalog

- `packages/client/src/auth/document-scope.ts` `fetchAllScopeCollections()` still walks **every** cursor page
  (`limit:200`) with only a stalled-cursor guard. Collections are user-created tenant files, not a fixed registry,
  so this can grow without bound. Consumers: `admin/components/content/ContentEntryAdmin.tsx` (also uses rows for
  the folder filter and folder-name column) and `admin/components/shared/DocumentFolderField.tsx`.
- **Not fixed in this timebox.** The next change: convert both consumers to `useCursorPager`/searchable folder
  pickers against `fetchScopeCollections` (the list endpoint has no server `q` yet, so add a bounded server search
  filter or explicit Next/Previous); in `ContentEntryAdmin`, keep folder labels for visible list rows via a
  targeted lookup or accept ids until the picker page supplies the label. Delete `fetchAllScopeCollections` once
  both callers are converted. No claim that this loop is bounded.

### 5. Credential reconcile `liveGrants` unbounded — design decision still needed

- The endpoint remains a single diff object. `packages/server/src/domains/auth/platform-access/index.ts`
  `livePlatformGrants()` calls `listProjectAuthorizations(orgId, projectId)` (kernel/auth/zitadel/authorizations.ts)
  which deliberately reads **all** ZITADEL project authorizations with no ceiling, and `reconcile` returns the full
  `liveGrants`/`recordedGrants` diff arrays. `recordedGrants` reads audit across `limit:1000` (itself a cap).
- **Not changed in this timebox.** Recommended design: keep `/reconcile` as a bounded summary (`counts` + hashes /
  first N with explicit truncation flags) and add dedicated standard cursor endpoints for the `unrecorded` and
  `stale` diff arrays (server keyset over the materialized/filtered grant set; cursor bound to a snapshot or
  deterministic sort, with ZITADEL authorization reads paged internally). Do not expose the full live grant arrays
  on the summary object. No client consumer was found, so this can be a server+contract change. Alternative:
  explicit product cap with a truthful `truncated` flag (not chosen because it hides grants).

### Smaller follow-ups

- Supporting expression indexes for the two exact content filters (`documents((data->>'provider_key'))` for
  `auth_provider`, `documents((data->>'userId'))` for `editor_prefs`, scoped by `org_id`/`type`) were not added;
  correctness is fine, scan cost remains a possible hot spot.
- Audience bindings layout picker still uses a first 200-row page and drops its cursor (see item 1 residual).
- `packages/workers/wrangler.toml` showed as modified in the shared tree during this turn (ZITADEL client/project
  ids changed). It is not part of this lane's edits; exclude it from any commit unless the coordinator confirms it
  is the intended environment change.

## Decisions

| Date | Decision | Alternatives | Chosen | Why |
|---|---|---|---|---|
| 2026-12-16 | Exact content lookup | Dedicated lookup route; generic content-list data filter | Extend existing `GET /api/documents/:type` with paired `dataField`/`dataValue`, bound into the cursor fingerprint | No new route/contract surface; permission + org/type scope already enforced before the filter; cursor cannot cross filters |
| 2026-12-16 | Approval decision history beyond 100 | Client all-page walk; separate full task detail; explicit load more | Per-task explicit "Load more approvals" cursor action | Approval card is actionable as a page; operator can reach the rest; never pretends first 100 is complete |
| 2026-12-16 | Editor agent picker beyond 100 | Server search filter (would need storage/contract change); explicit Next/Previous cursor | `useCursorPager` over the existing registry page + Next/Previous | Reuses existing route and exposes all rows with least new surface |
| 2026-12-16 | Migration 0016 generation | Hand-edit SQL/snapshot | `drizzle-kit generate` from updated schema declarations | Snapshot/journal stay consistent and `db:check` proves it |

## Resume

1. Start at `C:\Workspace\noname` (currently `main` @ `a756888c` + this uncommitted slice).
2. Lead: review diff, exclude `packages/workers/wrangler.toml` (unrelated env change), run coordinator gates, then
   apply migration `0016_documents_preview_keyset_indexes.sql` with the normal migration step (not applied here).
3. If this slice is extended: (a) convert `ContentEntryAdmin`/`DocumentFolderField` off `fetchAllScopeCollections`
   to a cursor-paged/searchable folder picker and delete the loop; (b) add the audience bindings layout pager; (c)
   decide the reconcile summary + paged diff endpoints from item 5. Then rerun focused tests + all package
   typechecks.
