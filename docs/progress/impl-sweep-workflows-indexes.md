# impl-sweep-workflows-indexes — workflow management lists + migration 0013

**State:** coherent slice implemented, focused-verified, uncommitted in shared `main` worktree (other lanes also dirty)
**Branch / SHA:** `main` @ `cf2a27e7` + uncommitted work (no commit/push)
**Wave:** 2 — remaining SWEEP (workflows management lists, forms/workflow indexes, legacy content search)
**Owns:** workflow definitions/token list endpoint contracts/server/client/SDK, forms/workflow list indexes, legacy content-search cleanup, this file
**Updated:** 2026-12-16T15:37:00-05:00

## Done — workflow management lists

### Definitions: `GET /api/workflows`

- **Contract** (`packages/contracts/src/workflows.ts`): replaced the unbounded `{ workflows: [...] }` shape with
  `workflowListQuerySchema` (strict `limit`/`cursor`, defaults 50/max 200) and
  `workflowListPageDtoSchema = cursorPageSchema(workflowDtoSchema)` (`{items,nextCursor}`). Items keep the existing
  detail shape including every version newest first. The route table now declares `query` + page `response`.
- **Server port/store** (`workflows/ports.ts`, `memory-store.ts`, `store.ts`): added
  `listWorkflowPage(orgId, {limit, position})` returning at most `limit + 1` rows ordered
  `updatedAt DESC, id DESC`; cursor position is self-contained `[updatedAtMicros, id]`. Postgres uses a row-value
  keyset predicate and exact epoch-microsecond extract; memory store mirrors the comparator/keyset and accepts an
  optional clock for tie tests. Existing internal `listWorkflows` remains for validators/seed helpers.
- **Service/server** (`service.ts`, `http/api.ts`, `http/projection.ts`): added `listWorkflowPage` with bound
  kind `workflows.list`, fingerprint over the fixed sort, strict position validation, lazy shared env codec only
  when a cursor is supplied, and hydration of all versions. Route parses the strict contract query, returns
  `INVALID_PAGE_LIMIT`/`INVALID_CURSOR` and rejects legacy `offset`/wrong-kind/wrong-query cursors. `projectWorkflowList`
  replaces the old array helper. `GET /api/workflows/validate` still uses internal `listWorkflows` (unchanged).
- **Client** (`client/core/workflows/wire.ts`, `actions/workflows.ts`, `admin-state.ts`,
  `WorkflowsAdmin.tsx`, `WorkflowEditorAdmin.tsx`, `RunHistory.tsx`, catalog action schema, seeding profile):
  `loadWorkflows({limit,cursor})` builds/parses a standard page; admin list stores `listNextCursor`/`listCursors`
  and renders Previous/Next through the shared cursor history; refresh resets to page 1. The editor passes the
  current workflow into RunHistory even if it is not on the loaded page. RunHistory reads a missing run workflow
  by id (single detail read, never a page-walk) for filter/definition lookup. The platform seeder follows the
  page continuation until `nextCursor` is null to find its own `seedKey`. Catalog action params now accept
  workflow list cursors and the run action no longer exposes `offset`.

### Tokens: `GET /api/workflows/tokens`

- **Contract**: replaced `{ tokens: [...] }` with `workflowTokenListQuerySchema` +
  `workflowTokenListPageDtoSchema` (strict `{items,nextCursor}`), route table query/response updated.
- **Store** (`workflows/token-store.ts`, `documents/adapters/postgres.ts`): removed the 200-row
  `WORKFLOW_TOKEN_LIST_LIMIT` truncation and in-memory sort. `listWorkflowTokenRows` does the keyset query
  `createdAt DESC (data->>'createdAt'), key DESC`, returning `limit + 1`; the store wrapper skips unreadable rows
  without letting them consume page slots (continues after the last raw row until the page is full or exhausted).
  Memory store mirrors the same order/keyset. `WorkflowTokenDocumentStore` now requires this store-side list read.
- **Service/route** (`token-service.ts`, `http/api.ts`): paged `list(orgId,page)` with bound kind
  `workflows.tokens`, fixed-sort fingerprint, position tuple assertion, self-contained cursor built from the last
  valid returned row. Route exposes the same summary projection (never the credential) and strict page errors.
  Added injectable codec to the token service; first/final pages do not resolve cursor keys.
- **SDK**: regenerated `packages/contracts/src/workflows-sdk/generated.ts`; `workflows` and `tokens` operation
  inputs now accept the generated query types. Drift test and `--check` are green.

## Done — Drizzle migration 0013 (not applied)

- Added schema declarations:
  - `documents_forms_admin_updated_id_idx` on `documents (org_id, updated_at DESC, id DESC) WHERE type='form' AND status <> 'archived'`
    (`packages/server/src/domains/documents/schema.ts`).
  - `documents_workflow_tokens_admin_list_idx` on
    `documents (org_id, (data->>'createdAt') DESC NULLS LAST, key DESC) WHERE type='workflow_token'` (same file).
  - `workflows_org_updated_id_idx` on `workflows (org_id, updated_at DESC, id DESC)`
    (`packages/server/src/domains/workflows/schema.ts`).
- Generated `packages/server/drizzle/0013_forms_workflows_management_indexes.sql`,
  `packages/server/drizzle/meta/0013_snapshot.json`, and journal entry `idx: 13` from latest committed `0012`
  (checked before generation, shared tree had no other schema.ts index changes). No DB apply/migrate/reset.
- Added/extended index-name assertions in `documents/schema-indexes.test.ts` and new
  `workflows/schema-indexes.test.ts`.

## Done — legacy content search cleanup

- Removed the unused HTTP `GET /api/documents/:type/search` route handler
  (`packages/server/src/domains/documents/http/routes/content.ts`) and its `contentRouteTable.search` contract entry
  (`packages/contracts/src/documents.ts`). It had no client caller; internal `content.search` service method is
  retained for agent read tools (`packages/server/src/domains/agent/mastra/tools/agents/read-tools.ts`).
- Kept `GET /api/documents/:type` (offset array) because clients still depend on it. Exact dependencies verified in
  the tree: `packages/client/src/documents/content-entries.ts` (`listEntries`) serves
  `core/actions/content.ts`, `content-assets.ts`, `admin/components/content/content-entry-editor.tsx`;
  `packages/client/src/editor/editor-prefs-api.ts` uses it for `editor_prefs`; and
  `packages/client/src/auth/auth-settings.ts` uses it for `auth_provider`. Alternative before deletion: move those
  callers to the searchable admin content list or dedicated bounded single-row reads; do not half-migrate.

## Decisions

| Date | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-16 | Workflow list order/keyset | keep `updatedAt` only vs composite | `updatedAt DESC, id DESC`, exact microsecond self-contained cursor + `workflows_org_updated_id_idx` | AIP-158/Postgres keyset total order; preserves Postgres's existing order and handles ties | pre-release replacement |
| 2026-12-16 | Workflow list item shape | slim rows vs existing detail `WorkflowDto` | keep all versions per item via existing hydration | retains detail/workflow semantics and avoids a second read to open a row; contract item type unchanged | n/a |
| 2026-12-16 | Token list keyset | keep 200 cap + in-memory sort vs store keyset | store-side `data->>'createdAt' DESC, key DESC`, expression partial index, cursor from returned createdAt + token id | no hidden truncation; memory/Postgres parity on displayed createdAt; AIP-158 | bump cursor kind |
| 2026-12-16 | Unreadable token rows on a page | let them consume slots vs refill | continue raw keyset until `limit+1` readable rows or exhausted | preserves fail-closed skip without hiding later valid rows | n/a |
| 2026-12-16 | Old content search route | keep unused HTTP route vs remove | remove HTTP route + contract entry, keep service `content.search` | no caller; internal agent tool still uses service | re-add route/table entry if a caller appears |
| 2026-12-16 | Old content list route | migrate callers now vs retain | retain until all five caller groups move together | auth/editor prefs are not content entries; half-migration would break them | n/a |

## Gates actually run

| Gate | Command | Exit | Counts |
|---|---|---|---|
| Focused tests initial | `pnpm exec vitest run packages/contracts/src/workflows.test.ts packages/contracts/src/documents.test.ts packages/contracts/src/workflows-sdk/index.test.ts packages/server/src/domains/workflows/list-pagination.test.ts packages/server/src/domains/workflows/token-service.test.ts packages/server/src/domains/workflows/http/api.test.ts packages/server/src/domains/workflows/http/api-token.test.ts packages/server/src/domains/workflows/http/api-contract.test.ts packages/server/src/domains/workflows/http/governance.test.ts packages/server/src/domains/workflows/http/projection.test.ts packages/server/src/domains/workflows/sdk-drift.test.ts packages/server/src/domains/workflows/service.test.ts packages/server/src/domains/workflows/store.test.ts packages/server/src/domains/workflows/schema-indexes.test.ts packages/server/src/domains/documents/schema-indexes.test.ts packages/server/src/migration-journal.test.ts packages/client/src/core/workflows/wire.test.ts packages/client/src/core/actions/workflows.test.ts packages/client/src/admin/components/workflows/RunHistory.test.tsx --config vitest.config.ts` | 1 | 19 files: 17 passed / 2 failed; 212 passed / 4 failed. Failures were our new fixture (reserved step id `end`) and governance list needing no codec on a cursorless first page. Fixed both. |
| Focused tests rerun after route fixes | `pnpm exec vitest run packages/server/src/domains/workflows/list-pagination.test.ts packages/server/src/domains/workflows/http/governance.test.ts packages/server/src/domains/workflows/http/api.test.ts packages/server/src/domains/workflows/http/api-token.test.ts packages/server/src/domains/workflows/http/api-contract.test.ts --config vitest.config.ts` | 1 | 5 files: 4 passed / 1 failed; 71 passed / 3 failed. Only list-pagination still failed because the service ignored the injected cursor codec; fixed `listWorkflowPage` to use `deps.cursorCodec`. |
| Focused list-pagination rerun | `pnpm exec vitest run packages/server/src/domains/workflows/list-pagination.test.ts --config vitest.config.ts` | 0 | 1 file, 4 passed (tie walk at limit 1, head insert + changed limit, deleted boundary cursor, malformed position) |
| Scoped typechecks | `pnpm --filter @noname/contracts typecheck`, `@noname/server`, `@noname/client`, `@noname/catalog`, `@noname/seeding` (sequential) | contracts 0, server 0, client 0, catalog 0, seeding 1 | Seeding failed only TS7022 on implicit `query`/`data`; added explicit annotations. |
| Seeding typecheck rerun | `pnpm --filter @noname/seeding typecheck` | 0 | clean |
| Drizzle snapshot check | `pnpm --filter @noname/server db:check` | 0 | `Everything's fine` |
| SDK freshness | `pnpm generate:workflow-sdk --check` | 0 | up to date (byte-exact) |
| Diff whitespace | `git diff --check` | 0 | clean |

No single all-19-file rerun happened after the final service codec fix; the queued failures were isolated and each was rerun green, while all other files had already passed after their last edits. No full suite, build, DB apply/reset, stack, browser, commit or push was run. Heavy budget: three scoped vitest invocations plus scoped typechecks (lead asked to timebox and report).

## Residual / explicit limits

- **Live acceptance not run:** no stack/browser walk for workflow list Next/Previous, no migration apply, no scale
  EXPLAIN/query-plan evidence (DB apply/browser/full gates are coordinator-owned and were forbidden).
- **Workflows admin client-side search/status filters** still filter only the currently loaded server page; there is
  no workflow list `q`/status API filter in this slice. With cursor paging this is explicit page-local filtering, not
  a claim of whole-tenant search. Server-side workflow filters would be a separate indexed API slice.
- **RunHistory workflow filter options** come from the loaded workflow page plus the single workflow read for the
  open run; Previous/Next for definitions are now the only way to reach older workflows in the selector. No
  page-walk in the client.
- **Token management UI** does not exist; typed client helper `loadWorkflowTokens` and SDK method are available.
- **Legacy list route** existing dependency/alternative is recorded above; not removed.
- `0013` is not applied and `0012` remains the last applied-era migration; coordinator must run migration/seed gates.

## Resume here

> Start from `main @ cf2a27e7` plus this lane's uncommitted files in the shared worktree (other lanes also have
> dirty agent/evidence/webhooks files; do not stage them in this lane's commit). Next: coordinator reviews/integrates
> this slice, reruns the 19 focused test files once in a clean tree, applies `0013` in the DB-enabled gate and
> EXPLAINs `documents_forms_admin_updated_id_idx`, `documents_workflow_tokens_admin_list_idx`, and
> `workflows_org_updated_id_idx`; then do the real-browser workflow definitions/tokens pagination walk. Command:
> `pnpm exec vitest run packages/server/src/domains/workflows/list-pagination.test.ts packages/server/src/domains/workflows/token-service.test.ts packages/server/src/domains/workflows/http/api.test.ts packages/server/src/domains/workflows/http/api-token.test.ts packages/server/src/domains/workflows/http/governance.test.ts packages/server/src/domains/workflows/http/api-contract.test.ts packages/server/src/domains/workflows/http/projection.test.ts packages/server/src/domains/workflows/sdk-drift.test.ts packages/server/src/domains/documents/schema-indexes.test.ts packages/server/src/domains/workflows/schema-indexes.test.ts packages/contracts/src/workflows.test.ts packages/contracts/src/workflows-sdk/index.test.ts packages/client/src/core/workflows/wire.test.ts packages/client/src/core/actions/workflows.test.ts packages/client/src/admin/components/workflows/RunHistory.test.tsx --config vitest.config.ts`.
