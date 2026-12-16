# impl-sweep-remaining — remaining pagination gaps (forms, agents, evidence, webhooks, workflows, legacy content)

**State:** forms admin list slice implemented and focused-verified; other owned domains NOT started (precise residual below)
**Branch / SHA:** `main` @ `58b938cf` + uncommitted lane changes (shared worktree; no commit/push)
**Wave:** 2 — remaining SWEEP (L5 remainder / L9)
**Owns:** forms list contracts/service/route/client consumer; agents/evidence/webhooks/workflow list + legacy content search as listed below; this file
**Updated:** 2026-12-16T15:15:00-05:00

## Done — forms GET `/api/forms` list

Converted to the shared cursor contract end to end; no legacy offset/array shape remains.

- **Contract** (`packages/contracts/src/forms.ts`): removed `formAdminRowsSchema` (array); added strict `formListQuerySchema = z.strictObject(pageQueryFields(default 50, max 200))`, `formAdminPageSchema = cursorPageSchema(formAdminRowSchema)`; `formsRouteTable.list` now declares `query` + page response. Unknown legacy params (`offset`, etc.) are 400; `limit=0` is named `INVALID_PAGE_LIMIT`.
- **Server port** (`packages/server/src/domains/forms/ports.ts`): `FormListCursorPosition = [updatedAtLiteral, id]` (exact DB microseconds, DESC/DESC); `FormListPageRequest`; `FormListRow` (internal `cursorUpdatedAt`); `FormListStore.listFormRows`; `FormsStorage = DocumentRowStore & FormListStore`; `FormsService.list(orgId, page)` returns `CursorPage<FormDTO>`.
- **Postgres store** (`packages/server/src/domains/documents/adapters/postgres.ts`): new `listFormRows` — `documents` rows `type='form' AND status <> 'archived'`, `ORDER BY updated_at DESC, id DESC`, keyset `(updated_at, id) < (position[0]::timestamp, position[1]::uuid)`, `limit+1`; selects `cursorUpdatedAt = to_char(updated_at, 'YYYY-MM-DD"T"HH24:MI:SS.US')` so the cursor is self-contained and does not re-read a boundary row. `createPostgresDocumentStorage` return type widened to `DocumentStorageWithFormList` so bootstrap passes the method through.
- **Service** (`packages/server/src/domains/forms/service.ts`): `FORM_LIST_CURSOR_KIND = "forms.list"`, `FORM_LIST_SORT = "updatedAt:desc,id:desc"`, `formListFingerprint()`, memoised `formListCursorCodec()` (lazy `cursorCodecFromEnv`), `assertFormListCursorPosition` (malformed -> `INVALID_CURSOR`), injectable `cursorCodec`; list builds the page with `pageFromRows` (lazy codec only when an extra row exists), strips `cursorUpdatedAt`, maps DTO. The old `listDocuments` + in-memory filter/sort (default 200 truncation + 200-cap hidden archive filtering) is deleted from this path.
- **Route** (`packages/server/src/domains/forms/http/routes.ts`): GET `/` parses `formListQuerySchema`, uses shared `parsePageRequest`/`parsePageQuery`, kind+fingerprint bound, `assertFormListCursorPosition`, returns `formAdminPageSchema.parse({items, nextCursor})`.
- **Client** (`packages/client/src/core/actions/forms-admin.ts`, `packages/client/src/core/admin-state.ts`, `packages/client/src/admin/components/forms/FormsAdmin.tsx`, `packages/catalog/src/admin-actions.ts`): `loadFormsAdmin` accepts `{cursor?, cursors?}`, uses `buildPageUrl` + `formAdminPageSchema` (items + nextCursor), stores `forms.listNextCursor` and `forms.listCursors` (visited stack starting `[null]`); write paths reload reset to page 1. FormsAdmin renders Previous/Next using the existing `previousPageLabel`/`nextPageLabel` labels and shared stack semantics (Next pushes server `nextCursor`; Previous pops history; disabled at ends). Catalog action param schema allows optional cursor/cursors.
- **Tests** (`packages/server/src/domains/forms/list-pagination.test.ts` new; updated `service.test.ts`, `settings-patch.test.ts`, `http/routes.test.ts`, `packages/client/src/core/actions/forms-admin-ai.test.ts`, `forms-admin-write.test.ts`): new test walks equal `updatedAt` ties at page size 1 (no gaps/dupes, archived excluded), continues after deleting boundary row, rejects a cursor decoded for another fingerprint, rejects malformed tuple. Route test asserts legacy `offset` refusal and named `INVALID_PAGE_LIMIT`; client fixtures updated to `{items,nextCursor}`.

## Decisions

| Date | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-16 | Forms list order/keyset | old: load all via `listDocuments` (default 200), JS-filter archived + sort `updatedAt`; option store-side **updated_at DESC, id DESC** keyset | `updatedAt DESC, id DESC`, exact microsecond literal + uuid, archived excluded in SQL | RFC §4 total order (old JS sort had no id tie-break and silently truncated at 200); AIP-158/Postgres keyset | pre-release direct replacement; bump cursor kind |
| 2026-12-16 | Cursor ownership | generic DocumentRowStore pagination vs forms-specific port | `FormListStore.listFormRows` + structural `DocumentStorageWithFormList` | avoids pollution of every DocumentRowStore fake; store owns SQL/index | internal |
| 2026-12-16 | Forms export presets | convert vs hard bound | **exempt (hard bounded)**: `formExportPresetListSchema = z.array(...).max(10)` and write path validates via `validateExportPresets`; list is the form's own presets only, not a growing collection | RFC §7 fixed small product bound; keep `{presets}` (not a paged collection) | n/a |

## Gates actually run

| Gate | Command | Exit | Counts |
|---|---|---|---|
| Focused tests (first run) | `pnpm exec vitest run packages/contracts/src/forms.test.ts packages/server/src/domains/forms/list-pagination.test.ts packages/server/src/domains/forms/service.test.ts packages/server/src/domains/forms/settings-patch.test.ts packages/server/src/domains/forms/http/routes.test.ts packages/client/src/core/actions/forms-admin-write.test.ts packages/client/src/core/actions/forms-admin-ai.test.ts --config vitest.config.ts` | 1 | 1 file failed / 140 of 141 passed; failure was the new test's wrong-fingerprint fixture ("x..." was not 64 hex chars -> TypeError not InvalidCursorError). Fixed fixture to flip a valid hex char. |
| Focused test rerun | `pnpm exec vitest run packages/server/src/domains/forms/list-pagination.test.ts --config vitest.config.ts` | 0 | 1 file, 4 tests passed |
| Contracts typecheck | `pnpm --filter @noname/contracts typecheck` | 0 | clean |
| Server typecheck | `pnpm --filter @noname/server typecheck` | 0 | clean after fixing `documents.updatedAt` -> `documents.updated_at` |
| Client typecheck | `pnpm --filter @noname/client typecheck` | 0 | clean |
| Catalog typecheck | `pnpm --filter @noname/catalog typecheck` | 0 | clean |

No full suite, build, DB apply/reset, stack, browser, commit or push was run. Heavy budget: three scoped vitest invocations (initial 7-file run + one failed-file rerun) and scoped typechecks.

## Index DDL needed (NOT applied; no journal edit)

```sql
CREATE INDEX IF NOT EXISTS documents_forms_admin_updated_id_idx
  ON documents (org_id, updated_at DESC, id DESC)
  WHERE type = 'form' AND status <> 'archived';
```

The existing `documents` indexes cover routes/layouts/content admin; a form-list-specific partial index above matches the new keyset/order. Coordinate with the migration lane.

## Residual (not edited by this lane)

All below are **still unconverted** at this handoff (no partial edits landed):

1. **Agents** — `GET /api/agents/tasks` (route reads `status`, `type`, `layoutDocumentId`, `limit` manually, caps 100; store `list` returns ascending by `created_at` with no id tie-break when no limit, and `descr,limit(N)` reversed when limit; no cursor); `GET /api/agents/drafts` (default 100 newest by `createdAt`, no cursor/id tie-break); `GET /api/agents/registry` (unbounded `registryStorage.list(orgId)` + owner filter in JS for non-admin); `GET /api/agents/tasks/:id/tool-approvals` (unbounded `listToolApprovals`, newest `createdAt` no id tie-break). Client consumers in `packages/client/src/auth/agents.ts` (`fetchAgentTasks`, `fetchAgentTasksForLayout`, `fetchAgentDrafts`, `fetchRegisteredAgents`, `fetchToolApprovals`) and `core/actions/agent-review.ts` / `agents.ts` + Agent components must move together.
2. **Evidence/audit** — `GET /api/evidence/records` (limit only, default 50/MAX 100, no cursor; permission filtering after the SQL read in JS), `GET /api/evidence/audit` (no limit/cursor in route; store hard-caps 100; `filterVisibleAudit` post-filter in JS), `GET /platform/audit` (`platform-audit.ts` returns `{count, events}` with `limit` only + NDJSON export; no cursor). Needs keyset order + permission-aware query (or explicit denial), contracts, platform/tenant consumers/tests.
3. **Webhooks** — `GET /api/webhooks/subscriptions` (store `ORDER BY created_at DESC LIMIT 200`, no id tie-break, unbounded logical list), `GET /api/webhooks/outbound/deliveries` (`limit` number parsed without validation, store default 50 capped 200, order `created_at DESC` only). Client consumers `packages/client/src/auth/webhooks-settings.ts` + `WebhookSubscriptionsAdmin.tsx` + actions; contracts `packages/contracts/src/webhooks.ts`.
4. **Workflows** — `GET /api/workflows` (unbounded `service.listWorkflows`, postgres `updated_at DESC, id DESC`, memory `updatedAt` only with no id tie-break); `GET /api/workflows/tokens` (no limit/cursor, `WorkflowTokenStore.list` hard-capped at 200 newest `createdAt` without id tie-break; comment says add `offset` in future — must become shared cursor). Client `loadWorkflows` + `core/actions/workflows.ts` + `WorkflowsAdmin.tsx` consume `{workflows: [...]}`; route table/SDK generation must update together. (`GET /api/workflows/validate` uses `listWorkflows` for existence check only — internal, can keep reading internal method if pagination exposes a separate page method.)
5. **Legacy content endpoints** — `GET /api/documents/:type` offset list is **still used** by client `packages/client/src/documents/content-entries.ts` (`listEntries`) and its consumers: `packages/client/src/core/actions/content.ts`, `content-assets.ts`, `admin/components/content/content-entry-editor.tsx`, plus `packages/client/src/editor/editor-prefs-api.ts` (`editor_prefs` type) and `packages/client/src/auth/auth-settings.ts` (`auth_provider` type). Do not delete until those are migrated to the searchable admin content page/other bounded reads.
   `GET /api/documents/:type/search` has **no client caller** (only `contracts/src/documents.ts` route table + `packages/server/src/domains/documents/http/routes/content.ts` + service method); the HTTP route and its `contentRouteTable.search` entry can be removed. `content.search` service is still used internally by `packages/server/src/domains/agent/mastra/tools/agents/read-tools.ts` — keep the method if removing only the HTTP route.
6. **Other audits not started:** none of the owned domains besides forms list were edited.

## Resume here

> Start from `main @ 58b938cf` plus this uncommitted forms-list slice (or its integrated commit). Read RFC-API-PAGINATION §§3–5. Highest-value next: webhooks subscriptions/outbound deliveries (two routes, one store, one client admin) then evidence records/audit, then agents tasks/drafts/registry/tool-approvals (biggest client surface), then workflow definitions/tokens. Use the forms list slice as the template (`FormListStore`/`listFormRows` + `pageFromRows` + lazy codec + client pager stack); add the index DDL to the migration lane's forward migration. Run focused vitest for each domain (`pnpm exec vitest run <files> --config vitest.config.ts`), then `pnpm --filter @noname/server typecheck` / client / catalog as each lands. Do not commit/push or run stack/browser/full suite from this lane.
