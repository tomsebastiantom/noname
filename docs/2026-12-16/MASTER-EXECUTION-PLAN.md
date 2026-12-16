# Master execution plan — pagination, document ownership, localized publishing, search and Content UX

**Status:** **Proposed execution plan only. Neither the plan nor the referenced RFCs/evaluations approve implementation. No product code is being changed now.**
**Date:** 2026-12-16 (America/New_York).
**Verified baseline:** clean `main @ 70711dc0`.
**Planning inputs:**
- [Pagination RFC](./RFC-API-PAGINATION.md) — P1–P6 (cursor contract, shared server/client implementation, all-domain adoption, no compatibility/backfill).
- [Content entries UX review](./UX-REVIEW-CONTENT-ENTRIES.md) — D1–D6 (Entries master list, full-canvas layout, dedicated editor, Postgres-first search, scope).
- [Content surfaces evaluation](./EVALUATION-CONTENT-SURFACES.md) — shared `documents` store with dedicated owned types; canonical operator terms **Entries / Routes / Layouts**; Routes as path + locale + layout + optional content, one reserved `route` record per path/locale.
- [Localized publishing evaluation](./EVALUATION-LOCALIZED-PUBLISHING.md) — one entry, locale tabs, persistent per-locale draft/published state, explicit publish scope, shared fields apply across locales.
- [Earlier sequencing rationale](./IMPLEMENTATION-SEQUENCE.md) — confirms pagination foundation first and non-waterfall fan-out.

## 1. Objective and completion boundary

Deliver **one complete, reviewed, verified version** that covers all approved work:

1. One shared server-side cursor pagination contract and client helper, adopted by every growing API collection and its consuming client surface.
2. Clean shared-document ownership: schema-defined content entries and platform document kinds have dedicated types; routing is no longer overloaded with content `page`; Routes are a first-class platform resource.
3. Persistent draft/published behavior for localized content, with per-locale selection and truthful public reads.
4. Postgres-backed search/read model for the Content entries workspace; no external search engine or AI search in v1 unless a later measured decision changes it.
5. Entries UX (full-canvas list, search/filter/sort, cursor paging, dedicated full-width editor, locale tabs and publish scope).
6. Routes and Layouts as separate, coherent workspaces sharing the same UX primitives.
7. All remaining in-scope domain pagination migrations, including their clients, with obsolete pagination shapes/helpers removed.

This is one campaign with **internal waves and multiple reviewable commits**, not a sequence of separately released partial products. A lane is not done because it merged; the campaign is done only when all workstreams below pass the final gates on the merged revision.

**Non-negotiables:** pre-release direct replacement; no old/new API coexistence, shims, compatibility methods, dual read/write, deprecation/release path or backfill. Forward migrations plus deliberate dev database reset/recreate and seed are allowed. No product code starts until the owner approves the precise scope.

## 2. Decisions to freeze at the approval gate

Record owner approval/amendments for each before dispatching implementation agents:

| Ref | Decision to approve | Already proposed in |
|---|---|---|
| **A** | Cursor keyset pagination is the one backend contract: `limit`+opaque `cursor` → `items`+`nextCursor`; no offset/total/nextBefore/nextOffset in converted APIs; server + client are one delivery slice. | Pagination P1–P6 |
| **B** | Shared `documents` storage remains; every document family gets one dedicated reserved `type`; platform kind names cannot be registered as tenant content types. | Content surfaces evaluation |
| **C** | Canonical operator model is **Content entries / Routes / Layouts**. Routes are path+locale with layout+optional content. One reserved `route` document per route. Retire page-binding and page-tree array shapes; no `page target` navigation. | Content surfaces evaluation (latest naming) |
| **D** | One logical localized entry; persistent draft vs published state per locale (shared fields handled across locales); locale tabs plus Publish scope current/selected/all. Public reads only published values. | Localized publishing evaluation |
| **E** | Postgres-first Content admin search on a new read model: schema-derived text, `tsvector`/GIN + selective `pg_trgm`, indexed filters/sort/cursor. Validate at scale. No external engine/AI in v1. | Content UX D5; pagination P1–P6 |
| **F** | First Content UX scope D1–D6 plus the approved localization extensions; Routes/Layouts UX and all-domain pagination sweep included only if explicitly accepted into this execution. Saved views, bulk actions, CSV export, arbitrary type columns, extra search engines/AI remain out. | Content UX D6; surface evaluation |
| **G** | Direct new version only: no compatibility/backfill; forward schema migrations may require cleared/seeded dev database. | Owner direction in both RFCs |

If the owner approves only part, update this plan before dispatch. Do not silently let an implementation agent broaden or narrow the scope.

## 3. Architecture / write-scope guardrails

- **One owner per shared file set.** Shared contracts, cursor codec/kernel, shared client pager, document schema/migrations and composition wiring are integration hotspots. Only the named owner edits them; other lanes import/use them. Integrator merges one lane at a time into clean main.
- **Documents remain shared infrastructure.** Do not create a microservice or table per content type. Keep one envelope/versioning/status infrastructure; use dedicated reserved types and one owning service/validator per family.
- **Routes are plain records, not a new infrastructure layer.** A `route` document contains normalized path/locale plus layout/content references, ownership/status/timestamps. Bulk page-level data is not stored in a single mutable array. No new “page target” user concept.
- **Drafting and publishing are separate from CRUD save.** One row-level `status` cannot be the source of truth for localized publication. Public reads use only explicitly published locale values.
- **Search and pagination do not move into the client or a search vendor.** The new list query/filter/sort/cursor and access checks run on the server. A search engine remains a server-side implementation choice behind the API.
- **Delete what is replaced.** After merged replacement, remove old pagination helpers/contracts/fields, old page_tree/binding paths, old admin routes/UI branches and obsolete tests. No compatibility flags or old/new read paths.
- **No unbounded in-memory result then slice.** Every converted collection must execute filter/sort/keyset in its store with a matching index and prove the query plan where relevant.
- **No stale runtime assumptions.** Migration reset/reseed and stack restart belong to integration after schema changes; test data never contains both old and new shapes to make a green result.

### 3.1 Coordinator-only compute, stack and resource budget

Agents share this machine's CPU and RAM; eight agent slots do not mean eight independent computers. On the current 4-core / 16 GB development host:

- **Only the coordinator/lead runs or controls shared infrastructure.** That includes starting, restarting or stopping the API/edge/client stack, running migrations, resetting or seeding the database, starting browser/devtools sessions, running the full test suite/typecheck/lint/build, and running the scale benchmark or final live walks. Lanes never start their own server, watcher, database, browser or dev stack to make a check pass.
- **Processes to watch:** `scripts/dev.mjs` starts the API (`pnpm --filter @noname/server dev`, `tsx watch src/index.ts`) with `RUN_WORKERS=true`. For this checkout the API port comes from `.env` `PORT` and is currently **3300**. API routes, background workers and scheduler share that Node process. The edge worker (`wrangler dev`, port 8787) and client (`rspack serve`, port 5173) are separate processes. CPU/RAM contention in the API process can slow or fail unrelated checks; do not duplicate it.
- **Heavy-work budget:** at most **two scoped CPU-heavy commands in total** across all lanes at once, coordinated by the lead (a heavy-job lease/queue in run state). Full-tree commands (`pnpm verify`, full typecheck/test/build), the 1M benchmark and final browser runs are **exclusive**: no lane test, build, watcher stress or other heavy job runs alongside them. A lane runs only the targeted checks named in its brief, one heavy command at a time unless the coordinator assigns a slot.
- **No live evidence while writers are active.** The API watcher reloads on source edits and can drop requests during restart. Agents must not claim live-test results from the shared stack while shared files are changing. For final gates/benchmark, pause unnecessary watchers/browsers as needed; then restart once from the merged revision and run live walks with writers stopped.
- **Track the budget as evidence:** coordinator records who owns each heavy slot, what command runs, approximate memory/CPU pressure or timeout behavior, exit code and when the slot is released. If the API becomes unhealthy, isolate infrastructure contention before treating it as a product defect; retry only after a fresh read confirms readiness. Never edit another lane's files or kill another writer's processes to free capacity.
- **Code review and live e2e are gates, not optional cleanup:** every lane receives standards + spec/DDD review; the final merged revision receives both reviews plus real-browser end-to-end walks and full gates. A review finding blocks merge/completion until fixed and rechecked. No skipping for speed and calling the residual risk accepted.

## 4. Workstreams and dependency graph

Legend: **FND** shared pagination foundation; **MODEL** routing/document ownership; **LOCALE** localized draft/publish; **SEARCH** Postgres search/read model; **ENTRIES-API** admin list query; **ENTRIES-UI** Content UX; **ROUTES/L** Routes and Layouts; **SWEEP** remaining pagination domains.

```text
owner approval / decision freeze
          │
          ├───────────────────────────────┐
          ▼                               ▼
  FND: shared pagination          MODEL: dedicated document types
  contracts/server/client/tests   route records; page ownership fixed
          │                               │
          │                    ┌──────────┴─────────────┐
          │                    ▼                        ▼
          │              LOCALE: draft/publish    ROUTES/L: Routes admin/API
          │              per-locale model         + Layouts shared patterns
          │                    │
          │                    ▼
          │              SEARCH + ENTRIES-API
          │              (Postgres projection, indexed search, cursor list)
          │                    │
          │                    ▼
          │              ENTRIES-UI: list/toolbar/editor/locale tabs/publish scope
          │
          ├──────────────► SWEEP: workflow runs, forms, runtime/orders, notifications,
          │                       documents/analytics/storefront, other domains + clients
          │
          ▼                               ▼
    cross-domain review + benchmark + merge gates + real-browser acceptance walks
          │
          ▼
        one COMPLETE, verified version (after ALL approved lanes finish)
```

**Critical path to a usable Content workspace:** FND → MODEL → LOCALE → SEARCH/ENTRIES-API → ENTRIES-UI. No UI agent should polish a mock over an unfrozen contract and call it done; read-only fixture work may start once the interface is frozen.

**What can run in parallel:**
- FND and MODEL may proceed concurrently because they own disjoint files; the integrator merges both before dependent work.
- Once FND is merged, SWEEP can start immediately (workflow runs is the first exemplar, then domain groups). It does not block Content UI.
- Once MODEL is merged, the Routes API/client work can proceed in its own workspace while LOCALE is implemented.
- Once FND and MODEL are stable, Layouts list/UX or route UX may proceed independently from LOCALE; their admin API must use the shared cursor/client contract.
- After LOCALE is merged, SEARCH/ENTRIES-API begins; ENTRIES-UI can build contracts/fixtures against the frozen endpoint while backend query work is finishing but integration/walk waits for the real API.
- After FND, SWEEP client lanes can run alongside backend lanes within separate domains; each converted surface must have both halves before its work item is complete.

**Hard dependencies that cannot be parallelised:**
- LOCALE needs MODEL's final document kinds/ownership boundary first (both change content persistence/schema and both touch shared domain files).
- SEARCH needs LOCALE's final draft/published model; otherwise it indexes shapes/publication states that are about to change.
- ENTRIES-UI needs search/list API behavior and published-locale UX semantics from the above, not an older offset endpoint.
- Routes admin API needs the reserved `route` document model; cannot be built against overloaded `page` rows.
- Final completion needs every approved SWEEP domain/client and all final gates, even when independent of the Content critical path.

## 5. Ordered lane plan

### Wave 0 — approval and contract freeze (no implementation agent)

Owner approves/amends the decisions in §2. Integrator pins an implementation backlog (IDs, owners, paths), records decisions and resolves exact names/interfaces: page-size bounds, cursor crypto/key config, error codes for invalid cursor/limit, locale publication representation, default publish selection/shared-field rule. Confirm baseline clean and stop other writers on affected files. Write a run-scoped state file/lease if using the backlog coordinator protocol.

**Exit:** explicit approval recorded; no code changes before this.

### Wave 1 — foundations

| Lane | Scope / files (conceptual) | Dependencies | Exit criteria |
|---|---|---|---|
| **L1 — FND shared pagination** (one owner) | `packages/contracts` page schemas/types; `kernel/http/pagination` parser/codec/page builder; shared client request/state/history helper; conformance test suite. | Wave 0 | Unit/contract tests: keyset order/ties, limit+1, opaque encrypted bound cursor, invalid inputs, tamper/wrong-filter 400; client helper reset/stale/Next/Previous tests. No per-domain bespoke cursor helpers. |
| **L2 — MODEL document ownership and Routes backend** (one document-domain owner) | Shared document kind registry/namespace guard; schema/migration and services for reserved `route` documents (path/locale, layout/content refs, status); resolver query/indexes; remove binding-shaped `type:"page"` and `page_tree/main` shapes; update seeds/contracts/route API tests. | Wave 0; can run alongside L1 (disjoint write scope) | Content `page` entries and routing records cannot alias; path lookup by org/locale/status is indexed; route create/edit/read atomic/unique; no old read/write fallback; tests cover collision gone and storefront route resolution. |

**Integrator checkpoint:** merge L1 then L2 (or reverse if dependency-free verified); full typecheck/contracts/scoped tests on merged main; tag merged revisions. No SWEEP or UI lane is dispatched against unmerged assumptions.

### Wave 2 — after foundations; maximum useful parallelism

| Lane | Scope | Dependencies | Exit criteria |
|---|---|---|---|
| **L3 — LOCALE publishing model + content APIs** (one high-risk lane; backend first, then its client wire) | Shared content entry draft vs published representation per locale; immutable published slices/version refs as chosen in plan; publish selected/all operations; shared-field publication rules; per-locale validation; optimistic revision; public storefront read path uses published locales only; migrations/seeds/tests; admin permissions unchanged. | L2 merged; L1 contract available for any list APIs | Tests prove save draft never changes live; publishing selected locale updates only that locale's published localized state; shared-field changes apply by approved rule; draft/fallback never leaks; concurrent publish/fresh revision handled. |
| **L4 — WORKFLOW-RUNS exemplar** (small backend/client lane) | Migrate `GET /api/workflows/runs` and `RunHistory`: cursor/query/response `items`+`nextCursor`, memory + Postgres keyset, indexes, remove count from list, add dedicated count for admin overview, update client pager/UI tests. | L1 merged. Can run parallel to L2/L3 (workflow files only). | Cursor walk with tie/head insert; delete boundary row; no total-based Next; overview count still correct; no `offset` in workflow run contract/client. |
| **L5 — SWEEP group A (forms + notifications)** | Correct forms composite cursor (fix timestamp ties), paginate notification inbox/deliveries/contacts/scheduled as applicable, update client callers/UI/tests to shared contract. | L1 merged; dispatch after lane slots free / integrator confirms no file conflict with L3 | Every converted endpoint has opaque cursor and indexed keyset; forms paging size 1 across equal timestamps returns all rows once; client old fields gone. |
| **L6 — ROUTES + LAYOUTS admin API/client foundation** (could split into two lanes after MODEL) | Routes list/detail client and admin workspace: Path, Locale, Layout, Content, Status, Updated; search/filter/cursor via shared client. Layouts list standard cursor API + shell/table alignment. Dedicated route/layout editors, selectors not raw refs. | L1 + L2 merged. Runs parallel to L3/L4/L5; scope disjoint from LOCALE/search. | Route CRUD/search/pager and Layouts paging as applicable pass contract/client tests; no page-target UI, no URL-tree label; editors refer to existing route records; real-browser walk when merged. |
| **L7 — SWEEP group B (runtime instances/definitions + commerce orders)** | Replace JS slicing with store query; emit shared self-contained cursor by sort expression/id; commerce capability uses same; update clients. | L1 merged; FND client helper | No load-all-then-slice; delete boundary row still works; order/runtime walk; no old plain-id cursors. |
| **L8 — SWEEP group C** | Analytics events/replay envelope, documents ops/assets/snapshots, storefront content, schedules + clients. | L1 merged | Converted APIs cursor-only; allowed specialized feeds (workflow `afterSeq`) retained; no unbounded JSON arrays; visible storefront list pagination works. |
| **L9 — SWEEP group D** | Agent tasks/drafts, evidence/audit, webhooks/outbound, remaining growing lists + clients. | L1 merged | All identified growing collections converted or documented with hard product bound; old fields/helpers removed. |

At the real 8-agent limit, do not run all of L3–L9 simultaneously unless every write set is verified disjoint and reviewer/integrator bandwidth exists. A practical batch is L3 + L4 + L5 + L6, then L7–L9 plus content follow-on lanes. This is capacity planning, not permission to reduce completed scope.

### Wave 3 — Content search/API and UX, after L3

| Lane | Scope | Dependencies | Exit criteria |
|---|---|---|---|
| **L10 — SEARCH + ENTRIES-API** (backend) | New Postgres search projection/read model for real content entries only; schema-derived labels/searchable text (`tsvector` + GIN, selective `pg_trgm`); indexes for filters/sort; transactional/incremental maintenance tied to draft/published lifecycle; admin list endpoint with `limit`/cursor/search/type/status/folder/sort; slim DTO. Decide/read-model rule for public search separately so drafts are never indexed/read publicly. | L1 contract + L2 ownership + L3 published model. Can run alongside Wave 2 lanes. | Contract tests for filters/search/sort/cursor; 1M realistic-entry benchmark query plan/p95 proposal agreed; no drafts in public projection; page query not count-per-keystroke; admin list result shape is cursor-only. |
| **L11 — ENTRIES-UI** (client UX, one lane) | `AdminContent` full-width cursor list and toolbar (search/type/status/folder/sort), loading/empty/error, URL state, dedicated full-canvas editor, locale tabs, shared-fields section, per-locale status, publish dialog current/selected/all, safe draft-save, copy labels. Integrate shared client pager only. | L1,L2,L3,L10 contracts. Can work on static design/fixtures after API contract freeze; real integration after L3/L10 merged. | Unit/component/client tests for paging reset/stale, locale switching/validation/publish scope, shared-field warning, no old fields. Browser walk search/filter/Next/Previous→editor→locales→publish selected/all→storefront locale read; no draft or unpublished locale visible live. |
| **L12 — ROUTES/LAYOUTS UI completion** (parallel with L11, disjoint UI components) | Finish visual/UX alignment and browser validation for Routes/Layouts after L6 backend/client; no content schema or page-route edits from this lane. | L6 merged; L1 client helper | Real-browser route path/layout/content edit and storefront resolution; layout list/edit opens correctly; both share paged list patterns only where appropriate. |

**Ordering note:** content UX work (L11) starts only after L10 is usable; earlier L6 handles Routes/Layouts independently. Benchmark is a gate on L10 before calling scale solved; failure loops back to L10 query/index tuning (or reopens search-engine decision) without rewriting the UI contract.

### Wave 4 — integration, review and closure (after all approved lanes)

1. **Integrate:** merge every approved lane into main sequentially; verify no old compatibility paths/fields remain; review final diff as a whole.
2. **Migrate/seed:** apply new forward migrations to a deliberately reset dev database; seed fresh; restart stack from merged head if boot/auth/storage/contracts/edge changed.
3. **Gates:** scoped suites already green per lane; run full `pnpm check:contracts`, `pnpm check`, workspace typecheck/build, full tests, any contract/import/layering guards. Zero failures; no claimed check without command/exit.
4. **Benchmark:** run the representative ≥1M-entry Postgres workload with concurrent writes/queries; record p95/p99, plans/index/write cost. Update decision record if it fails.
5. **Reviews (mandatory):** parallel standards and spec/DDD reviews on the final revision; fix root-cause findings and rerun affected gates; no new unreviewed changes after sign-off. Review cannot be skipped for schedule; an unreviewed revision is not done.
6. **Live walks:** DSH sidebar browser on the merged revision. Cover at minimum workflow runs; content list filter/search/sort/Next/Previous; editor save draft not live; locale tabs, publish current/selected/all, shared field rule, fallback/published-only public read; Routes path/route/layout resolution; Layouts editing; Forms tie case; representative other converted surfaces. Record screenshots/text/URLs and honest limitations.
7. **Close:** progress ledger + run state current, final SHA/remote verified, full diff reviewed, scratch/state archived, closure doc written. Only then call it complete.

## 6. Roles and ownership for agents

- **Integrator/coordinator (lead):** owns decisions, backlog, shared file locks, merge order, stack, heavy-work budget, full gates, final walks; sole operator of the shared API/edge/client processes and full-tree/benchmark commands (§3.1); does not let two lanes edit same shared file or exceed the compute budget.
- **FND owner:** shared pagination contracts/codec/server+client helpers/conformance suite. No other agent edits those modules. Adapters import the agreed helpers.
- **Document-domain owner:** shared documents/type namespace, `route` replacing page routing shapes, migration/seeds/resolver. No UI agent edits backend route storage.
- **LOCALE owner:** content draft/publication model and its API/client wire; close coordination with FND only at typed client contract boundary.
- **SWEEP lane owners:** one domain group each, both backend and its client binding; no shared helper edits.
- **UI lane owners:** L11/L12 separate components and test files; use shared client helper; do not write backend files unless lane brief includes them.
- **Independent reviewers:** standards + spec/DDD; reviewers do not merge their own work; coordinator resolves.

Each lane gets a short brief with exact allowed paths, source refs, parent-failing tests to add, commands, and owned progress file. Shared write sets are frozen; work is in worktrees only if concurrent lanes need isolation (max three reusable).

## 7. Verification and acceptance gates

| Gate | Applied to | Pass condition |
|---|---|---|
| Pagination conformance | L1 + every converted adapter/client | The shared suite passes for each adapter; typed client builder/parser/pager tests pass; invalid/tampered/wrong-query cursor → 400 `INVALID_CURSOR`, invalid limit named 400; no offset/default fallback. |
| Model invariants | L2 + subsequent content/search | No routing row with `type:"page"`; route path lookup index/unique constraint; public storefront resolves route → layout/content; tenant content-type registration rejects reserved kinds. |
| Localized publication | L3/L10/L11 | Draft edits never change published read; selected locale only changes chosen published slice(s); shared fields follow explicit all-locales rule; required/missing validation per locale; fallback never reads drafts; concurrency prevents stale publish. |
| Search/read-model scale | L10 | Filters/search/sort/cursor SQL use intended indexes; 1M benchmark meets approved targets; public search/read excludes drafts; admin search only real entries; count-free paging. |
| All client surfaces | L4/L5/L6/L7/L8/L9/L11/L12 | Old offset/total/nextBefore/nextOffset params gone; every converted server surface's consuming client updated; Previous/cursor history, stale-reset and error states tested. |
| Full release gate | Wave 4 | `pnpm check:contracts`, `pnpm check`, workspace typecheck/tests/build all exit 0; no skipped claims/unresolved P0/P1. `scripts/verify-ui.mjs` is not assumed available per 2026-12-14 owner removal — use actual browser walk on the current build. |
| Live UX walk | Wave 4 | All critical journeys in §5 Wave 4 observed on merged build with real browser; fresh seed, no manual hidden fixes; limitations recorded honestly. |

## 8. Definition of done

- [ ] Owner-approved scope/decisions recorded; no unapproved extra features included.
- [ ] Shared pagination implemented once, documented, tested; all approved backend collections and their clients use it; old modes/methods removed; no shims/backfill.
- [ ] Shared documents with dedicated types and reserved namespace; `route` replaces overloaded page routing and page_tree array; path lookup unique/indexed.
- [ ] Per-locale draft/published model and UX; Save Draft ≠ Publish; scope current/selected/all; shared-field rule honored; public reads only published locale values.
- [ ] Content list/search API on Postgres projection with filtered/sorted cursor and scale benchmark; Entries UX built on real API with dedicated editor and locale tabs/publish dialog.
- [ ] Routes and Layouts workspaces updated if in approved scope; terminology is Entries/Routes/Layouts only; no page-target/URL-tree navigation.
- [ ] All other approved domain/client pagination migrated; tests prove full collection walk, no duplicates/gaps, tied sort keys; specialized `afterSeq` timeline remains intentionally separate.
- [ ] Full clean checks/build; dual review signed off; real-browser walks from merged SHA recorded; progress/coordinator state current; pushed to main or recorded commit SHA. No partial claim.

## 9. Immediate next step

**No implementation lane is authorized by this document.** Owner must explicitly approve this combined scope/order and decisions A–G (or mark changes). After approval, the coordinator pins the backlog, creates the run-scoped state, and dispatches Wave 1: FND shared pagination foundation and MODEL document/route ownership in parallel. Do not start with UI polish, search infrastructure, or an all-domain sweep before those foundations are accepted.
