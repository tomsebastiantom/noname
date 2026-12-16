# impl-routes-layouts-ux — L6/L12 Routes + Layouts admin slice

**State:** implemented, typechecked, focused tests green; **uncommitted by instruction** (no commit/push)
**Branch / SHA:** shared main working tree; started from `e4e0de00`, lead later committed unrelated `bc475f5b` while this slice stayed uncommitted alongside content-UX/analytics work.
**Owner / scope:** Routes + Layouts admin API/client/workspace.

## Done

- **Contracts:** replaced bare array responses for `GET /api/documents/routes` and `GET /api/documents/layout` with standard `{items,nextCursor}` cursor pages; added strict query schemas (`q`, `status`, `layoutRef` for routes; `q`, `status`, `segment`, `templateName` for layouts), effective limit 50/max 200 constants, `RouteDto`/page/query types; exported them from `@noname/contracts`.
- **Routes server:** `RouteService.listRoutes` now takes a normalised filter + validated `{limit, position}` and returns `CursorPage<RouteDTO>` via the shared AES cursor codec, `pageFromRows`, kind `documents.routes.list`, and `[updatedAtMicros,id]` position. HTTP `GET /api/documents/routes` parses contract query + shared `parsePageRequest`, validates cursor shape and maps `DomainError` to named 400s (`INVALID_PAGE_LIMIT`, `INVALID_CURSOR`). Postgres `listRouteRows` uses `updated_at DESC, id DESC` keyset with ILIKE over path/layout/content and status/layout filters. `updatedAt` was already present on `platformDocumentDtoSchema`; contract tests now pin it/page.
- **Layouts server:** `LayoutService.list` now standard cursor page ordered `key ASC, id ASC` with `[templateName,id]` position, kind `documents.layouts.list`, q/status/segment/templateName filters. Added `LayoutListStore.listLayoutRows` to the storage partition, Postgres keyset query, and `LayoutListStore` ledger/partition coverage. Layout defaults seeding (`ensureLayoutDefaults`) walks standard pages instead of calling an array list.
- **Migration:** `packages/server/drizzle/0011_route_layout_list_indexes.sql` + journal idx 11 + `meta/0011_snapshot.json`; partial indexes for route `(org,updated_at,id)`, status/layout variants, and layout `(org,key,id)`, status/segment variants. **Not applied.**
- **Routes workspace UI:** rewrote `PageEntryAdmin` as full-width Routes list + dedicated new/edit route editor (`/admin/pages`, `/admin/pages/new`, `/admin/pages/:id`). List columns Path, Locale, Layout, Content, Status, Updated; search path/layout/content; status + layout filters; shared `CursorPager` with Previous/Next, cursor reset on query change, loading/empty/no-match/error + retry. Rows open the editor. Editor validates/normalises path and locale client-side, uses Layout `<select>` from paged layout options and Content `<select>` from the admin content entries page plus current-content resolution; shows current layout/content names; clear-content control; no raw key/id inputs; no URL-tree/page-target navigation. `/admin/pages/tree` spec now renders the same Routes workspace (old PageTreeAdmin component left registered but no default spec routes to it).
- **Layouts workspace UI:** rewrote `LayoutEntryAdmin` list as full-width (removed narrow `max-w-2xl` card/header duplicate) with Template, Segment, Status, Content (ref or None), Updated; search template/content, status + segment server filters; shared `CursorPager` Previous/Next + loading/empty/no-match/error. Detail is full-width (removed narrow cap/duplicate card header); raw JSON authoring remains.
- **Client wire:** `data/routing-entries.ts` has `routeListPageUrl`, `parseRouteListPage`, `listRoutesPage`, `RouteListQuery`, normalisation/locale validation, `/admin/pages/new` handling; `documents/layout-entries.ts` has `layoutListPageUrl`, `parseLayoutListPage`, `listLayoutsPage`, `listLayoutOptions`/`listAllLayouts`, and `getLayoutForTemplate` now resolves draft→published→any via paged `templateName+segment+status+limit=1` queries. Removed the old array `listLayouts` and updated `editor/layout-entries.ts` exports and `core/actions/audiences.ts` to options from the paged API.
- **Labels/specs/catalog:** nav says Routes; admin Pages spec title is Routes; layout/admin titles & descriptions de-jargoned; added route/layout list/editor/pager labels to `layout-defaults` and catalog component prop schemas; removed old URL-tree/raw-ref label keys from `pageEntryAdminLabels`.
- **All list consumers updated for the page shape:** seeding platform/commerce layout upsert (`listPage` option in `upsertPublished`) + route lookups `.items`; keto-tuples layout/routes collection; eval actions/manifest/routes/route-hashes layout reads + mocks. No bare-array consumer remains for these endpoints.

## Decisions

| Date | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-16 | Routes list order | path asc (old in-memory), updatedAt desc + id tie | `updated_at DESC, id DESC` with microsecond cursor `[updatedAtMicros, id]` | Matches Content entries/admin keyset precedent (RFC §4) and Updated is the operator's default order; path is JSONB. Forward partial index carries the order. | Revert list query/index/constants; no data migration. |
| 2026-12-16 | Layouts list order/filter | old client dedupe/sort; server key/name asc + id tie, filters q/status/segment/templateName | `key ASC, id ASC`, keyset `[key,id]`, dedicated `listLayoutRows` store method | RFC total order; template name is the operator identity; templateName filter keeps detail lookup exact. | Revert contract/service/index; no data migration. |
| 2026-12-16 | Detail layout lookup | read all rows then find; dedicated new endpoint | paged list with `templateName+segment+status+limit=1` draft→published→any | One list contract, deterministic even with many versions; no extra API surface. | Revert client helper. |
| 2026-12-16 | Editor selectors | raw ref text inputs; looping all pages to filter/sort | Layout selector from paged layout options; content selector from one admin content page + current content lookup | No raw internal ids/keys as fields; uses existing content admin API; only option gathering walks pages, never admin list filtering. | Revert UI component; server unchanged. |
| 2026-12-16 | Seeding/defaults consumers | keep array list; new unbounded list method | walk standard cursor pages internally (`ensureLayoutDefaults`, selector options) | Preserves one paged API shape; no compatibility array mode. | Revert helper/caller. |

## Gates / evidence (individual focused commands; no full suite/build/browser/DB run)

- `pnpm exec vitest run packages/server/src/domains/documents/services/routes.service.test.ts packages/server/src/domains/documents/http/routes/routes.test.ts packages/server/src/domains/documents/services/layouts.service.test.ts packages/server/src/domains/documents/services/layout-defaults.test.ts` — initially 37/38 (tamper test expected `malformed`), fixed tamper test; reran `routes.test.ts` → 6/6.
- Later combined run added `postgres.partition.test.ts` + `migration-journal.test.ts`: 46/47; only failure was concurrent asset lane's stale count (`AssetDocumentStore` 1→2); updated count and reran partition alone → 5/5. Route 13, routes HTTP 6, layouts service 10, layout-defaults 9, migration journal 4 all passed.
- `pnpm exec vitest run packages/contracts/src/documents.test.ts packages/client/src/data/routing-entries.test.ts` → 20/20.
- `pnpm exec vitest run packages/seeding/src/upsert-published.test.ts` → 10/10.
- `pnpm exec vitest run packages/eval/src/checks/actions.test.ts packages/eval/src/checks/routes.test.ts packages/eval/src/checks/vocabulary.test.ts packages/eval/src/registry.test.ts` → 36/36.
- `pnpm exec vitest run packages/layout-defaults/src/validate-spec.test.ts packages/catalog/src/capabilities.completeness.test.ts` → 10/10.
- `pnpm --filter @noname/server typecheck` → exit 0 (after fixing `documents.updated_at` column key and ports import path; earlier residual errors from concurrent content/schedule work resolved in tree).
- `pnpm --filter @noname/client typecheck` → exit 0 (after spreading readonly pager items for DataTable).
- `pnpm --filter @noname/contracts --filter @noname/catalog --filter @noname/layout-defaults --filter @noname/seeding --filter @noname/eval typecheck` → exit 0.
- `git diff --check` over touched files → clean.
- No commit/push/stack/browser/full suite/production build/DB reset/migration applied.

## Residual / notes for integrator

- Layout list HTTP handler has service+contract+typecheck coverage, but no dedicated HTTP route test of its 400/cursor path (Routes HTTP has all cursor/wrong-filter/tamper/limit tests).
- q searches use bounded ILIKE (route path/layout/content JSONB; layout key/contentRef). Ordering/filter keyset indexes are in 0011; no trigram/GIN search index was added for q.
- Content picker loads the first 200 cross-type admin entries plus resolves the current referenced entry (and clears); no in-picker server search UI.
- Old `PageTreeAdmin` component/catalog entry remain in code for compatibility but no default spec points at it; removal can be a follow-up cleanup.
- Concurrent lanes left `docs/progress/impl-content-ux.md`, analytics/schedules files and other untracked work in the shared tree; none were touched beyond required consumer updates listed above.

## Resume

> Start from current shared working tree (our changes uncommitted on top of `bc475f5b`). If another writer changed contracts/client/catalog concurrently, re-run the focused route/layout tests and typechecks above before committing this slice. Next integration step: review diff, then coordinator commit/push; apply migration 0011 with the batch reset, and run live Routes/Layouts browser walk when merged.
