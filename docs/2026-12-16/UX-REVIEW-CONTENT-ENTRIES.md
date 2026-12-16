# UX review / RFC — Content entries workspace

**Status:** **Proposed for owner approval.** This document is a review and recommendation only. No product code, API, schema, content or seed was changed for it; implementation starts only after the owner approves the direction below.
**Baseline:** `main @ 3f9d7474`, reviewed 2026-12-16.
**Question:** How should an editor find and manage large numbers of entries across several content types without the list becoming unusable?

## Short answer

Yes — model this on **Contentful's Content tab, adapted to Noname**. Make `/admin/content` one master list of entries across content types, give the table the full canvas, put search and the primary filters in one always-visible toolbar, and open an entry's editor on demand instead of keeping list and form side by side.

Do not stop at visual changes. For millions of entries, searching, filtering, sorting and paging must happen in a server-side list query. The browser should only hold and display the current page.

Six decisions are proposed: **D1–D6** below. The recommended package is D1–D4, with **Postgres-first search** in D5 and a **clean, no-backfill cutover with explicit scope limits** in D6. No paid search service or AI search is proposed for v1.

---

## 1. What is good today — keep it

- Entry fields are generated from the content type schema, including rich text, media, references, JSON and enums. This review does not propose replacing those field editors.
- Create, save, publish and delete already exist and respect publish/manage permissions. Entry actions stay in the editor.
- Rows in the shared `DataTable` are keyboard focusable and activate on Enter/Space. That baseline should remain.
- Entries already carry `status`, `createdAt`, `updatedAt`, `collectionId` and `data`; an authenticated read-only probe returned these fields. The standard table columns therefore do not all require new content metadata.
- Folder scope and server-side content validation already exist. The new list should reuse their meaning, not invent a second folder or status model.

## 2. What is wrong now — evidence from the current implementation

This is a source and API review. The signed-in browser capture did not complete during the review because the local sign-in path returned 503; the widths below are calculated from the Tailwind classes, not presented as screenshot measurements.

1. **`/admin/content` is a type picker, not an entries list.** It shows only `Type` and `Fields`; six types are visible, but there is no entry name, status, update time, total, search, filter, sort or pagination. To find one entry the operator must know its type first. A type row then navigates to `/admin/content/<type>`.
2. **The table is deliberately narrow.** `content-entry-type-list.tsx` wraps everything in `max-w-2xl` (672 px). In the 1440 px layout, the admin canvas is 1440 − 224 px navigation − 64 px padding = 1152 px, so the picker can use at most about 58% of it. Most of the canvas is unused while the list itself is the page's only job.
3. **The type page squeezes three jobs into one row.** When folders exist, `ContentEntryAdmin` adds a 192 px folder column and a 24 px gap around a panel capped by `max-w-4xl` (896 px). Inside that, `ContentEntryEditor` gives 256 px to the entry list and a 24 px gap to the editor: at most about 616 px remains for the form. `selectEntry` then loads a selected row into that same form, with no visible selected-row state and no unsaved-change guard before another row replaces its values. Editing and browsing compete for the same space.
4. **Scale behavior is missing, not merely slow-looking.** The client's `listEntries` sends no page size. The server defaults to 200 rows and caps `limit` at 500; it sets `x-content-truncated` when the page reaches the limit, but the client does not read that header. There is no paging UI. Thus an operator with more than 200 entries can be shown an incomplete list with no explanation of how to reach the rest.
5. **The existing data access is not a large-list query contract.** `loadContentAdmin` loads the entry rows and reference options for a type and resolves the first entry on open. The Postgres list query applies `limit`/`offset` without an `ORDER BY`, so page boundaries are not guaranteed to be stable. Search is per type, `ILIKE '%term%'` over `meta.searchText`, capped at 50 results and not pageable. No index on that search field was found in the checked-in SQL; the only trigram search index found belongs to form submissions. These paths are suitable for small editor lists, not for a million-row searchable workspace.
6. **The framing copy is written for implementers, not editors.** The title/description are rendered once by `AdminPageHeader` and again by the card. The description says fields come from “the content type schema in documents”; the no-types message tells the operator to use `POST /api/documents/content-types`; type names such as `editor_prefs` and `notification_email` are shown raw. These are implementation terms and setup instructions leaking into an editorial surface.

The goal is therefore not “copy Contentful's CSS”. It is to give the list a single job, make its controls truthful at large scale, and move the form out of its way.

## 3. What Contentful does — and what to borrow

Checked against Contentful's current help documentation, not a screenshot clone:

- Its **Content** tab is the master list of a space's entries. Search and filters narrow that list; the content type is a **filter**, not a prerequisite page. The Content type filter can select multiple types ([Content search](https://www.contentful.com/help/content-and-entries/content-search/)).
- The entries table exposes **Name, Status, Content type, Created, Updated** and other system columns. Name and Status are always present. The column list can be customised, and Updated can be sorted ascending or descending ([Create content views](https://www.contentful.com/help/content-and-entries/create-content-views/)).
- Search is separate from field filters. Filters can be combined, sorting is an explicit control, and there is a keyboard shortcut (`/`) for quick search. Saved views and a per-space content sidebar are additional layers for repeat work.
- Contentful's collection documentation distinguishes bounded random-access paging from walking large collections: offset paging gets expensive at depth, while cursor paging is recommended for large sets and need not return an exact total ([Collection resources and pagination](https://www.contentful.com/developers/docs/references/content-delivery-api/)). That is API guidance, not a claim about the web app's internal queries.
- Content types define each entry's fields and presentation. The editor shows the fields belonging to that type ([Content modeling basics](https://www.contentful.com/help/content-models/content-modelling-basics/)).

**Borrow:** the master-list mental model, content type as a filter, a calm toolbar over a dense table, the Name/Status/Updated scan, opening an entry without squeezing the list, and the separation of simple filters from saved/advanced views.

**Do not copy in the first pass:** saved/shared views and sidebar folders, CSV export, bulk publishing/editing, workflow-step and author columns, optional column reordering, or a general AND/OR filter builder. Those depend on capabilities or permissions Noname does not yet have. In particular, showing Contentful's `Changed` status would be false unless the domain can distinguish published-with-unpublished-changes from a plain draft.

## 4. Recommended experience

### 4.1 D1 — One master list, then refine by content type

`/admin/content` opens an **All entries** workspace across the types the signed-in user may see. The type picker goes away as a mandatory first step. Existing type deep links remain useful as the same table pre-filtered to that type.

The type control lists human-readable names first (for example **Notification email**), with the stable API name available secondarily. A proper optional display label on the content type is preferable to permanent snake_case. If `editor_prefs` or another record is not editorial content, mark it as internal in the content-type definition rather than hard-coding exemptions in this table.

### 4.2 D2 — The table owns the canvas

At desktop widths the workspace uses the available admin canvas with the standard page padding: no `max-w-2xl`, `max-w-4xl` or artificial centring. The page header appears once. One compact toolbar sits above the grid; the grid takes the remaining height, has a sticky header and is the only vertically scrolling region. Nothing is hidden behind a giant nested card.

Suggested desktop shape:

```text
Content entries                                                    [New entry ▾]
Find, edit and publish content across your site.

┌──────────────────────────────────────────────────────────────────────────────┐
│ [ Search entries…                               ] [Content type: All ▾]      │
│ [Status: All ▾] [Folder: All ▾]                 [Sort by: Recently updated ▾] │
│                                                                              │
│  Name                 Content type        Status      Folder      Updated    │
│  ──────────────────────────────────────────────────────────────────────────  │
│  Home                 Page                ● Published /          2 min ago   │
│  Winter campaign      Notification email  ● Draft     /campaigns 1 hour ago  │
│  Blue Sneakers        Product             ● Published /products  Yesterday   │
│                                                                              │
│  Rows 1–50 · Rows per page [50 ▾]                              [Previous] [Next] │
└──────────────────────────────────────────────────────────────────────────────┘
```

- **Name** is a real link to the entry, not just a clickable table row. It is the schema-derived title, then first suitable text field, then a readable fallback key. The existing entry label helper is the starting point.
- **Content type** is the readable type label. **Status** is a labelled badge for real states (`Draft`, `Published`, `Archived` — as returned), not raw lowercase values. **Updated** is relative with the full timestamp available on focus/hover. **Folder** appears when the tenant uses folders; its label is shown, not an id. Created can be a later optional column.
- The fixed system columns are intentionally the same for mixed types. Arbitrary schema fields do not become columns in v1: every type has different fields and a union would be unreadable. Type-specific columns can be a later addition for a single-type view.
- No selection checkboxes until bulk actions exist. No decorative row action menu in v1: opening the entry is the action; publish/delete stay in the editor where their consequences are clear.
- On narrower screens the controls wrap and the table may scroll horizontally without crushing the Name column. The table remains usable at 1024 px, not only at a wide demo viewport.

**Toolbar rules**

- **Search** is always visible and is the widest control. It searches the entry label and the schema's searchable text fields, across the types currently in scope. There is no query language/advanced operators in v1. Typing is debounced (~300 ms); Enter searches immediately; Escape clears; `/` focuses search when the user is not already typing in a field.
- **Content type** is multi-select, default **All**. This is the one “several kinds of content” control; selecting two types shows entries of either type (OR inside a filter, AND between filters).
- **Status** defaults **All**; **Folder** defaults **All**. Folder scope, including child folders, matches the existing folder semantics. If there are no folders, do not render an empty Folder control.
- **Sort by** defaults **Recently updated** when there is no search text — the editor's most common question is “what changed?”. Start with Recently updated, Oldest updated, Newest created, Oldest created, Content type A–Z. When a search query is present, show **Relevance** as an additional sort and use it as the default unless the operator chooses another option; it is not offered for an empty query. Name sorting needs a server-owned, fast-to-sort display label for mixed types; do not fake that order from only the current page. Add Name sort once that field exists. Status is readable but is not offered as a meaningful primary sort in v1.
- Applied filters appear as removable chips with **Clear all**. There are no hidden “advanced” filters in v1. Search plus filters are visible and reversible, not a dashboard to configure.
- Changing search, a filter or sort always returns to the first page. Controls reflect the state that produced the rows on screen.

### 4.3 D3 — Opening and creating entries leaves the list intact

Clicking a Name or row opens the entry in a **dedicated, full-canvas editor view**; it does not replace the table inline beside it and does not open a cramped drawer. The editor keeps the existing schema-rendered fields and actions. Its header has Back to entries, the entry name, its type and status, with Save draft and Publish as the primary actions; Delete stays secondary/destructive. This is the same “list is one place, editing is another” pattern recommended for workflows.

Browser Back and the explicit Back link return to the same search, filters, sort and page. The list controls live in the URL so refresh/share preserves them. If the form has unsaved edits, leaving asks before discarding them; selecting another entry can never silently overwrite work.

**New entry** is the primary button in the list header. If exactly one content type is filtered, preselect it; otherwise the small create flow asks which type, then opens that type's schema-driven form on the same full-canvas editor surface. On successful create, open the new draft. The current first-row auto-selection stops.

### 4.4 Loading, empty and failure states

| State | What the operator sees |
|---|---|
| First load | The shell and toolbar stay stable; skeleton rows occupy the grid. Never collapse the whole page to a lone “Loading…”. |
| Changing filter/search/sort | Rows dim or show an inline progress bar; controls remain responsive. A late response from an older query must not replace newer results. |
| No entries at all | A short empty-list message plus **New entry**. |
| Filters/search match nothing | “No entries match these filters.” plus **Clear filters**; visually distinct from a truly empty workspace. |
| Request fails | An inline alert above the rows with **Retry**, preserving the chosen filters. Do not turn a load failure into “Content type not found”. |
| More rows | Next/Previous controls, not a silent truncation. The footer never implies that the current page is the complete dataset. |
| Viewer lacks publish/manage access | Keep the list readable under existing permissions; hide or disable only the actions they cannot take. |

### 4.5 Copy to use

Use short editor language. The page title and description belong in the shared header only; remove the duplicate card title/description. Proposed copy:

| Where | Copy |
|---|---|
| Page title | **Content entries** |
| Page description | “Find, edit and publish content across your site.” |
| Search placeholder | “Search entries…” |
| Type filter | “Content type” · “All content types” |
| Status filter | “Status” · “All statuses” |
| Folder filter | “Folder” · “All folders” |
| Sort | “Sort by” · “Recently updated” |
| New action | “New entry” |
| No results | “No entries match these filters.” · “Clear filters” |
| Page footer | “Rows per page” · “Previous” · “Next” |
| Empty workspace | “No entries yet.” · “New entry” |

If there are no content types, keep the operator message plain (“No content types yet.”). The `POST /api/documents/content-types` instruction belongs in developer documentation, not as the empty-state sentence.

## 5. D4 — The server contract that makes D1–D3 true at scale

This is the most important approval point. **The UI displays server results; it does not download all entries and then search, filter or sort them.** Reusing the current per-type list helper with a bigger limit would not meet the goal.

A new admin-facing list query/read model is needed (working name shown; final route placement follows the existing admin/content boundary and contracts):

```http
GET /api/admin/content/entries
  ?q=shoes
  &type=product,page          # repeated/encoded according to the final contract
  &status=published
  &folder=<folder-or-collection-id>
  &sort=updatedAt             # set by the UI from the allowed options
  &direction=desc
  &limit=50                   # 25 | 50 | 100
  &cursor=<opaque-token>

200 {
  items: [{ id, type, label, status, collectionId, createdAt, updatedAt }],
  nextCursor: "<opaque-token>" | null,
  prevCursor: "<opaque-token>" | null
}
```

The exact names are implementation details for approval; the following semantics are not.

- **One org-scoped server call applies search, all filters, sort and the page limit before returning rows.** The UI passes only validated filter/sort identifiers; it never supplies SQL, JSON paths or arbitrary field expressions. The existing org boundary and content-admin permission rules still apply.
- **Cursor pagination, not offset and not Load everything.** Use deterministic ordering with a stable id tie-breaker. The default is Updated descending. Opaque cursors preserve filter/sort state; changing a filter/search/sort drops the cursor. The UI uses Previous/Next. V1 does not promise an exact total: counting every matching row on every keystroke works against the million-entry goal. If an approximate count is added later it must be labelled as approximate. Contentful makes the same trade-off for cursor collections.
- **Search is indexed and global to the requested type scope.** The new admin query owns lexical search (D5). It covers the display label and searchable schema text across types and returns relevant, stably ordered matches; when a non-relevance sort is selected, apply that sort server-side instead. The current unindexed `%term% ILIKE` cannot be the million-row path.
- **List rows are slim.** Return only what the grid needs; do not return each entry's complete rich-text/JSON `data`, media objects or all referenced entries just to draw 50 rows. Load the full entry through the existing detail/editor action when opened. Derive the display label on the server from content type schema + locale. This also avoids sending large or sensitive field payloads to the browser for a list.
- **Filter indexes match the screen.** The primary org/type/status/updated ordering needs database indexes; indexed search and deterministic keyset ordering are part of the feature, not a follow-up. Validate query plans on a representative large dataset before calling the work done. Do not use the storefront's public list response as the admin contract.
- **Preserve the old editor behavior while replacing its host.** Create/save/publish/delete are unchanged in meaning. After a mutation, refresh the current server query; if the edited entry no longer matches the filter, it leaves the list with feedback telling the operator where it went (or why). Do not splice a resorted/refiltered list locally.
- **Failure never looks like an empty workspace.** The response distinguishes validation/error from an empty page; the UI retains the user's filters for Retry.

The new admin query is a new read path, not a wrapper over `GET /api/documents/:type`. It must not be implemented by returning 500 rows from that route and filtering in React. Existing callers outside this admin surface are considered on their own terms; they are not a fallback for the new UI.

## 6. D5 — Search engine: Postgres first; no separate service or AI search in v1

**Recommendation: keep search in Postgres for the first Content entries version.** This is an admin workload for a small number of editors, not public-site search for every visitor. A million rows alone is not a reason to operate a search cluster. What matters is whether the right indexes answer the actual queries inside the agreed latency target while writes remain healthy.

We do **not** have a measurement yet, so this is an engineering recommendation to validate in implementation, not a claim that Postgres has already passed at millions of rows. We also should not make the browser search through Algolia, Elasticsearch or any other client directly. The UI calls our list API; the server owns the query and ranking.

### 6.1 The Postgres shape to build

- Use a **new search projection/read model in the same Postgres database**: one row per entry with the stable fields the grid filters and sorts on (`org_id`, entry id, content type, status, folder/collection, created/updated timestamps), the locale-appropriate display label, normalized search text and a stored `tsvector`. This is an internal read model, not another user-edited copy of content.
- Build the `tsvector` from the schema-derived text (label plus allowed text/rich-text fields). Use PostgreSQL full-text search with a **GIN index** on the stored vector. Full-text search supports normalized words, stemming/ranking and index-backed matching; it is not the same as `ILIKE '%term%'`. For fuzzy title matching or typo tolerance, selectively add **`pg_trgm`** with its GIN/GiST operator classes. The repository already enables `pg_trgm` and uses it for form submissions; it simply has no document search index yet. Trigram queries that cannot extract useful grams still get expensive, so this is not a reason to run every `ILIKE` over every body.
- Add ordinary **B-tree indexes for the list contract**: org + updated time + id for the default page, and a small deliberate set of composite indexes for the frequent filter paths (for example org + type + updated time + id, and the equivalent for status or folder/collection). Do not assume one all-columns index serves every filter combination; verify the chosen set against query plans. The chosen sort is server-side: full-text relevance when searching by default (D2), or the explicit alternative. Filters still apply before the page is returned. The server applies keyset comparison for the cursor, `ORDER BY` for the chosen sort and `LIMIT 50`. Do not materialize every matching row in the backend either.
- **Keep the projection current in the same database transaction as create/save/publish/delete** (or make it a database-maintained projection with equivalent immediate correctness). There is no queue lag or second datastore to repair. The committed draft and the entry that appears in the admin list must agree.
- The projection is rebuilt from content for any new environment; old `meta.searchText` is not the new admin search index. Per the next decision, no migration from that old shape is needed in this pre-release product.
- Implement locale explicitly. `tsvector` language configuration affects stemming; the stored vector and query configuration must match. A future multilingual search that needs different tokenization is a reason to revisit the index design, not something we silently pretend English settings solve.

Postgres documentation describes [stored `tsvector` columns with GIN indexes](https://www.postgresql.org/docs/current/textsearch-tables.html) as the normal indexed full-text path, and [`pg_trgm`](https://www.postgresql.org/docs/current/pgtrgm.html) as trigram support for similarity and `LIKE`/`ILIKE`, with the short/non-trigram caveat above.

### 6.2 What “enough” must mean — measure before shipping

Suggested starting target, to be confirmed and recorded with the implementation:

- Seed at least **1,000,000 realistic entries in one tenant**, with several types, a mix of short titles, long rich text and sparse JSON. Test the shape at more than one distribution; one table of identical titles is not evidence.
- Measure default recently-updated pages, deep cursor pages, type/status/folder filters, a selective name/body search, a common-word search and combined search + filters. Include concurrent saves while editors search; report server p95/p99, not just a local best-case query.
- For example, target **p95 ≤ 300 ms server query time** for typical default pages and selective searches at a realistic admin concurrency (for example 20 simultaneous editors), with no full scans or unbounded sorts on those plans. This number is a proposal, not a measured result. Inspect `EXPLAIN (ANALYZE, BUFFERS)`, index size and write cost. A fast query with a full sequential scan at this size is a fail for the scale decision.
- Verify result correctness first: exact labels and expected entries in the first page, relevant matches at the top, no duplicates/gaps across cursors, filters preserved, and missing entries after save/publish/delete corrected on the next query. Optimization must not silently change those results.

If Postgres meets the target after the projection and indexes are tuned, **we do not need Algolia, Elasticsearch, OpenSearch or Meilisearch for this release**. The current login failure and tiny demo corpus are not a scale benchmark in either direction.

### 6.3 Alternatives and when they would earn their place

| Option | What it gives us | What it adds | Verdict for v1 |
|---|---|---|---|
| **Postgres full-text + `pg_trgm`, in our transactional store** | One authoritative store, existing operations, indexed lexical search, structured filters and sorting in the same query; `pg_trgm` already available | We own index/query tuning and search-relevance quality; Postgres must pass the benchmark | **Recommended.** Smallest complete system for an admin list. |
| **Algolia** | Hosted search with fast, polished search-as-you-type behaviour, relevance tooling and optional AI features | A second copy of content; indexing/update pipeline, access controls, failure/reconciliation behaviour, usage-based cost and vendor dependency. Its published free tier currently lists 50K records and 10K search requests/month, so it is not a free route to millions of records ([pricing](https://www.algolia.com/pricing/)) | **Not yet.** Great if search UX/relevance becomes the product, not for drawing a table we can query ourselves. |
| **Elasticsearch / OpenSearch** | Mature distributed full-text search, analysis and ranking; can scale beyond one database ([Elasticsearch full-text](https://www.elastic.co/docs/solutions/search/full-text), [OpenSearch introduction](https://docs.opensearch.org/latest/getting-started/intro/)) | Separate cluster with shards/replicas, upgrades, backups, monitoring, security and another consistency boundary; the OpenSearch docs explicitly cover the shard/node architecture this introduces | **Not yet.** Justified by measured search demand or relevance needs Postgres cannot meet after tuning, not by row count alone. |
| **Meilisearch / Typesense-style engine** | Simpler typo-tolerant search/facets/sorting API; lighter to start than a distributed cluster ([Meilisearch docs](https://www.meilisearch.com/docs)) | Still a separate index, deployment and update boundary; must be tested for multi-tenant isolation, HA, backup and scale | **Optional later**, only if Algolia's cost or hosted dependency is unwanted and Postgres misses the target. Not v1. |
| **AI/semantic search (embeddings, natural-language ranking)** | Better recall when the user describes an idea without its words or needs synonyms; can retrieve conceptually related entries | Model and embedding pipeline, chunking/versioning, latency and inference cost, evaluation set and privacy review; approximate vector search trades recall for speed. It is not a substitute for exact-name, status, type or audit filters | **No in v1.** If evidence later justifies it, try **`pgvector` in this same Postgres** and hybrid keyword + vector ranking before adding another database. It supports HNSW/IVFFlat indexes and hybrid queries alongside Postgres full-text ([pgvector](https://github.com/pgvector/pgvector)). |

ClickHouse is already our analytics store; it is not the first choice for the editor's content list. Admin search must immediately reflect transactional edits and provide the same authoritative filters as the list; an analytics pipeline is the wrong consistency model for that job.

**Triggers to revisit D5:** (1) the representative workload still misses the agreed target after query plans, projection and indexes are tuned; (2) Postgres search load measurably starves content writes and cannot be given headroom economically; or (3) product requirements genuinely need relevance features that are not worth building in Postgres. Then choose the external engine from a new benchmark, not by reputation. For AI, the trigger is users failing to find entries because of vocabulary/semantic recall after lexical search and filters are sound — not merely because embeddings are available. Do not build a generic search-engine abstraction or multi-provider client now. The server-side query contract is the seam that lets this decision change later.

## 7. Alternatives considered

| Decision | Options | Recommendation and why |
|---|---|---|
| **D1 Entry model** | A. Keep type-first picker. B. One all-entries master list with type as a filter. C. Group separate type sections on one long page. | **B.** It matches Contentful's successful mental model and the operator's actual question (“where is this item?”). A forces knowing the type first and adds a navigation step; C multiplies headers and pagination and cannot provide one sensible mixed-type sort. |
| **D2 Workspace shape** | A. Current split list + editor. B. Overlay/drawer editor. C. Full-width list; dedicated full-canvas editor on open. | **C.** A is the problem being fixed: at desktop width the editor gets about 616 px and the list is tiny. B preserves context but gives a long schema form even less room and adds focus/layering complexity. C gives each job the whole canvas, matches the existing workflow-editor precedent, and gives Back a natural meaning. |
| **D3 Search, filter and sort** | A. None. B. Client-side over loaded rows. C. Visible basic controls backed by a server query. D. Full Contentful-style advanced filters, saved views and export. | **C.** A cannot find one entry among many. B is incorrect after the first page and unnecessary for a small editor page. D copies capabilities that need attribution, workflow and bulk-action models we do not have. Two type/status/folder selectors, search and one sort are enough to start. |
| **D4 Paging and execution** | A. Fetch all and filter on client. B. Cosmetic full-width card over the current load-all helper. C. Numbered pages with `offset` over a server read model. D. Opaque cursor Previous/Next over a thin server list read model with indexed search/filter/sort. | **D.** A and B still hide the 200-row ceiling or retain the whole dataset. C is simple for shallow pages, but offset cost grows at depth and needs a count. D matches Contentful's own guidance for large collections and is the smallest design that remains true with millions of entries. |
| **D5 Search infrastructure** | A. Algolia. B. Elasticsearch/OpenSearch. C. Meilisearch/Typesense. D. Postgres full-text + `pg_trgm` in a new projection, measured at scale. E. AI/semantic search now. | **D** for v1. It is already inside our transactional boundary and can meet an editor's lexical/filter queries when indexed correctly. A/B/C add an index to synchronise; E adds embeddings and evaluation. Keep D until the measured triggers in §6 reopen the choice. |
| **D6 First scope** | A. Workspace only. B. Workspace + saved views. C. Workspace + bulk publish/delete/export. | **A** for the first implementation after approval. Add saved views and bulk actions only as separately approved work with their own permission, audit and test design. |

## 8. D6 — Proposed first scope, clean cutover and explicit non-goals

**Proposed first implementation slice after approval**

1. Server list query/DTO + a new Postgres search projection + indexes + contract tests for search, combined filters, deterministic sort across page boundaries, cursor paging, org isolation and permission behaviour. Benchmark the agreed workload before calling the scale claim proven.
2. Full-width `/admin/content` master list with toolbar, responsive grid, sticky header and clear loading/empty/error/end states. Existing `/admin/content/<type>` deep links become the same table pre-filtered.
3. Dedicated full-canvas editor entry route with Back, New entry flow, URL-preserved list state and an unsaved-change guard.
4. Label/copy cleanup listed above, including human-readable types and no duplicated header.
5. Focused tests for keyboard/focus return, filter-reset-to-first-page, stale response handling, first/last/next/previous, editor round trip, and a large seeded query plan. These are the acceptance gates after implementation; none are claimed as run by this review.

**Clean cutover — no backfill, no compatibility shim, no dual run**

- The owner has explicitly allowed a destructive new version in this pre-release dev product. Do not build an old→new data backfill, a read-both/new-plus-old fallback, a legacy API adapter for this screen, a feature flag keeping the old page alive, or tests promising old admin list behaviour.
- Create the new projection with a new forward migration. For this release the supported dev path is a deliberate reset/recreate, migrate and seed. Do not write a data-conversion script for `meta.searchText`; seed and normal writes build the new shape. No database was reset by this review.
- Replace the current admin type picker, inline entry list/editor selection and their old list/search actions in the same change; remove superseded admin code and its tests rather than leaving dead branches. Maintain one admin search projection, not both old metadata search and the new index.
- Existing `/admin/content/<type>` URLs keep their meaning as pre-filtered views in the new design (D1). They are real routes over the new query, not a compatibility layer or redirect to the old component. An old general documents endpoint can remain only for independent non-admin callers; it is never the backend fallback for this workspace.
- Retiring a route or helper is part of the migration checklist: search callers, replace them, then delete the old path. This is a clean versioned replacement, not an additive long-lived compatibility promise.

**Not in this approval**

- No changes to what fields exist, their validation, publish rules, folder hierarchy or status semantics.
- No new author/editor attribution, workflow columns, scheduled publishing, bulk actions, CSV export or saved/shared views.
- No type-specific column builder, column chooser, drag-reordering or mobile card alternative in v1.
- No changes to the storefront or to public content endpoints.
- No product implementation until the owner approves; this document itself is the review deliverable.

## 9. Approval checklist

- [ ] **D1:** `/admin/content` defaults to all entries; content type becomes a filter; old type links stay useful.
- [ ] **D2:** full-width master table and compact always-visible search/filter/sort toolbar; dedicated full-canvas editor on open (not the current split view).
- [ ] **D4:** search, type/status/folder filters, sort and cursor paging are server-executed through a slim admin list query; the browser never receives all entries for client-side filtering.
- [ ] **D5:** Postgres-first indexed search is accepted for v1; no Algolia/Elasticsearch/OpenSearch/Meilisearch service or AI search now. The measured scale gate and triggers for revisiting are accepted.
- [ ] **D6:** the listed first-slice scope is accepted; clean destructive dev cutover with no backfill/shim/dual-run is allowed; saved views, bulk actions, export and arbitrary schema columns are deferred.

The recommended answer is to approve this package. If any item should change, change that decision here before implementation. Approval turns this document from **Proposed** into an approved UX direction and a separate implementation record will carry commands, gates and live evidence.

## 10. Evidence and limits for this review

- Source read at `main @ 3f9d7474` (plus unrelated concurrent workflow edits present in the shared working tree, not touched by this review): `packages/client/src/admin/components/content/content-entry-type-list.tsx`, `ContentEntryAdmin.tsx`, `content-entry-editor.tsx`, `content-entry-list-panel.tsx`, `content-folder-nav.tsx`, `use-content-entry-actions.ts`; `packages/client/src/admin/components/shared/DataTable.tsx`; `packages/client/src/core/actions/content.ts`; `packages/client/src/documents/content-entries.ts`; `packages/client/src/admin/components/shell/{AdminNav,AdminPageHeader}.tsx`; `packages/server/src/domains/documents/http/routes/content.ts`; `packages/server/src/domains/documents/services/content.service.ts`; `packages/server/src/domains/documents/adapters/postgres.ts`; `packages/documents/src/{locale,content-search}.ts`; `packages/layout-defaults/src/{specs,labels}.ts`.
- Read-only authenticated API probe: six content types returned; row counts `page 5`, `editor_prefs 0`, `notification_email 4`, `auth_provider 3`, `product 1`; rows include timestamps and status. `/api/auth/yogastore/login` returned 503 on later browser attempts after the shared API restarted, so no claim is made about a completed visual/signed-in browser walk or pixel contrast in this round.
- Contentful primary help pages read on 2026-12-16: [Content search](https://www.contentful.com/help/content-and-entries/content-search/), [Create content views](https://www.contentful.com/help/content-and-entries/create-content-views/), [Content modeling basics](https://www.contentful.com/help/content-models/content-modelling-basics/), [Content Delivery API — collection, filter and cursor guidance](https://www.contentful.com/developers/docs/references/content-delivery-api/).
- Search-infrastructure primary sources read on 2026-12-16: [PostgreSQL full-text tables and indexes](https://www.postgresql.org/docs/current/textsearch-tables.html), [PostgreSQL `pg_trgm`](https://www.postgresql.org/docs/current/pgtrgm.html), [pgvector including HNSW/IVFFlat and hybrid search](https://github.com/pgvector/pgvector), [Algolia pricing](https://www.algolia.com/pricing/), [Elasticsearch full-text search](https://www.elastic.co/docs/solutions/search/full-text), [OpenSearch introduction](https://docs.opensearch.org/latest/getting-started/intro/), [Meilisearch documentation](https://www.meilisearch.com/docs). Checked-in SQL confirms `pg_trgm` is already installed and used for form submissions; no index on document `meta.searchText` was found.
- **No scale benchmark was run.** The 1M-entry workload, latency figures, index plans and engine comparison in D5 are proposed acceptance work, not test results. No AI features or external search service were configured or called beyond reading their public documentation.
- No product code was edited; no tests/build were run or implied by this UX review. The review is intentionally pre-implementation.
