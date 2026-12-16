# lead — Backend API pagination RFC (separate proposal)

**State:** pagination RFC written and committed; **awaiting owner approval; no product code started**
**Branch / SHA:** main @ `0fbf2568` (canonical three-word vocabulary; previous route clarification `bbc1bbbf`; original surface evaluation `991d5293`; pagination RFC `7ae64b55`; UX RFC `8bfa777e`)
**Owns:** `docs/2026-12-16/RFC-API-PAGINATION.md`, `docs/2026-12-16/IMPLEMENTATION-SEQUENCE.md`, `docs/2026-12-16/EVALUATION-CONTENT-SURFACES.md`, `docs/progress/lead-pagination-rfc.md`
**Updated:** 2026-12-16T10:58:59-05:00

## Done

- Wrote and committed the separate RFC `docs/2026-12-16/RFC-API-PAGINATION.md` at `ccd986af` (docs only; one file, 189 insertions).
- Audited existing pagination across backend route/kernel/contract code, with focus on workflow runs and content entries. No product code, schema, migration, index or data changed. Other writers' workflow edits were not staged or touched.
- Recommendation: one cursor (keyset) pagination contract for all growing server-side collections — request `limit`+`cursor`, response `items`+`nextCursor`, deterministic unique ordering with a matching index per supported sort, `limit + 1` query, opaque encrypted self-contained position bound to filter/search/sort. No offset/total in the standard page. No compatibility modes.
- Shared scope proposed: contract schemas in `packages/contracts`, server parser/codec/page builder in kernel, client cursor builder/history helper, one conformance suite against every adapter. Adapters retain domain-specific keyset SQL and indexes; no universal SQL abstraction.
- Workflow verdict: current run list is the strongest existing implementation (validated limit/max, deterministic startedAt+id order, memory parity) but `offset` + always-on `count(*)`/total is not best at scale and has shifting-page and count-consistency limits. RFC proposes migrating runs to cursor now, keeping `afterSeq` timeline live-tail as a specialized stream, adding a narrow `countRuns` for overview metrics, and bringing unbounded workflow/token lists under the same policy.
- Content verdict: existing list is worse (no ORDER BY, silent default 200/max500 cap, unread header heuristic, no UI paging). Its new read model uses the common cursor contract from the start; no cursor bolted onto old behavior.
- Additional audit findings recorded in RFC: forms submissions' `nextBefore` createdAt-only cursor skips equal-timestamp rows while ordering also by id; runtime instances/definitions load and slice in JS from a capped DB list; runtime/commerce cursor stores only an id and re-reads the boundary row, so deleting it empties the next page; replay has a good composite ClickHouse cursor but its own plain base64 shape; notifications, documents, webhooks, agent, analytics, storefront expose several other shapes.
- Owner clarification at `1136ac8c`: recorded prominently at the top of the pagination RFC that the pre-release dev product needs no backward compatibility — no versioned/legacy endpoints in parallel, compatibility methods/facades, old method names/aliases, deprecation/release rollover path, dual read/write or fallback modes, or data backfill. The contract, implementations, callers and tests change directly; a forward schema migration with dev reset/recreate and seed is allowed. This remains a design instruction only, **not implementation approval**.
- Commit `7ae64b55` adds client delivery as an explicit required part of the pagination RFC: a shared typed client request builder/parser and paging state/history helper, reset on filter/search/sort changes, stale-response protection, Next/Previous without offsets or totals, updating every consuming client API/UI with its server contract, client tests and browser walks. Server-only conversion is declared incomplete. Still **Proposed**, not approval and no product code changed.
- Commit `038332a9` creates `docs/2026-12-16/IMPLEMENTATION-SEQUENCE.md`: evaluation-only sequencing across both proposals. Verdict: pagination foundation first, Content Postgres/search model and endpoint next, Content UX after/staggered with it; workflow and other domains run parallel on disjoint paths. Records the overlap freeze, dependency graph, 1M Benchmark gate, no-compat/backfill rule, integration risks and what agents can/can't parallelise. Verified clean tree at `fefc2d1a` during evaluation; no product code changed and neither RFC is approved.
- Commit `991d5293` creates `docs/2026-12-16/EVALUATION-CONTENT-SURFACES.md` and adds its prerequisite note to the sequence evaluation. Verdict: Content entries, routing Pages, Layout templates and URL tree are different resources/jobs and should not be merged into one record table. They should share UX patterns/primitives under one Content-style navigation area (Entries / Routes / Layouts; URL mapping with Routes). Critical finding: routing Pages and content type `page` both currently use documents type `page`; `listRoutingPages` filters all type-page documents by `data.layoutRef` and `upsertPage` writes only `{layoutRef,contentRef}`. Recommend splitting routing storage from content entries before building the Content search projection, clean migration with no shim/backfill. Static review only; no runtime/data corruption verified and no product code changed.
- Commit `1f43e9c0` appends long-term rationale and alternatives to that evaluation: why polymorphic documents led to the collision, why one type value must own one invariant, how separation protects search/write rules/permissions/APIs/scale, guardrail for reserved content type names, and why UI grouping is a separate lower-confidence choice. Confidence: high on resource ownership separation; medium on exact `page_route` doc-kind vs dedicated table and navigation grouping. No product code changed.
- Commit `302f33c9` clarifies the preferred model: keep the shared `documents` table/infrastructure; give each document family a dedicated `type` with one owner/contract. `page_route` is a new reserved value in the existing `type` discriminator, not a new storage layer/table/service. The separate-table option is explicitly secondary/future-only if justified. This aligns with the original polymorphic-document architecture; the defect was reusing `page` for two semantic families. Still evaluation-only, no code changed.
- Commit `bbc1bbbf` refines operator terminology after owner question: **Route** is the URL mapping (path + locale -> page target), currently stored as `page_tree/main` / shown as “URL tree”. The binding-only record (`layoutRef`, `contentRef`) is a **page target**, not the whole route. A route row should present path, target, layout, content, status; binding-only UI becomes page targets (secondary/shared). Notes that naming alone doesn't make the single-document array independently paged: for scale, individually addressable route records in the shared document store are the clean target when justified. Evaluation-only, no code changed.
- Commit `0fbf2568` simplifies the vocabulary after owner found “page target” confusing. Canonical operator terms are now only **Content entry**, **Layout**, **Route**. Route is the complete path+locale -> Layout + optional Content concept. Retire “URL tree”, “routing page”, “page target”, “page binding” from the UI; do not add a page-target tab. Target storage: one reserved `route` document type in the shared documents store per route, replacing both binding-shaped `type:"page"` rows and the single `page_tree/main` array; shared binding reuse may stay internal only if later needed. Historical evaluation sections were aligned to this target vocabulary. Still evaluation only, no code changed.

## In flight

- None. Stop at owner approval gate. This RFC covers pagination only; the content UX RFC's D1–D6 remain separately proposed.

## Next

1. Owner approves or amends pagination RFC P1–P6. Do not implement before explicit approval.
2. After approval: create implementation lane record; build shared contract/parser/codec/page builder/client helper/conformance suite; migrate workflow runs and build content entries on it in one reviewed slice; then sweep other collections per RFC §7. No legacy offset fallback.

## Decisions

| Date | Decision | Options considered (incl. external precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-16 | Default pagination pattern — **proposed** | offset+limit; keyset cursor; hybrid both; client slicing; stateful snapshots | Keyset cursor with self-contained opaque encrypted positions | AIP-158 opaque page tokens, Postgres warns large OFFSET cost and requires unique ORDER BY, Contentful uses cursor for large sets; current workflow count+offset and forms timestamp cursor have correctness/cost problems | Not implemented until approval |
| 2026-12-16 | Shared boundary — **proposed** | one helper per domain; universal ORM pagination abstraction; shared protocol + adapter primitives | Shared contracts/parser/codec/page/client/tests; adapters supply keyset predicate + index | One wire contract and codec without pretending Postgres/ClickHouse/memory share a query engine | Can revisit after conformance results, before code |
| 2026-12-16 | Workflow runs — **proposed** | keep offset+total; new cursor page; support both | Migrate to common cursor page; no total; dedicated count for overview | Existing offset pattern is normal for small lists but not best for scale. Timeline `afterSeq` remains a separate live-tail semantic | Breaking dev cutover; no compatibility layer |
| 2026-12-16 | Total/count — **proposed** | exact total every page; no total in page; separate counts/estimates | No total in standard page | Repeated full count is costly and can disagree with row page; AIP/Contentful allow omitting; overview/forms metrics remain separate | Add separately designed count metric later if required |
| 2026-12-16 | Adoption/cutover — **proposed** | incremental shims/two modes/backward-compatible versions; clean breaking replacement | All growing collections use the standard; workflow runs and content first; old offset/total fields and methods removed together with clients | Owner explicitly requires no compatibility shims, methods or release paths in this pre-release dev product; avoids permanent compatibility and untested fallback branches | No data backfill needed to change a derived cursor |

## Gates

| Gate | Command | Exit | Result |
|---|---|---|---|
| RFC formatting | `node -e` line/trailing-whitespace/replacement-character check + `git diff --check -- docs/2026-12-16/RFC-API-PAGINATION.md` | 0 | 208 lines after client-scope addition; 0 trailing whitespace; 0 replacement characters; balanced fenced blocks |
| Sequencing document formatting | `node -e` line/trailing-whitespace/replacement-character check + `git diff --check -- docs/2026-12-16/IMPLEMENTATION-SEQUENCE.md` | 0 | 109 lines after surface-prereq note; 0 trailing whitespace; 0 replacement characters |
| Content-surfaces evaluation formatting | `node -e` line/trailing-whitespace/replacement-character check + `git diff --check -- docs/2026-12-16/EVALUATION-CONTENT-SURFACES.md` | 0 | 169 lines after simplified vocabulary; 0 trailing whitespace; 0 replacement characters |
| Product tests/typecheck/build | not run | — | RFC only; no product files changed; not claimed |
| Pagination/runtime concurrency/load tests | not run | — | all edge examples and scale statements are static code analysis/design proposals, not measured results |

## Evidence

- RFC: `docs/2026-12-16/RFC-API-PAGINATION.md` (file:line references throughout).
- Workflow code: `packages/contracts/src/workflows.ts:305-309,361-367`; `packages/server/src/domains/workflows/{store.ts:401-433,memory-store.ts:279-306,service.ts:216-219,ports.ts:279-283}`; `packages/server/src/domains/workflows/http/api.ts:414-467`; `packages/client/src/core/workflows/wire.ts:148-169`; `packages/client/src/admin/components/workflows/RunHistory.tsx:65,85-97,216-240`.
- Content code: `packages/server/src/domains/documents/http/routes/content.ts:55-73,220-240`; `packages/server/src/domains/documents/adapters/postgres.ts:244-262`; client `packages/client/src/documents/content-entries.ts:161-165`.
- Kernel helper: `packages/server/src/kernel/http/pagination.ts:15-41` (only numeric parser/fallback, no common contract). Audit found `parseLimitOffset` used by analytics/runtime, plus local implementations in forms, documents, notifications, webhooks, agent.
- Primary guidance read 2026-12-16: [Google AIP-158 Pagination](https://google.aip.dev/158), [PostgreSQL LIMIT and OFFSET](https://www.postgresql.org/docs/current/queries-limit.html), [Contentful collection/cursor guidance](https://www.contentful.com/developers/docs/references/content-delivery-api/). `web_search` was unavailable (quota); official pages fetched directly with `read_page`.
- Commit `ccd986af` is docs-only. Unrelated workflow files in the shared working tree remain uncommitted and were not included.
- Commit `1136ac8c` adds the explicit owner no-backward-compatibility/direct-replacement direction to the pagination RFC (docs only; 5 insertions, 3 deletions). No product code was written or changed.
- Sequencing evaluation: `docs/2026-12-16/IMPLEMENTATION-SEQUENCE.md` at `038332a9`. Verified main `fefc2d1a` with clean tree before writing; both RFCs `Proposed`. No test/build was run because only documentation changed.
- Content surfaces evaluation: `docs/2026-12-16/EVALUATION-CONTENT-SURFACES.md` at `991d5293`, static inspection on clean `a6542179`. No test/build or runtime walk was run for this evaluation-only docs change; structural collision source refs are in the document.

## Blockers

- Owner approval is the explicit gate from the original instruction (“only code after I approve”). Not an external blocker.

## Resume here

> Start from `0fbf2568` on `main`. Read `docs/2026-12-16/IMPLEMENTATION-SEQUENCE.md`, `EVALUATION-CONTENT-SURFACES.md`, the pagination RFC and the Content UX review. Get explicit approval/amendments before coding; no implementation goal is active. Canonical terms: Content entries (authored schema data), Routes (public path/locale with Layout + optional content), Layouts. A reserved `route` document in the shared documents store replaces the overloaded `page` binding + `page_tree` array; no page-target UI concept. If approved, resolve the page/content collision before Stage 2A search projection and treat Routes/Layouts UX as separately approved workspaces sharing primitives. Do not implement from this evaluation alone.
