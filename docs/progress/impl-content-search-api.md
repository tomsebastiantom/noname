# impl-content-search-api — L10 SEARCH + ENTRIES-API

**State:** implemented in working tree; not committed/pushed; coordinator review, migration apply and benchmark pending
**Branch / SHA:** main @ `1a6ebbfc` (working tree; do not commit another lane's runtime/commerce edits)
**Wave:** 3 critical path L10
**Owns:** documents admin list/search query, contracts, API route registration, client wire, migration 0009, progress/impl-content-search-api.md
**Updated:** 2026-12-16T13:53:00-05:00

## Done

- New admin endpoint `GET /api/admin/content/entries`, mounted from `routes/documents.ts` at `/api/admin/content`,
  authenticated with `CONTENT_DRAFT_WRITE`; org always from `getOrgId(c)` (never the cursor). Strict slim DTO
  `{id,type,label,status,collectionId,createdAt,updatedAt}` + `nextCursor` only, no total/offset/data/meta.
- Contract (`packages/contracts/src/documents.ts`): `contentAdminEntriesQuerySchema`,
  `contentAdminEntryDtoSchema`, `contentAdminEntriesPageDtoSchema`, `adminContentRouteTable` and sort/direction
  enums/types. `q`, multi `type` (repeated or comma), `status`, `folder` UUID, `sort`, `direction`, shared
  `pageQueryFields` (default 50, cap 100), `cursor`. Defaults: updatedAt DESC,id DESC; with q relevance DESC,id DESC;
  type sort defaults asc. `relevance` without q and unknown fields (including `offset`) are 400.
- Server cursor service (`services/content-admin-entries.service.ts`): shared `parsePageRequest` /
  `pageCursorFingerprint` / `pageFromRows` / `CursorCodec`; fingerprint binds normalized q/type list/status/folder/
  sort/direction and excludes limit; typed position assertion for timestamp micros, type text, relevance double + uuid.
  `InvalidCursorError("malformed")` for structurally wrong decoded positions.
- Postgres read model migration `packages/server/drizzle/0009_content_admin_search_index.sql` (+ snapshot, journal idx 9)
  and `schema.ts` table `content_admin_entries`: schema-derived `label` and `search_text`, stored generated
  `search_vector = to_tsvector('simple', search_text)` with GIN, `gin_trgm_ops` GIN on label, B-tree keyset indexes for
  org+updated/created with type/status/collection and type sort, FK to documents cascade. `db:generate` produced the
  snapshot, then the migration was renamed to a descriptive tag (journal updated; migration-journal test green).
- Adapter (`adapters/content-admin.ts`): `createPostgresContentAdminSearchStore` executes SQL filter/search/keyset/order/
  limit+1, joins `document_types` on (org,name) and also excludes all reserved platform names. Folder filter is a
  recursive CTE over `content_collections` (`UNION`, root + descendants in same org), so hierarchy changes apply to the
  next page and malformed cycles terminate. Search = `websearch_to_tsquery('simple', q)` over the stored vector OR
  escaped `label ILIKE` (trigram). Timestamp keyset uses microsecond bigint text and unique id tie-breaker.
- Projection maintenance in the same transaction as every relevant write: `createDocument`, `updateDocument`,
  `deleteDocument` cascade, `publishDocument` (including archived siblings), `archiveDocument`, `publishContentLocales`,
  `promoteSnapshot`, `createContentType`/`updateContentType` (recompute that type), `upsertTenantSettings` when
  defaultLocale changes (recompute org), and `detachDocumentsFromCollection`. Preview copies are excluded; reserved
  platform names are refused even if a corrupt `document_types` row exists. `documents` draft data is the search source;
  publication slices never feed the admin search text. Maintenance helper derives label via existing
  `labelFromContentData`/schema and search text via `buildContentSearchText` + label.
- Wiring: `DocumentsDomainDeps.contentAdminSearch` optional; `createDocumentsDomain` builds `adminRoutes` and returns it;
  `mountDocumentRoutes` mounts it at `/api/admin/content`; `bootstrap.ts` constructs the Postgres store. Absent store
  answers 503 after auth instead of fabricating a page.
- Client wire (`packages/client/src/documents/content-entries.ts`): `ContentEntriesPageQuery`,
  `contentEntriesPageUrl`, `parseContentEntriesPage`, `listContentEntriesPage` using shared `buildPageUrl` /
  `parseCursorPage`; AbortSignal forwarded. UI components untouched (L11).
- Tests added: `packages/contracts/src/content-admin-entries.test.ts`,
  `packages/server/src/domains/documents/services/content-admin-entries.service.test.ts`,
  `packages/server/src/domains/documents/adapters/content-admin.test.ts`,
  `packages/server/src/domains/documents/adapters/content-admin-projection.test.ts`,
  `packages/server/src/domains/documents/http/routes/admin-content.test.ts`,
  `packages/client/src/documents/content-entries-page.test.ts`, plus test helper
  `packages/server/src/domains/documents/content-admin.test-helpers.ts`.
- Decision/implementation record: `docs/2026-12-16/IMPLEMENTATION-CONTENT-SEARCH-API.md`.

## In flight

- Nothing being edited now. No commit/push, no stack/browser, no DB apply/reset, no full suite/build per instruction.

## Next

1. Coordinator review of the working-tree diff (exclude the runtime/commerce lane edits present in `git status`).
2. Apply `0009_content_admin_search_index.sql` to the reset/recreated dev DB, reseed, restart API, then live walk
   `/api/admin/content/entries` (auth, filters, search, Next/Previous).
3. Run the 1M representative benchmark + `EXPLAIN (ANALYZE, BUFFERS)` for default/filter/search/folder queries; tune
   indexes/plans if needed before calling scale proven.
4. L11: replace old admin content UI's `listEntries`/search calls with `listContentEntriesPage` and a shared
   `CursorPager`, URL state, editor routes, publish locales dialog.
5. Coordinator full gates/reviews/live walks/commit/merge.

## Decisions

| Date | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-16 | Admin search storage | Direct indexed query over documents/JSONB; transactional Postgres projection table; external search engine | Postgres transactional projection table (D5) | Schema-derived label + searchable text need an indexed read model; same DB transaction gives immediate draft correctness and no second tenant/access copy; Postgres tsvector/GIN and pg_trgm are documented built-ins. External engine rejected for v1 | Drop table/indexes in a forward migration; remove maintenance calls |
| 2026-12-16 | Projection scope | All documents; only schema-defined live tenant content; public search too | Only live schema-defined tenant content, admin only | Entries are schema-defined content, never platform/routing rows; admin search must include editable drafts (authorised); public search is not in this lane and must never reuse drafts | No public path exists; add separate published-only projection later |
| 2026-12-16 | Search language | `english` stemming config; `simple` tokenisation + label trigram | `simple` + label ILIKE trigram | Multi-locale drafts are common and different locales should not be stemmed under one language; substring label matching covers partial words. `simple` is not a full multilingual solution | Change generated expression/config via forward migration, reindex |
| 2026-12-16 | Cursor position | Row id lookup; timestamp/id base64; shared encrypted tuple | Shared codec with microsecond text key + id; type text + id; ts_rank double + id; shared fingerprint | RFC requires self-contained position, tied keyset and filter binding. Microsecond text preserves Postgres precision JS Date drops; `limit` excluded so pager can change size | Change codec kind/position parsing only if an incompatible sort is introduced |
| 2026-12-16 | Folder filter semantics | Flat equality; client-side expand; recursive collection subtree | `folder` is collection UUID; server recursive CTE includes descendants | Matches existing folder hierarchy semantics and can use `collection_id` index. Slug input would be ambiguous and wasn't needed by UI; documented as UUID only | Later add slug resolution before fingerprint (or remove hierarchy) |

## Gates

| Gate | Command | Exit | Counts |
|---|---|---|---|
| Contract tests | `pnpm exec vitest run packages/contracts/src/content-admin-entries.test.ts` | 0 | 7/7 |
| Service/cursor tests | `pnpm exec vitest run packages/server/src/domains/documents/services/content-admin-entries.service.test.ts` | 0 final (initial 1 fail was unsorted-type fingerprint, fixed) | 6/6 |
| SQL/query tests | `pnpm exec vitest run packages/server/src/domains/documents/adapters/content-admin.test.ts` | 0 | 7/7 |
| Projection maintenance tests | `pnpm exec vitest run packages/server/src/domains/documents/adapters/content-admin-projection.test.ts` | 0 | 4/4 |
| Route tests | `pnpm exec vitest run packages/server/src/domains/documents/http/routes/admin-content.test.ts` | 0 final (initial run missing Hono value import, fixed) | 6/6 |
| Client wire tests | `pnpm exec vitest run packages/client/src/documents/content-entries-page.test.ts` | 0 | 4/4 |
| Migration journal/snapshot test | `pnpm exec vitest run packages/server/src/migration-journal.test.ts` | 0 | 4/4 |
| Storage partition guard | `pnpm exec vitest run packages/server/src/domains/documents/adapters/postgres.partition.test.ts` | 0 | 5/5 |
| Migration generation | `pnpm --filter @noname/server db:generate` | 0 | produced 0009 + snapshot |
| Drizzle snapshot check | `pnpm --filter @noname/server db:check` | 0 | Everything's fine |
| Contracts typecheck | `pnpm --filter @noname/contracts typecheck` | 0 | — |
| Server typecheck | `pnpm --filter @noname/server typecheck` | 0 | — |
| Client typecheck | `pnpm --filter @noname/client typecheck` | 0 | — |
| Server typecheck including tests | `pnpm --filter @noname/server typecheck:test` | 1 | broad pre-existing baseline errors; grep of full output showed no `content-admin`/`admin-content` path errors |
| Biome owned files | `pnpm exec biome check --write <owned TS files>` then re-check changed files | 0 | formatted; one optional-chain warning fixed; final check clean |

**Deliberately not run (per lead instruction):** full suite, full typecheck (`pnpm -r typecheck`), build, migration apply, DB reset/reseed, stack/browser/live walk, 1M benchmark.

## Evidence

- API implemented in `packages/server/src/domains/documents/http/routes/admin-content.ts`; route path pinned by contract
  `adminContentRouteTable.entries.path === "/api/admin/content/entries"`.
- SQL rendering tests use `PgDialect` (no DB) and assert join to `document_types`, reserved-name exclusion,
  recursive CTE, search predicate parameters, microsecond keyset comparisons, order by and `limit+1`.
- Service tests use a test-only memory store with the same keyset comparator to walk tied-microsecond pages, head-insert
  a newer row after page 1, and delete the boundary row; page sizes preserve microsecond order without gaps/dupes.
- Projection maintenance tests use a fake Drizzle query surface to prove live schema entries upsert schema-derived
  labels/search text, while platform/reserved/preview rows delete/omit the projection.
- Full `git status` also has another lane's runtime/commerce edits. None were touched; `git diff` for the files listed in
  this lane contains only this lane's changes (biome reordered a few existing export lines in `contracts/src/index.ts`).
- Decision record: `docs/2026-12-16/IMPLEMENTATION-CONTENT-SEARCH-API.md`.

## Residuals / blockers

- **No external blocker for the code slice.** Coordinator actions required: apply `0009`, reset/reseed dev, run
  scale benchmark/query plans and reviews; apply migration before testing this endpoint (without the table the query
  errors; no fallback is intentionally provided).
- Benchmark/index tuning remains the L10 exit gate: no 1M run, no p95/p99, no EXPLAIN. Folder subtree IN-CTE and
  multi-filter index plans are plausible but unmeasured. Schema-change/default-locale rebuilds run in batches inside
  the write transaction and are correctness-first; write cost at scale is unmeasured.
- Name/label sort intentionally not added: the label now exists, but an index and cursor-safe handling for labels
  longer than the 1024-char cursor bound need a measured follow-up. Supported sorts are updatedAt, createdAt, type,
  relevance (default as above).
- List access is `content:draft_write` + request org, matching existing content list permission. No per-collection
  read ACL exists in this repo; if product requires folder-level visibility it must be added server-side before paging.
- Search uses `simple` config + label substring fallback; no stemming/synonyms/AI; no public search projection in
  this lane (so drafts cannot leak publicly from this change). Old `/api/documents/:type` offset/search remain for
  non-admin callers and the old client; they must be replaced by L11/UI integration, not wrapped by the new endpoint.
- `typecheck:test` is broadly red on baseline (counts unreliable); main package typechecks are green.
- No commit/push per instructions; working tree is the deliverable.

## Resume here

> Start from `main @ 1a6ebbfc` with this lane's working-tree diff. Read
> `docs/2026-12-16/IMPLEMENTATION-CONTENT-SEARCH-API.md` and this file. Next: coordinator applies
> `packages/server/drizzle/0009_content_admin_search_index.sql`, resets/reseeds dev, runs the benchmark/EXPLAIN and
> live walk; then L11 consumes `listContentEntriesPage` / `contentEntriesPageUrl` from
> `packages/client/src/documents/content-entries.ts`. Focused re-check command:
> `pnpm exec vitest run packages/server/src/domains/documents/services/content-admin-entries.service.test.ts packages/server/src/domains/documents/adapters/content-admin.test.ts packages/server/src/domains/documents/http/routes/admin-content.test.ts` (run one at a time under the shared heavy budget).
