# impl-route-model — Wave 1 lane L2/MODEL (document ownership + Routes backend)

**State:** implemented and locally verified (uncommitted working tree; owner/lane rules forbid commit/push)
**Branch / SHA:** working tree based on `d756af54` (no commit)
**Wave:** 1
**Owns:** documents domain route model, contracts route types, seeding route files, client route compile/adaptation, forward migration
**Updated:** 2026-12-16T12:18:00-05:00

## Done

- Replaced overloaded routing storage with reserved platform document type **`route`**:
  - `packages/server/src/domains/documents/services/routes.service.ts` (new) — create/update/list/get/delete/resolve. Validates and canonicalizes `path` (leading slash, no trailing/duplicate slashes, rejects `?`, `#`, whitespace, backslash) and BCP-47 `locale` (`Intl.getCanonicalLocales`); `layoutRef` required, `contentRef` nullable. Auto-publishes on create/update (same availability as the old routing upsert). Row `key` is an opaque UUID so path/locale edits never rewrite identity; path+locale uniqueness is the DB index.
  - `packages/server/src/domains/documents/http/routes/routes.ts` (new) — new API family `/api/documents/routes` (list/create/get/update/delete) + `/api/documents/routes/resolve`. Registered before generic content routes; `resolve` registered before `:id`. Write permission remains `PAGE_DRAFT_WRITE` via `denyUnlessDocumentWrite`.
  - Removed `pages.service.ts`, `routing-page.ts`, `http/routes/pages.ts`, `kernel/documents/ports/pages.ts`, old route/pages tests. Event namespaces `PageEvents`/`PageTreeEvents` replaced by `RouteEvents`.
  - `packages/server/src/kernel/documents/ports/routes.ts` (new): `RouteData { path, locale, layoutRef, contentRef }`, `RouteDTO`, `ResolvedRoute`, `RouteDocumentStore.findPublishedRouteByPath`, `RouteService`. `DocumentStorage` composes `RouteDocumentStore`; partition test ledger updated.
  - `adapters/postgres.ts`: indexed `findPublishedRouteByPath(orgId, path, locale, environment="live")` query on `type='route'`, `environment`, `status='published'`, `data->>'path'`, `data->>'locale'` (no list-then-filter).
- Schema: `documents_route_path_unique` unique expression index on `(org_id, environment, (data->>'path'), (data->>'locale')) WHERE type='route' AND status <> 'archived'`. Forward migration `packages/server/drizzle/0005_naive_stark_industries.sql` + `meta/0005_snapshot.json` + journal generated via drizzle-kit. Migration also deletes pre-release reserved-name `document_types` rows, old `page_tree` rows, routing-shaped `page` rows (`jsonb_typeof(data->'layoutRef')='string'`) and their ops/versions. Authored `page` content (title/body) untouched.
- Namespace guard: `validation/document-type-rules.ts` now exports `PLATFORM_DOCUMENT_TYPES` and `RESERVED_CONTENT_TYPE_NAMES` (content, content_type, route, page_tree, tenant_settings, asset, layout, backend-logic, auth_provider, form, form_version, notification_email, redirect). `validateContentTypeName` is also called on content-type update. `page` is deliberately allowed as an authored content type.
- Storefront resolution: `edge/service.ts` uses `RouteService.resolveByUrl` (now `routes` dep, renamed from `pages`); `resolveByUrl` uses request pathname (absolute or relative URL), exact locale then tenant default locale fallback, only live + published rows. `routePathFromUrl`/`normalizeRoutePath` live in routes.service.
- Contracts: `documents.ts` removed `page`/`page_tree` platform types and `pageDtoSchema`/`pageTreeDtoSchema`/`mainTreeViewDtoSchema`/routing-page schemas/`pageRouteTable`; added `routeDataDtoSchema`, `routeDtoSchema`, `routesDtoSchema`, `resolvedRouteDtoSchema` (`routeId,path,locale,layoutRef,contentRef`, nullable contentRef) and `routeRouteTable`. `contracts/src/index.ts` export list updated (unavoidable rename).
- Seeds: platform seed creates `/` + `en-US` route; commerce seed upserts `/`, `/products/demo-sneakers`, `/collections/all`, `/search`; keto tuple collection reads `/api/documents/routes`. No `page_tree`/`routing/pages` seeding left.
- Client (minimal compile/functional adaptation, no redesign): `data/routing-entries.ts` now reads/writes route DTOs (`listRoutingPages`, `loadRoutingPage(id)`, `saveRoutingPage({id?,path,locale,layoutRef,contentRef})`, `deleteRoutingPage`, `routeIdFromPath`). `core/actions/routing.ts` updated (save now sets the returned route; tree actions removed). `PageEntryAdmin` lists routes (path/locale/layout/content/status), creates path+locale routes, edits by route id. `PageTreeAdmin` now a read-only Routes overview using `listRoutingPages`. Removed old tree state keys. `catalog/admin-actions.ts` and `admin-components.ts`, `auth/capabilities.ts` (removed `saveMainTree`), `layout-defaults/labels.ts` + `specs.ts` adapted.
- Detail/API contracts: `GET /api/documents/routes` → `RouteDto[]`; `POST /api/documents/routes` body `{path,locale?,layoutRef,contentRef?}` → 201 `RouteDto`; `GET /api/documents/routes/resolve?path=&locale=` → `{routeId,path,locale,layoutRef,contentRef}` or 404; `GET/PUT /api/documents/routes/:id`; `DELETE /api/documents/routes/:id` → `{deleted:true}`. All route rows are `type:"route"`, `data:{path,locale,layoutRef,contentRef}`.

## In flight

- Nothing being edited. Residual cleanup listed below.

## Decisions

| Date | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-16 | Route storage | keep page/page_tree; new table; reserved `route` doc in shared store | reserved `route` document | approved evaluation: one shared store, separate discriminator/owner; smallest change; matches GitHub/Stripe resource-per-record model | delete migration/code, reseed old shape (pre-release) |
| 2026-12-16 | Route identity / key | key=path+locale (needs key rewrite on edit); opaque key + unique expression index | opaque UUID key, unique expression index on canonical data | path/locale edits cannot orphan row-key uniqueness; DB is authority under races | none needed |
| 2026-12-16 | Route write status | draft workflow; immediate publish | create/update publish immediately | preserves pre-existing route availability (old upsertPage auto-published); no draft route UX in this lane | add explicit publish later |
| 2026-12-16 | Lookup | list documents + filter in memory; dedicated indexed query | `findPublishedRouteByPath` SQL filter on unique-index columns | hot path requirement; no unbounded scan | index already supports |
| 2026-12-16 | Migration cleanup | leave old rows; delete old routing rows in migration | delete old rows + reserved tenant content-type registrations | clean cutover, no dual ownership/backfill; reset/reseed allowed | restore from DB backup/reset; seeds recreate routes |

## Gates

| Gate | Command | Exit | Counts |
|---|---|---|---|
| Server typecheck | `pnpm --filter @noname/server typecheck` | 0 | clean |
| Contracts typecheck + test | `pnpm --filter @noname/contracts typecheck`; `pnpm vitest run packages/contracts/src/documents.test.ts` | 0; 0 | 13 tests passed |
| Route server tests | `pnpm vitest run packages/server/src/domains/documents/services/routes.service.test.ts packages/server/src/domains/documents/http/routes/routes.test.ts packages/server/src/domains/documents/adapters/postgres.partition.test.ts` | 0 | 3 files, 19 tests passed |
| Edge service tests | `pnpm vitest run packages/server/src/domains/edge/service.test.ts` | 0 | 18 tests passed |
| Catalog / layout-defaults / seeding typecheck | `pnpm --filter @noname/catalog typecheck`; `@noname/layout-defaults`; `@noname/seeding` | 0 each | clean |
| Drizzle migration consistency | `pnpm --filter @noname/server db:check` | 0 | "Everything's fine" |
| Client typecheck | `pnpm --filter @noname/client typecheck` | 1 | only failure `src/lib/pagination.test.ts(241,36)` — untracked file created concurrently by L1 pagination agent, not this lane; no errors in route-model files |

## Evidence

- No DB migration, stack restart, browser walk, full suite, build or commit was run (lane/coordinator budget rules).
- `git status` before handoff contains only this lane's files plus concurrently-authored L1 pagination files (`packages/client/src/lib/pagination*.ts`, `packages/contracts/src/pagination*.ts`, `packages/server/src/kernel/http/pagination*.ts`, `docs/progress/impl-pagination-foundation.md`, `lead-pagination-implementation.md`). Do not stage L1 files with this lane's commit.
- `docs/progress/impl-route-model.md` is exclusively this lane's progress file.

## Residual cleanup / risks (for coordinator / later lanes)

1. **`packages/eval` old route checks remain**: `src/route-hashes.ts`, `src/checks/routes.ts`, `src/checks/reachability.ts` and their tests (plus `src/registry.test.ts` mocks) still call `/api/documents/page_tree/main` and `/api/documents/routing/pages`. They are not product read/write paths and do not break typecheck, but live eval route/reachability checks will fail until migrated to `/api/documents/routes` (`RouteDto[]` with `{id,status,data:{path,locale,layoutRef,contentRef}}`) or replaced by the new Routes eval. No dual read/write implementation was added.
2. **Route list is not cursor-paginated yet**: `GET /api/documents/routes` returns an array (max 500 from storage), sorted in service; L6 Routes admin + L1 shared pagination should convert it to `items`+`nextCursor` with keyset index. Current list fits existing UI contract.
3. **UI is a minimal adaptation, not the Routes/Layouts redesign**: PageEntryAdmin/PageTreeAdmin still use old page-themed routes/labels/URLs `/admin/pages` and `/admin/pages/tree`; no route pickers, layout/content selectors, search/filter, or dedicated Routes workspace yet (L6/L12).
4. **Route API reads have no explicit permission check** on list/get/resolve (matches previous routing reads), writes require `PAGE_DRAFT_WRITE`. Revisit with Routes permissions in L6.
5. **Referential integrity of layoutRef/contentRef** is shape-validated only (layoutRef is a template name; contentRef `type:id`), not checked for existence/type; edges handle missing refs as before.
6. **Preview snapshot publish/promote for routes** not explicitly exercised: route rows can join snapshots through generic snapshot code; live-path uniqueness during promotion is enforced only by the new index (a preview route at a path that conflicts with a different live route could raise 409 during promote). No dedicated route preview flow exists.
7. **Old comments/docs** referencing `page_tree` remain in non-code docs and a few comments (`packages/documents/src/redirects.ts`, redirect route comments, docs). Not runtime shapes.
8. **Client typecheck red** until L1 pagination test is fixed/merged (unrelated untracked file `packages/client/src/lib/pagination.test.ts`).

## Blockers

None.

## Resume here

> Start from working tree based on `d756af54` (keep L1 untracked pagination files separate). Read `docs/2026-12-16/EVALUATION-CONTENT-SURFACES.md`, then run:
> `pnpm vitest run packages/server/src/domains/documents/services/routes.service.test.ts packages/server/src/domains/documents/http/routes/routes.test.ts packages/server/src/domains/documents/adapters/postgres.partition.test.ts`
> and `pnpm --filter @noname/server typecheck`. After L1's `pagination.test.ts` is fixed, rerun `pnpm --filter @noname/client typecheck`. Coordinator must run the forward migration on a reset dev DB (`pnpm --filter @noname/server db:migrate`), reseed, restart the stack, and run live route/storefront walks.
