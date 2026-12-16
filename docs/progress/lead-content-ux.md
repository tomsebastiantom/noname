# lead — Content entries UX review (RFC for approval)

**State:** review updated with search-infrastructure evaluation and a clean-cutover decision; **awaiting owner approval; no product code started**
**Branch / SHA:** main @ `8bfa777e` (updated RFC; prior handoff `dd2c6ef7`; original review `87af6ce1`; base `3f9d7474`)
**Owns:** `docs/2026-12-16/UX-REVIEW-CONTENT-ENTRIES.md`, `docs/progress/lead-content-ux.md`
**Updated:** 2026-12-16T09:45:39-05:00

## Done

- Original RFC-style UX review `docs/2026-12-16/UX-REVIEW-CONTENT-ENTRIES.md` committed at `87af6ce1`; handoff at `a5aff27e`.
- Updated the RFC at `8bfa777e` per owner follow-up: added **D5 — Postgres-first search** and **D6 — clean, no-backfill/no-shim cutover**. Both are proposed, not implemented.
- D5 recommendation: stay on Postgres for v1 via a new search projection/read model with schema-derived text, stored `tsvector` + GIN full-text index, selective `pg_trgm` for fuzzy titles/typos (extension already used for form submissions), and B-tree indexes for the supported list/filter/sort paths. Search and ranking stay server-side. No Algolia, Elasticsearch, OpenSearch, Meilisearch/Typesense, or AI/vector search in v1.
- D5 alternatives and triggers recorded in §6 of the RFC: hosted Algolia (fast relevance tooling, second copy/cost), Elasticsearch/OpenSearch (distributed cluster overhead), Meilisearch/Typesense (lighter but still a separate index), AI/semantic (later, only on demonstrated semantic misses; try `pgvector` in the same Postgres + hybrid ranking before another database). Proposed scale gate: 1M realistic entries in one tenant, concurrent saves + admin queries, p95 ≤300 ms server target for typical pages/selective searches, verified plans and index/write cost. **No benchmark was run; these are acceptance proposals, not results.**
- D6 now explicitly allows a destructive pre-release cutover: new projection/table by forward migration, dev reset/recreate + migrate + seed, no old-to-new backfill from `meta.searchText`, no dual read/write, no legacy adapter/feature flag for the admin workspace, and remove superseded admin code in the same change. Existing `/admin/content/<type>` URLs remain real new pre-filtered views, not old-code shims. No database was reset by this review.
- Read-only authenticated API probe from the first pass: six types and counts page 5, editor_prefs 0, notification_email 4, auth_provider 3, product 1. No content was created/edited/published/deleted.
- No product code, schema, seed or contract was changed in either pass. Workflow files/untracked tests in `git status` belong to another writer and were not staged or altered.

## In flight

- None. Work stops at the review/approval gate until the owner approves or amends the recommendation.

## Next

1. Owner reads `docs/2026-12-16/UX-REVIEW-CONTENT-ENTRIES.md` and approves/amends D1–D6. Do not start implementation before that explicit approval.
2. After approval: create the implementation progress/lane record, then build the new server query + Postgres search projection + indexes and validate the 1M-entry workload, followed by the full-width master list/toolbar and dedicated editor route. No compatibility/backfill work.

## Decisions

| Date | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-16 | Entry model — **proposed**, not approved | Keep type-first picker; one all-entries list with type filter; grouped type sections | One all-entries list, type as filter | Contentful's Content tab is a master list and supports selecting multiple types; asking the operator to know the type first breaks cross-type find | Not implemented until approval |
| 2026-12-16 | Workspace/editor — **proposed** | Current split row; overlay drawer; full-width list + dedicated editor | Dedicated full-canvas editor opened from full-width list | Current max-w caps leave about 616 px for the form at a 1440 px viewport; matches existing workflow-editor precedent | Reuse existing field components under a new host if direction changes |
| 2026-12-16 | Query execution/paging — **proposed** | Client filter; offset pages; server read model with cursor paging | Server-executed search/filter/sort/paging with opaque cursor | Current list defaults to 200 with ignored truncation header and no ORDER BY; Contentful's API guidance recommends cursor paging for large collections | New version, old admin paths removed, no compatibility layer |
| 2026-12-16 | Search engine — **proposed** | Algolia; Elasticsearch/OpenSearch; Meilisearch/Typesense; Postgres FTS + pg_trgm; AI/semantic now | Postgres-first in a same-DB projection; no external engine or AI in v1 | Admin search is lower concurrency than public search; transactional consistency and fewer moving parts beat adding an index sync layer before measurement. Revisit only on benchmark SLO miss or demonstrated relevance need. | Decision is at API seam; server implementation can change later without browser client to vendor |
| 2026-12-16 | Cutover — **proposed** | Backfill + dual read/write/adapter; clean new version | Clean destructive pre-release cutover | Owner explicitly allowed this on 2026-12-16; pre-release dev data does not justify compatibility code | Rebuild from new migrations/seeds; no backfill code to unwind |
| 2026-12-16 | First scope — **proposed** | Workspace only; + saved views; + bulk export/actions | Workspace only | Saved views/bulk/export need models or permissions not present; keep the slice verifiable | Add deferred items only under separate approved work |

## Gates

| Gate | Command | Exit | Counts |
|---|---|---|---|
| RFC formatting — first pass | Node trailing-whitespace/replacement-character check + `git diff --check` | 0 | clean; 2 fenced code blocks (4 marker lines), no trailing whitespace or replacement characters |
| RFC formatting — D5/D6 update | `git diff --check -- docs/2026-12-16/UX-REVIEW-CONTENT-ENTRIES.md`, heading-order check, line/whitespace check | 0 | 271 lines; sections 1–10 in order; no trailing whitespace/replacement characters |
| Product tests/typecheck/build | not run | — | review only, no product code changed; not claimed as passed |
| 1M-entry Postgres benchmark | not run | — | proposed implementation acceptance work only; not measured or claimed in this review |
| Live signed-in browser walk | attempted in first pass, not completed | — | seeded login returned 503 after shared API restart; no visual/pixel claim. Read-only authenticated API counts were captured before that outage |

## Evidence

- Review: `docs/2026-12-16/UX-REVIEW-CONTENT-ENTRIES.md` (code references and limits in §10).
- Source facts: `ContentEntryTypeList` uses `max-w-2xl`; `ContentEntryEditor` sits inside `max-w-4xl` and a fixed 256 px list; `listEntries` sends no limit; server defaults 200/max 500 and sets `x-content-truncated` without client handling; Postgres list has no `ORDER BY`; per-type search uses `ILIKE %term%` on `meta.searchText`, limit 50; no document search index found in checked-in SQL. `pg_trgm` is installed in baseline SQL and indexes `form_submissions.search_text`.
- Contentful sources read on 2026-12-16: [Content search](https://www.contentful.com/help/content-and-entries/content-search/), [Create content views](https://www.contentful.com/help/content-and-entries/create-content-views/), [Content modeling basics](https://www.contentful.com/help/content-models/content-modelling-basics/), [Content Delivery API — collection, filter and cursor guidance](https://www.contentful.com/developers/docs/references/content-delivery-api/).
- Search sources read on 2026-12-16: [PostgreSQL full-text tables and indexes](https://www.postgresql.org/docs/current/textsearch-tables.html), [PostgreSQL pg_trgm](https://www.postgresql.org/docs/current/pgtrgm.html), [pgvector (HNSW/IVFFlat, hybrid)](https://github.com/pgvector/pgvector), [Algolia pricing](https://www.algolia.com/pricing/), [Elasticsearch full-text](https://www.elastic.co/docs/solutions/search/full-text), [OpenSearch introduction](https://docs.opensearch.org/latest/getting-started/intro/), [Meilisearch docs](https://www.meilisearch.com/docs). `web_search`/AnySearch was unavailable (quota); official pages were fetched directly with `read_page`.
- `87af6ce1` — original RFC; `a5aff27e`, `dd2c6ef7` — first progress/handoff docs; all pushed to `origin/main`. `8bfa777e` — current RFC update (65 insertions, 11 deletions in one docs file). Unrelated workflow modifications remain uncommitted and were not included.

## Blockers

- Owner approval is the explicit gate set by the user (“only write code after I approve”). Not an external blocker.

## Resume here

> Start from `8bfa777e` on `main` (contains updated RFC with D1–D6). Read `docs/2026-12-16/UX-REVIEW-CONTENT-ENTRIES.md` and get explicit owner approval/amendments. Until then the next action is **do not implement**. After approval, run `git status --short`, re-read the approved D1–D6, create the implementation lane/progress record, then implement the new server search query/projection first and run the proposed scale benchmark before calling Postgres sufficient.
