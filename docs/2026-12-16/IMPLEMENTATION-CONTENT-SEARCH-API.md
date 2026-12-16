# Implementation record — L10 Content search + Entries API

**Date:** 2026-12-16
**Baseline:** main `1a6ebbfc` (owner-approved implementation; working-tree lane, not committed)
**Scope:** postgres read model for admin Content entries, contracts, API route, client wire, migration `0009`.

## API

`GET /api/admin/content/entries` (admin contract, mounted at `/api/admin/content`). Requires the session
permission `content:draft_write`; every request derives the org from the authenticated request context.
It never reads org or permission from the cursor.

Query: `q` (trimmed, max 200), `type` (OR-list; repeated `type=a&type=b` or `type=a,b`), `status`
(`draft|published|archived`), `folder` (collection UUID; includes the whole descendant subtree), `sort`
(`updatedAt|createdAt|type|relevance`), `direction` (`asc|desc`), `limit` (default 50, valid values are
capped at 100), opaque `cursor`. Unknown fields such as `offset` are rejected.

Defaults: no `q` → `updatedAt DESC,id DESC`; with `q` → `relevance DESC,id DESC`. `type` defaults to
`asc`, other sorts default to `desc`. `relevance` without `q` is a 400.

Response (inside the normal `{data}` envelope), strict and slim:

```json
{
  "items": [{ "id": "...", "type": "product", "label": "Blue sneakers", "status": "draft",
               "collectionId": null, "createdAt": "...", "updatedAt": "..." }],
  "nextCursor": "pc1...."
}
```

No `total`, `offset`, `hasMore`, `prevCursor`, `data`, `meta` or publication details are returned.
Invalid limits/cursors are the shared named 400 `INVALID_PAGE_LIMIT` / `INVALID_CURSOR`; a corrupted
cursor never falls back to page one. The cursor binds q, the sorted type list, status, folder, sort and
direction (not `limit`).

## Read model and maintenance

New table `content_admin_entries`: one row per live, schema-defined tenant content entry. Columns
`org_id, type, status, collection_id, label, search_text, search_vector (stored tsvector), created_at,
updated_at, document_id` (FK to `documents(id)` ON DELETE CASCADE). `search_vector` is generated from
`search_text` with `to_tsvector('simple', ...)`.

`label` uses the existing `labelFromContentData`/schema helper at the tenant default locale (title field,
else first text field, else key). `search_text` is that label plus `buildContentSearchText` over the
editable draft (all locales); only text/longText/richText schema fields contribute. The vector uses
`simple` (no stemming/stop words) and the label has a `pg_trgm` GIN index for substring matching.
Search is `search_vector @@ websearch_to_tsquery('simple', q)` OR label ILIKE (escaped, trigram-backed).
The query joins `document_types` on `(org_id,name)` and additionally excludes every reserved platform
name, so routing/layout/asset/settings rows are never Entries.

Indexes: org+updatedAt+id, org+type+updatedAt+id, org+status+updatedAt+id,
org+collection+updatedAt+id; the matching four for createdAt; org+type+id for type sort; GIN on
`search_vector` and `gin_trgm_ops` on `label`. All timestamp indexes include the id tie-breaker with the
same direction.

The adapter refreshes the projection **in the same transaction** as: `createDocument`, `updateDocument`,
`deleteDocument` (FK cascade), `publishDocument` (and archived siblings), `archiveDocument`,
`publishContentLocales`, `promoteSnapshot`, `createContentType`/`updateContentType` (recompute the
type's rows after a schema change), `upsertTenantSettings` when `defaultLocale` changes (recompute the
org), and `detachDocumentsFromCollection`. Preview copies never get a row. `documents.data` (the draft)
is the source of truth for label/search; `document_publications` slices are not read for the admin list.

## Decision and alternatives

| Option | Cost / failure | Verdict |
|---|---|---|
| Direct query over `documents`/JSONB (e.g. ILIKE over `meta.searchText`) | No schema-derived label index; ILIKE cannot serve the million-row search; excludes platform types only by every caller remembering to | Rejected |
| Transactional projection table in Postgres (chosen) | Duplicate slim read row and maintenance hooks to keep current; immediate correctness, indexes and a stored vector, no external dependency | Chosen (approved D5) |
| External search engine | Second datastore/pipeline, lag, access-control reconciliation, vendor cost | Rejected for v1 by D5 |

Precedent: Postgres stored `tsvector` + GIN is the documented full-text pattern; Postgres `pg_trgm`
supports indexed substring matching; Contentful-style cursor collections omit totals. The implementation
keeps domain query semantics in the documents domain and reuses the shared cursor codec/page helpers.

## Verification (lane-scoped, not the full gate)

- contracts query/DTO tests: 7 passed; server service tests: 6 passed; Postgres SQL/model tests: 7
  passed; projection-maintenance tests: 4 passed; HTTP route tests: 6 passed; client wire tests: 4
  passed; migration-journal test: 4 passed; documents partition test: 5 passed.
- Contracts/server/client package typechecks exited 0. `drizzle-kit check` exited 0; `db:generate`
  produced `0009_content_admin_search_index` and its snapshot.
- `typecheck:test` is a pre-existing broad baseline failure; its output contained no error in the
  content-admin files. Biome on the owned TypeScript files is clean.

## Residuals / next gates

- **No migration apply/reset/reseed and no Postgres query-plan or 1M benchmark was run in this lane.** The
  coordinator must apply `0009` to the deliberately reset dev database, reseed, and run
  `EXPLAIN (ANALYZE, BUFFERS)` on default/filter/search/folder queries (with concurrent saves), index
  size/write cost and p95/p99. Folder-subtree `IN (WITH RECURSIVE ...)` and multi-filter plans are
  indexed but not measured; tune indexes/queries if the benchmark fails.
- The projection adds several small reads plus an upsert to each relevant write; schema-change and
  default-locale-change rebuilds scan the affected rows in batches inside the write transaction and are
  correctness-first, not yet measured at 1M.
- `label`/Name sort is not offered in v1 (`sort` set above). The label now exists, but a fast ordered label
  index and safe handling of labels longer than the cursor value bound need a separate measured change.
- List visibility follows the existing `content:draft_write` + org scope. There is no per-collection read
  ACL in the repository; a future ACL must be applied server-side before the page boundary.
- `folder` accepts only a collection UUID (not a slug). Search uses `simple` configuration and an OR
  fallback on label substring; no stemming/synonyms/AI and no public search projection were added.
- L11 is not touched: old `/api/documents/:type` list/search and client admin components remain until the
  UI lane rewires to `listContentEntriesPage`/the new endpoint. The new endpoint never wraps that old path.
