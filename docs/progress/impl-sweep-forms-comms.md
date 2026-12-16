# sweep-forms-comms — SWEEP group A (forms + notifications pagination)

**State:** implemented in shared worktree; focused tests green; server typecheck exit 0; migration 0008 generated; NOT formatted/other-package-typechecked/committed (timeboxed)
**Branch / SHA:** `main` @ `75d78c45` (+ lead `610e2088` progress commit, + localization lane uncommitted edits)
**Wave:** 2 — L5
**Owns:** contracts forms/notifications (+tests), server forms/notifications domains, client forms admin + notifications components/actions, catalog/layout label additions, this file. **Not touched:** documents/content, workflow, runtime/commerce, analytics, shared pagination modules, drizzle journal/migrations.
**Updated:** 2026-12-16T13:16:00-05:00

## Done

### Contracts (`packages/contracts`)
- `forms.ts`: `formSubmissionPageSchema` = `cursorPageSchema(formSubmissionRowSchema).extend({ counts, retention, definitions })`; removed `nextBefore`. Added `formSubmissionListQuerySchema` = strict `{status,q,after,before,tag,...pageQueryFields(default 50,max 200)}`; `before` remains the operator's date bound only. `forms.test.ts` updated + new strict/lack-of-legacy test.
- `notifications.ts`: replaced array DTO schemas with cursor pages: `notificationInboxPageSchema`, `notificationDeliveriesPageSchema`, `notificationContactsPageSchema`, `notificationScheduledPageSchema`; route table responses point at them. `index.ts` exports renamed (NOTE: localization lane also edits this file).
- API names: standard `limit`+opaque `cursor` → `{items,nextCursor}`; no offset/nextBefore/nextOffset/total in converted pages.

### Forms server
- `forms/ports.ts`: `SubmissionListFilters` no longer has `limit`; `before` is date filter only. Added `SubmissionCursorPosition = [createdAtLiteral, id]`, `SubmissionListPageRequest`, `SubmissionListRow` (internal `cursorCreatedAt`); repository `list(orgId, filters, page)` returns `limit+1` rows.
- `forms/adapters/postgres.ts`: composite keyset `(created_at, id) < (position[0]::timestamp, position[1]::uuid)` with `ORDER BY created_at DESC, id DESC`, `limit+1`; exact microsecond cursor literal from `to_char(created_at, 'YYYY-MM-DD"T"HH24:MI:SS.US')`; internal cursor stripped to DTO.
- `forms/submissions.service.ts`: list now takes typed page request; exports `FORM_SUBMISSION_LIST_CURSOR_KIND="forms.submissions"`, `FORM_SUBMISSION_LIST_SORT`, `formSubmissionListFingerprint(filters)`, `formSubmissionCursorCodec()`, `assertFormSubmissionCursorPosition()`; lazy env codec via `cursorCodecFromEnv`, or deps-injected `cursorCodec`; `pageFromRows` only when extra row exists (final pages do not need keys); counts/retention/definitions remain whole-form extras. `definitions`/retention logic uses returned items.
- `forms/http/routes.ts`: `GET /:formId/submissions` parses strict query (legacy `offset`/`nextBefore` are 400), named `INVALID_PAGE_LIMIT`/`INVALID_CURSOR` via shared parser, validates typed position, calls `submissions.list(orgId, filter, {limit, position})`. `createFormsRoutes(...,{cursorCodec})` injectable; codec resolved lazily only when a cursor is present.
- `forms/test-submissions.ts`: memory adapter mirrors composite DESC ordering/keyset/limit+1; `test-submissions` service tests updated to fixed-key codec; `submissions.service.test.ts` has new size-1 equal-timestamp walk (4 rows, no gaps/dupes). Postgres adapter test adds keyset SQL assertion.
- Other forms test callers updated for the required page request (`export-presets`, `logic`, `payments`, `submissions.retention`, `submissions.tags`, `routes`); routes test adds invalid limit/legacy 400 assertions.

### Notifications server
- New `notifications/pagination.ts`: per-collection kinds/fingerprints + `assertNotificationCursorPosition` + memoised env codec.
  - kinds: `notifications.deliveries`, `notifications.inbox`, `notifications.contacts`, `notifications.scheduled`.
  - order: deliveries/inbox/contacts `createdAt DESC, id DESC`; scheduled `deliverAt ASC, id ASC`.
- `notifications/ports.ts`: `ListDeliveriesQuery`/`ListInboxQuery` lose limit/offset; service methods now take query + `NotificationListPageRequest` and return `CursorPage<T>`: `listDeliveries`, `listInbox`, `listContacts`, `listScheduled`; `NotificationsStore.listScheduled(orgId, page)`.
- `adapters/postgres.ts`: deliveries/inbox composite keyset and exact microsecond cursor, limit+1; `CommsDeliveryListRow`/`CommsInboxItemListRow` internal cursor. `adapters/postgres-contacts.ts`: contacts composite keyset, limit+1, internal cursor. `scheduled.ts`: scheduled `(deliver_at, id) > (...)` ASC, limit+1, `ScheduledListRow.cursorDeliverAt`. `adapters/postgres-store.ts` + `message/notify.ts` SchedulePort updated.
- `delivery/records.ts`: service builds delivery page via `pageFromRows`, strips internal cursor, fetches events for the returned page only; `inbox-projection.ts` builds inbox page; `people/service.ts` builds contacts page (existing per-row consent/suppression reads retained); `service.ts` builds scheduled page + threads `cursorCodec`; `index.ts` threads codec to service/routes and schedule page.
- `http/api.ts`: strict query schemas with shared page fields; `parseListQuery` maps invalid limit/cursor to shared named 400s, legacy fields (offset/nextOffset/etc.) → 400; codec resolved only when cursor supplied (`pageForRoute`); injectable `{cursorCodec}` on `createNotificationsRoutes`.
- `composition/admin-overview.ts`: inbox uses `{items}` from page with `{unreadOnly:{}, page:{limit:INBOX_LIMIT,position:null}}`; scheduled asks page `{limit:5,position:null}` and uses `.items` then existing sort/slice. Tests fixtures updated.
- Focused test fixtures updated: `http/api-routes.test.ts`, `inbox-projection.test.ts`, `gate.test.ts` (listContacts rows), `scheduled.integration.test.ts` page arg, `admin-overview.test.ts`.

### Client
- `auth/notifications-settings.ts`: `loadCommsDeliveries`, `loadScheduledSends`, `loadCommsInbox`, `loadCommsContacts` now use `buildPageUrl` + strict route page schemas and return `CursorPage` types (`CommsDeliveriesPage`, `CommsInboxPage`, `CommsContactsPage`, `NotificationScheduledPage`); no old limit/offset news fields.
- `core/actions/integrations.ts` and `core/actions/notifications.ts`: store typed pages in existing `loaded` state; accept `cursor`/`limit`; error path keeps prior page (except account-not-logged-in initial state); mark-read/withdraw/delete reload same cursor.
- `CommsDeliveriesAdmin.tsx`, `CommsContactsAdmin.tsx`, `CommsInboxPanel.tsx` (serves admin + account inbox): render page items, Next uses `page.nextCursor`, Previous replays saved cursor history (local stack), filter/unread changes reset history and load first page, refresh reloads current cursor, mutation reloads preserve cursor. Added required `previousPageLabel`/`nextPageLabel` props.
- `FormsAdmin.tsx`: submissions view maintains cursor stack, Next/Previous buttons, filters reset history; bulk/retention/archive reload same cursor via `currentPageFilter`; action `loadFormSubmissionsAdmin` now forwards `tag` (was dropped) and cursor/limit; `loadSubmissions` error no longer replaces current page with an empty fallback. `submission-filter.ts` keeps opaque `cursor` separate from `before`; tests updated. `forms-admin-write.test.ts` fixture now `nextCursor`.
- Labels/catalog: added `previousPageLabel`/`nextPageLabel` to `layout-defaults/src/labels.ts` (`integrationsCommsDeliveriesLabels`, `integrationsCommsContactsLabels`, `integrationsCommsInboxLabels` which feeds account labels, `formsAdminLabels`), `catalog/src/admin-components.ts` (3 comms admin schemas + FormsAdmin), `catalog/src/core.ts` (AccountNotificationsInbox); catalog action params updated (`loadCommsDeliveries`, `loadCommsContacts`, `loadCommsInbox`, `loadFormSubmissionsAdmin` add cursor/limit and form filters).

## Tests actually run

Command:
`pnpm exec vitest run packages/contracts/src/forms.test.ts packages/server/src/domains/forms/submissions.service.test.ts packages/server/src/domains/forms/adapters/postgres.test.ts packages/server/src/domains/forms/http/routes.test.ts packages/server/src/domains/notifications/http/api-routes.test.ts packages/server/src/domains/notifications/inbox-projection.test.ts packages/server/src/domains/notifications/adapters/postgres-store.test.ts packages/server/src/composition/admin-overview.test.ts packages/client/src/core/components/forms/submission-filter.test.ts packages/client/src/core/actions/forms-admin-write.test.ts --config vitest.config.ts`

- First run: 2 files failed / 9 failed of 156 — route handlers resolved env codec eagerly on first pages (forms + notifications). Fixed by resolving codec only when cursor supplied.
- Final run: **10 files passed, 156 tests passed** (exit 0, ~10s). Includes forms service size-1 equal-timestamp walk, forms composite keyset SQL test, routes invalid limit/legacy 400s, notifications route contract pages/legacy params, admin-overview page-shape fixtures, client query/action tests.

### Integration follow-up (after merge)

- Fixed exact server typecheck errors:
  - `packages/server/src/domains/forms/adapters/postgres.ts`: restored the bounded constant used by `recentSubmitted` (`const MAX_LIMIT = 200;`).
  - `packages/server/src/domains/notifications/http/api.ts`: `pageForRoute` now declares/returns `NotificationListPageRequest`; the no-cursor branch returns `position: null`, and the cursor branch narrows the decoded tuple through `assertNotificationCursorPosition(...)` (no casts).
- `pnpm --filter @noname/server typecheck` → **exit 0** (clean, after the fixes above).
- Added Drizzle index declarations in `packages/server/src/domains/forms/schema.ts` and `packages/server/src/domains/notifications/schema.ts` matching the migration SQL.
- Generated migration via repo command: `pnpm --filter @noname/server db:generate --name sweep_forms_comms_keyset_indexes` → exit 0; produced `packages/server/drizzle/0008_sweep_forms_comms_keyset_indexes.sql`, `drizzle/meta/0008_snapshot.json`, appended id 8 to `drizzle/meta/_journal.json` (on top of localization's 0007). SQL contains exactly the 9 expected indexes (Drizzle renders `DESC NULLS LAST` and qualified partial predicate columns; semantically identical to the planned SQL below). No DB apply/reset.
- `pnpm exec vitest run packages/server/src/migration-journal.test.ts --config vitest.config.ts` → **1 file passed, 4 tests passed**, exit 0.

## Decisions

| Date | Decision | Options considered | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-16 | Forms keyset | createdAt-only (old tie-skip) vs composite `(createdAt,id)` with exact microsecond literal | composite DESC `[createdAtLiteral,id]` | RFC §4; fixes timestamp-tie skip; matches workflow exemplar | bump cursor format version (pre-release) |
| 2026-12-16 | Notification order | offset/createdAt-only vs composite | deliveries/inbox/contacts `createdAt DESC,id DESC`; scheduled `deliverAt ASC,id ASC` | unique total order, stable pages | tokens self-contained |
| 2026-12-16 | Timestamp precision | JS ms vs DB exact microseconds | exact `to_char(...US)` UTC literal compared as `::timestamp` row value | avoids sub-ms/equal-timestamp gaps | payload v2 |
| 2026-12-16 | Client state | arrays vs page objects | actions store `{items,nextCursor}`; components own cursor stack | direct replacement; no old fields; Next/Previous truthful | revert with API |

## Migration 0008 (generated; NOT applied)

`0007_localized_publishing` is settled in the worktree, so `packages/server/drizzle/meta/_journal.json` now has id 8 for `0008_sweep_forms_comms_keyset_indexes`; `0008_snapshot.json` and the SQL were produced by `db:generate`. The planned index set (rendered with Drizzle's `DESC NULLS LAST` and qualified WHERE columns in the generated file):

```sql
CREATE INDEX "form_submissions_form_keyset_idx" ON "form_submissions" ("org_id","form_id","created_at" DESC,"id" DESC);
CREATE INDEX "form_submissions_org_keyset_idx" ON "form_submissions" ("org_id","created_at" DESC,"id" DESC);
CREATE INDEX "form_submissions_form_status_keyset_idx" ON "form_submissions" ("org_id","form_id","status","created_at" DESC,"id" DESC);
CREATE INDEX "comms_deliveries_org_keyset_idx" ON "comms_deliveries" ("org_id","created_at" DESC,"id" DESC);
CREATE INDEX "comms_deliveries_org_status_keyset_idx" ON "comms_deliveries" ("org_id","status","created_at" DESC,"id" DESC);
CREATE INDEX "comms_inbox_org_user_keyset_idx" ON "comms_inbox_items" ("org_id","user_id","created_at" DESC,"id" DESC);
CREATE INDEX "comms_inbox_org_user_unread_keyset_idx" ON "comms_inbox_items" ("org_id","user_id","created_at" DESC,"id" DESC) WHERE "read_at" IS NULL;
CREATE INDEX "comms_contacts_org_keyset_idx" ON "comms_contacts" ("org_id","created_at" DESC,"id" DESC) WHERE "deleted_at" IS NULL;
CREATE INDEX "comms_scheduled_org_due_keyset_idx" ON "comms_scheduled" ("org_id","deliver_at" ASC,"id" ASC) WHERE "cancelled_at" IS NULL AND "processed_at" IS NULL;
```
Existing indexes (ascending, no id tie-breaker): forms `(org,form,created_at)`, `(org,created_at)`, `(org,form,status,created_at)`; deliveries `created_at`, `org_id`, `status`; inbox `(org,user)`; contacts `(org,created_at)`; scheduled `(org,created_at)` plus `deliver_at`. No query-plan/DB evidence run.

## Residual / unverified (exact)

- **Not run:** typecheck for `contracts`/`client`/`catalog`/`layout-defaults` (server typecheck is exit 0), biome/format, full suite, build, DB apply, query plans, stack, browser. Expect possible formatting/import-order/type issues in the other packages; not verified.
- **Unconverted growing Forms collection:** `GET /api/forms` still returns unbounded `FormDTO[]` — `packages/server/src/domains/forms/service.ts` (`list`), `http/routes.ts:463`, `packages/contracts/src/forms.ts` `formsRouteTable.list`/`formAdminRowsSchema`, client `packages/client/src/core/actions/forms-admin.ts` `loadForms` + `FormsAdmin` list state; needs standard cursor page+client.
- **Forms export presets** `GET /:formId/export-presets` still array (`formExportPresetListSchema`) — likely small bounded product list but not explicitly exempted; owner decide/fix.
- Notification helper storage lists `listDeviceTokens` / `listTestAllowlist` are not HTTP growing collections (no GET routes) and were not converted; observe/report/count/decision/broadcast-status endpoints remain specialized (allowed).
- No notification service-level page/tie tests were added (route + inbox projection + adapter construction covered; forms tie test added). No direct tests for client notifications components/actions or FormsAdmin pagination UI; existing pure tests updated/run.
- Migration 0008 generated but not applied; DB query-plan/index conformance outstanding. Cursor keys still required at runtime (`PAGINATION_CURSOR_KEYS`, `PAGINATION_CURSOR_ACTIVE_KEY`). Injection points: `createFormsRoutes(...,{cursorCodec})`, `createFormSubmissionsService({cursorCodec})`, `createNotificationsRoutes(service,{cursorCodec})`, `createNotificationsService({cursorCodec})`; lazy env defaults otherwise.
- Shared-file notes: localization lane has uncommitted edits in `packages/contracts/src/index.ts` (I edited notification export names there — merge carefully) and its 0007 files remain uncommitted in the same worktree; my 0008 journal entry sits above 0007. Catalog/layout-defaults label additions are shared surfaces and may need review/conflict check.
- `admin-overview.ts` changed to page shapes (tests green); its inbox query now passes `{unreadOnly:{}}` and scheduled `{limit:5,position:null}`.

## Resume / handoff

> Do not claim complete: server typecheck and focused tests/migration-journal test passed; only 0008 is generated, not applied. Next: run `pnpm --filter @noname/contracts typecheck`, `pnpm --filter @noname/client typecheck`, `pnpm --filter @noname/catalog typecheck`/layout-defaults typecheck, `pnpm exec biome check <changed owned files>`, add remaining forms list pagination + component tests; coordinator runs migration apply/full gates/DB/browser walks. No commit/push made.
