# Evaluation — implementation sequence for pagination, Content search and Content UX

**Status:** **Planning evaluation only. Not implementation approval; no product code has been changed for this evaluation.**
**Date:** 2026-12-16 (America/New_York).
**Verified baseline:** `main @ fefc2d1a`, working tree clean at review time.
**Inputs:** [Pagination RFC](./RFC-API-PAGINATION.md) (P1–P6) and [Content entries UX review](./UX-REVIEW-CONTENT-ENTRIES.md) (D1–D6). Both remain **Proposed for owner approval**.
**Orchestration:** [Master execution plan](./MASTER-EXECUTION-PLAN.md) consolidates this sequencing evaluation with later document-ownership and localization findings. Use the master plan for lane dispatch and gates; this document remains the rationale for the original pagination/search/UX ordering.
**Follow-up evaluation:** [Pages, Layout templates and Content entries](./EVALUATION-CONTENT-SURFACES.md) — separate models, shared UX; identifies a routing/content `page` storage collision that must be resolved before the Content search projection.
**Localization scope evaluation:** [Localized editing and per-locale publishing UX](./EVALUATION-LOCALIZED-PUBLISHING.md) — a publish scope/all-vs-selected-locale choice requires persistent per-locale publication state, not just new buttons.

## Question

Is the right order:

1. API pagination,
2. Postgres server-side storage/search changes,
3. Content UX?

And can several implementation agents make the full change fast without changing the agreed scope?

## Verdict

**Yes, with one correction: the order is right by dependency, but it should not be a strict waterfall.** Build the shared pagination foundation first. Then build the Content Postgres search/read model and its cursor list endpoint together. The Content UX can be built against that frozen contract as soon as the endpoint exists; it does not need to wait for every other domain's migration to finish. Workflow runs and the remaining domain migrations can proceed in parallel with the Content backend/UI.

This is a feasible, faster implementation strategy if:

- both RFCs are explicitly approved and their overlapping contract is frozen before coding;
- one owner controls shared pagination files and every other agent owns disjoint paths;
- the Postgres-at-million-entries benchmark is treated as a real gate, not skipped for speed;
- server and consuming client for each surface are completed together; and
- the whole campaign is not called done until all approved domains, client updates, tests and real-browser walks pass.

Multiple agents can reduce elapsed development time. They do not remove the need for sequential integration, review, benchmark and verification gates, and this evaluation does not guarantee completion in one model turn or by a specific date.

**Added prerequisite from the later surface evaluation:** routing page bindings and schema-defined `page` content entries currently share document type `page`. Split that ownership before Stage 2A builds its Content search/read model, so only real content entries are indexed and listed. It is evaluation-only and awaits approval; see the linked follow-up. Routes and Layouts should then adopt shared UX primitives as distinct workspaces, not be merged into the Entries table.

**Localization dependency:** if multi-locale Content UX is approved, decide the per-locale publication model before Stage 2A/3. The current row-level status cannot represent English published while French is still draft, and editing a published row can change live data immediately. The new draft/published read model must exist before locale tabs, locale-specific statuses and current/selected/all publish actions are shown. This extends the Content scope; it does not approve implementation.

## Recommended sequence

| Stage | Work | Why it has this position | Parallelism |
|---|---|---|---|
| **0. Freeze both proposals** | Owner approves or amends the UX decisions D1–D6 and pagination decisions P1–P6. Resolve their overlap into one content API contract: `limit`/`cursor`, `items`/`nextCursor`, allowed filters, sort options including relevance when searching, permissions and row DTO. | No implementation authority exists yet. Two independently written RFCs must not produce two content-list contracts. | Decision/contract freeze only; no implementation lane edits shared files before this. |
| **1. Shared pagination foundation** | Contracts schemas/types, server page parser/cursor codec/page builder, shared client request builder/typed parser/paging state/history helper, and the reusable conformance suite. | Every backend and client implementation depends on one definition of a page. A single owner here prevents eight different cursor formats. | One foundation lane owns shared files. Independent test scaffolding may follow its interface; no parallel edits to the same shared modules. |
| **2A. Content Postgres search/read model + admin list** | New schema/search projection and forward migration, schema-derived label/search text, stored `tsvector` + GIN, `pg_trgm` for fuzzy title matching, matching B-tree indexes, transactional maintenance on write, direct new admin list query using the shared cursor contract. No backfill or dual write. | This is the Content UI's backend. Search and pagination belong to the same read model: cursor position depends on the selected sort (updated time + id, or relevance + id). | Can run alongside 2B once Stage 1 types/codec API is fixed. This is a distinct content-backend lane, not part of generic pagination code. |
| **2B. Workflow runs and other domain migrations** | Migrate workflow runs from offset/total to cursor keyset with `startedAt`/id indexes and a separate count for overview metrics. Then sweep other collections and their client callers under P5. Keep `afterSeq` timeline polling specialized. | Workflow/docs/forms/runtime/orders/notifications/etc. are independent domain paths, not prerequisites for the Content UI. They can be converted in parallel without touching the Content lane's files. | Backend lanes split by domain after the shared contract is frozen. Client lanes update their corresponding API consumers; they should not edit the same shared client helper. |
| **3. Content UX implementation** | Full-width master list, search/type/status/folder/sort toolbar, Next/Previous from cursor history, page-local counts, dedicated full-canvas editor, copy and state handling from D1–D6. Use the shared client pager; no offset/total/old list path. | UI can start its shared layout/state work against the frozen page contract while 2A is being built, but it is only integrated and called working once the real search endpoint and client data path are available. | Content UX/client lane can overlap with 2B and the remaining backend sweep. It cannot edit 2A's backend files unless scoped into that lane. Do not polish the old page first. |
| **4. Integrated verification and completion** | Migrate/reset/recreate the dev database and seed where the new schema needs it. Run conformance and domain tests, client tests, typecheck/lint/build, query plans plus the representative 1M-entry benchmark, dual review, and real-browser walks for converted surfaces including Content search/filter/Next/Previous/editor round-trip. | These are quality/correctness gates for the whole campaign. Parallel agents can prepare tests and review lanes, but integration evidence must come from the merged final revision. | Review/test lanes run after implementation handoff; merge/fix loops are sequential at shared files. Full completion means all approved domains and client surfaces are converted, not a server-only or Content-only partial delivery. |

## Why pagination first

The Content page must render `items` and `nextCursor` from its first implementation. Building the visual redesign on today's offset/limit endpoint, the 200-row cap or `total` would force a rewrite and would leave the new UI unable to use scalable search paging.

The flow is therefore:

```text
approve/freeze
      │
      ▼
shared pagination foundation (server + client helpers + tests)
      │
      ├───────────────────────────┐
      ▼                           ▼
Content Postgres/search      Workflow runs + other domains
read model + admin list      adapters + their clients
      │
      ▼
Content UX/client on the real cursor contract
      │
      └───────────────────────────┘
                    │
                    ▼
       full gates + benchmark + live walks
```

Stages 2B and 3 are parallel workstreams on disjoint paths, not separate released products. The final closure still waits for both.

## Critical shared decisions to freeze before agents start

1. **One page shape:** request `limit` and opaque `cursor`; response `items` and `nextCursor`; no `offset`, `total`, `nextBefore`, `nextOffset` or dual mode in converted APIs.
2. **One cursor semantics:** self-contained encrypted position values, filter/search/sort binding, stable unique tie-breaker, matching index, `limit + 1`; changing page size allowed, changing query inputs resets or rejects the cursor.
3. **Content list contract:** the exact admin list endpoint, filter parameters, default order (recently updated) and search default order (relevance), row projection containing only what the grid needs, and folder/type/status semantics. These are the intersection of UX D4/D5 and pagination P1–P6.
4. **One owner for shared files:** pagination contracts/kernel primitives/client helper and the content migration/index definitions must not be edited concurrently by multiple lanes. Other agents import them and implement domain-specific adapters on disjoint paths.
5. **Client is inside each slice:** converting a server endpoint without updating its typed client request/state and UI consumer is incomplete, as required by pagination RFC §5.1.
6. **No compatibility/backfill:** one direct new version, callers/tests updated together, unused old methods removed. A schema migration with deliberate dev reset/recreate and seed is allowed and expected; it is not a compatibility path.

## Scale gate and what happens if it fails

The Content backend lane must measure a realistic large data distribution, including at least 1,000,000 entries in one tenant, filtered/sorted pages, selective and common search terms, deep cursors and concurrent writes. The RFC's suggested target is p95 ≤300 ms server query time for typical pages/selective searches at realistic admin concurrency, with inspected plans and index/write costs. This is a proposed bar, not a measured result.

If the benchmark fails:

- tune the projection, indexes, query or Postgres resources and re-measure;
- do not hide the failure by lowering page correctness or fetching everything in the client;
- do not start declaring the scale claim proven;
- if Postgres still cannot meet the agreed target, reopen only the server search-engine decision. The API page contract (`items` + `nextCursor`) and the Content UI should remain unchanged because the engine is behind the server boundary.

## What agents can and cannot speed up

| Can be parallelised, given disjoint write scope | Must stay coordinated or sequential |
|---|---|
| Domain-specific backend adapters and tests (Content read model, workflow runs, forms, runtime/orders, notifications, analytics, etc.). | Shared pagination contracts/types, cursor codec, kernel helpers and shared client pager: one owner/version at a time. |
| Client wire/actions/UI updates for domains once the shared client contract is frozen. | Schema/migration file ordering and integration into the composition root; one integrator merges those. |
| Independent test suites and later standards/spec reviews. | Final merged-tree gates, production build, 1M benchmark interpretation, real-browser walks, completion decision. |

The largest work is not only SQL: pagination RFC §7 lists many client surfaces to update and the client adoption requirements in §5.1 are binding. Treat client capacity as a first-class lane, not cleanup after backend work.

## Current verification and next action

- Verified at review time: both RFC files present with status **Proposed**; `main @ fefc2d1a`; working tree clean. The earlier unrelated workflow edits have since been committed by their writer and are not a current blocker.
- No product code, migration, index, schema, data or test was changed for this evaluation. Both RFCs remain unapproved proposals.
- **Next action:** owner reviews/approves or amends both proposals. After explicit approval and contract freeze, start Stage 1, then dispatch Stages 2A/2B on disjoint paths, then Content UX on the real contract. Until then: **do not implement.**
