# RFC — One server-side pagination contract for Noname APIs

**Status:** **Proposed for owner approval.** Review and recommendation only; no product code, API, schema, index or data has been changed for this RFC. Implementation waits for explicit approval.
**Baseline:** `main @ dee1a086`, reviewed 2026-12-16. The working tree also contains another writer's uncommitted workflow UI edits; they were not touched.
**Related:** [Content entries UX review](./UX-REVIEW-CONTENT-ENTRIES.md) — D4 specified the content list's cursor requirement; this RFC generalises it into one backend pattern and examines whether the existing workflow implementation should follow it.

**Owner direction — pre-release, direct replacement:** We are developing a pre-release product and do not need backward compatibility for pagination. Do not plan or build backward-compatible API versions, old/new API coexistence, compatibility methods or facades, old method names/aliases, deprecation windows, release rollover paths, dual read/write modes, fallback paths or data backfill. Change the pagination contract, implementations, callers and tests directly; a development database may be reset/recreated and seeded where a schema change needs it. This is a design constraint on the proposal only — it is not approval to implement.

**Client delivery is in scope:** The implementation is not complete when only the server returns cursor pages. Updating the client request/state setup and every consuming UI/data layer to the new pagination contract is a required part of the same implementation — not a follow-up. The client obligations are specified in §5.1 and the acceptance gates in §9.

## Short answer

Yes — use **one server-side cursor (keyset) pagination contract for every growing collection API**. The browser sends a page size and an opaque continuation cursor; the server applies permissions, filters, ordering and the keyset position in the store, returns at most one page plus the next cursor, and never returns the whole collection for the client to slice.

The existing workflow run pagination is the most complete current implementation, but it is **offset + limit + an exact total count**. That is acceptable for a small list; it is not the best pattern for a large, growing list. Move it to the same standard as content rather than copying its offset API into content.

This RFC proposes six decisions, **P1–P6**, below. It also identifies concrete placeholders that are not real server-side pagination and should be removed during the rollout rather than preserved for compatibility.

---

## 1. What exists today — audit

The repository has a small helper at `packages/server/src/kernel/http/pagination.ts`, but it is only an `offset`/`limit` string parser. It can silently replace an invalid value with a default and cap an oversized limit. There is no shared page envelope, cursor codec, keyset helper or conformance suite. Domains have therefore hand-built different contracts.

### 1.1 Workflow run history — the most complete implementation, with offset limits

- `GET /api/workflows/runs` accepts `limit` (default 50, max 200), `offset`, `workflowId` and `status` through `workflowRunListQuerySchema` (`packages/contracts/src/workflows.ts:361-367`).
- The Postgres store orders by `startedAt DESC, id DESC`, applies `limit`/`offset`, and runs a second `count(*)` query for the same filter (`packages/server/src/domains/workflows/store.ts:401-433`). The memory store mirrors the slicing and ordering.
- The response is `{ runs, total }` (`workflows.ts:305-309`). `RunHistory.tsx` computes `offset = page * 50`, renders “showing start–end of total”, disables Next from `(page + 1) * PAGE_SIZE >= total`, and resets to page 0 when filters submit (`RunHistory.tsx:65,85-97,216-240`). The client wire helper sends `offset` too (`core/workflows/wire.ts:148-169`).
- `GET /api/workflows/runs/:id/events` is already a different, valid thing: an incremental timeline poll ordered by append-only `seq`, with exclusive `afterSeq`, a bound and `hasMore` (`workflows.ts:335-359`). Do **not** force this stream into the list page envelope.
- `GET /api/workflows` returns every workflow (unbounded). `GET /api/workflows/tokens` returns at most 200 newest-first document rows but provides no page metadata; its comment names adding offset as the future remedy (`workflows/token-store.ts:33-40`). There is no shared policy for these two management lists either.

**What is good:** deterministic ordering (including an id tie-breaker), real query-level slicing, validated bounded page size, matching memory implementation, filter-aware UI reset.
**Why it is still not the final pattern:** the database computes and discards every row before the offset even on a deep page; the separate count scans/counts every matching run on every page and is not one snapshot with the row query. An insert at the head shifts all offsets, producing duplicates or omissions as the operator moves Next. At millions of runs, both the skip and the repeated exact count become the cost. The response also makes exact totals look trustworthy when two concurrent queries can disagree.

### 1.2 Content entries — incomplete, not a base to copy

`GET /api/documents/:type` reads `limit` (default 200, max 500) and `offset` in its route, calls `listDocuments`, and returns a bare entry array plus `x-content-limit`, `x-content-offset` and `x-content-truncated` headers (`packages/server/src/domains/documents/http/routes/content.ts:55-73,220-240`). The Postgres list has no `ORDER BY` (`adapters/postgres.ts:244-262`), the client sends no limit and ignores the truncation header, and the UI has no paging controls. A result count equal to the limit is guessed as truncated. Separately, `/:type/search` is capped at 50 without a page contract.

The new content entries read model in the [UX review](./UX-REVIEW-CONTENT-ENTRIES.md) must therefore adopt this RFC from the start. Do not add a cursor to the old route and leave its ordering/slicing problems behind.

### 1.3 The rest of the backend — several incompatible shapes and real edge bugs

| Area / endpoint | Current implementation | Assessment |
|---|---|---|
| Forms submissions: `GET /api/forms/:formId/submissions` | `limit` + `before`/`nextBefore`; service fetches `limit + 1` (`forms/submissions.service.ts:1299-1359`). Store orders by `createdAt DESC, id DESC` (`forms/adapters/postgres.ts:319-326`). | **Correctness bug.** The cursor is only `createdAt` and the predicate is strict `created_at < before` (`:303`). Two rows with the same timestamp straddling a page boundary mean the second is skipped. It is also a readable timestamp, not an opaque position. Fix with a composite keyset cursor. Keep domain counts as metadata, not a page total. |
| Runtime instances/definitions: `GET /api/runtime/instances`, `/definitions` | Uses `parseLimitOffset`, then loads `listInstances`/`listDefinitions(orgId)` and slices the in-memory array (`runtime/http/routes/instances.ts:249-269`; `definitions.ts:15-28`). Response is a bare array. | **Not server-side paging.** `listInstances` itself stops at 200 database rows (`runtime/adapters/postgres.ts:214-221`), then cart visibility filters in JS. Data volume and filtering happen in the wrong layer. Must become store-level filtering + keyset query. |
| Runtime `searchInstances` / commerce `commerce.orders.search` | `items` + `nextCursor`, limit+1, composite order by date expression then id (`runtime/adapters/postgres.ts:296-324`). Cursor contains **only the row id**; later query looks the row up again by id to recover the position (`:398-415`). | Shape is close to the recommendation, but position is not self-contained: deleting the boundary row makes the subquery find nothing and the next page appears empty. Cursor is plain base64 JSON and is not tied to filters/sort. Fix the shared implementation and migrate orders. |
| Analytics replay: `GET /api/analytics/replay/sessions` | `sessions` + `nextCursor`, limit+1, `(max(timestamp), sessionId)` keyset in ClickHouse (`analytics/adapters/clickhouse.ts:566-620`). Invalid cursor returns 400 (`http/routes/replay.ts:89-93`). | Closest current implementation: good composite position and server-side selection. Reuse the lesson, but replace its private base64 codec/field names with the common codec and envelope. Retention/storage metadata may remain extra response fields. |
| Analytics events; notifications deliveries/inbox/contacts; documents ops/assets/snapshots; webhook deliveries; agent tasks/drafts | Each has a local combination of `limit` only, `limit`+`offset`, a hard cap, a truncated list, or no paging. Envelopes are inconsistent: bare arrays, `{events}`, `{ops}`, `{runs}`, `{sessions}`, `items` etc. | Convert growing collections during the sweep. `limit`-only is a top-N cap, not a way to reach the next page. A hard 200/500 cap must not masquerade as complete pagination. |
| Storefront published content | `limit`/`offset` plus `nextOffset` (`documents/http/routes/storefront-content.ts:110-133`; `contracts/documents.ts:224-230`). | One more public-facing contract. Move to the same keyset standard when its consumer is migrated; do not support two modes indefinitely. |

The audit confirms the problem is architectural: some routes use the kernel numeric parser, some hand-parse, some hand-slice, and several invent their own cursor. Fixing one service locally will not stop the next endpoint from recreating the inconsistency.

## 2. What good pagination guidance says

- **Google AIP-158, Pagination** recommends paginating collections from the outset (adding it later breaks clients), a bounded optional page size, an opaque page token, all other query arguments matching the token, and the continuation token as the way to know another page exists. It allows a total only as optional, potentially estimated data. It also stresses page tokens are not authorization and in-memory slicing of the entire collection is only a temporary/bounded initial measure ([AIP-158](https://google.aip.dev/158)). AIP's warning about breaking published clients is why we do the direct breaking change now, while pre-release and before external consumers depend on pagination; we do not need a compatibility-release path.
- **PostgreSQL's LIMIT/OFFSET documentation** explicitly says large offsets can be inefficient because skipped rows still have to be computed, and that a unique `ORDER BY` is necessary for predictable paging. Without it query-plan differences can return inconsistent subsets ([PostgreSQL LIMIT and OFFSET](https://www.postgresql.org/docs/current/queries-limit.html)).
- **Contentful** recommends cursor pagination for large or exhaustive collections and offset only for bounded random access. Its cursor locks all query parameters apart from `limit`, optional plus/minus links are tied to the query, and it deliberately omits a total to avoid costly counts ([Contentful collection guidance](https://www.contentful.com/developers/docs/references/content-delivery-api/)).

The recommendation below uses the same principles with names already familiar in Noname (`cursor`, `nextCursor`, `items`). AIP's protobuf field names are not a reason to introduce a second naming convention in this codebase.

## 3. Proposed contract — P1

**Every growing collection endpoint uses the same request knobs and page envelope.** Domain filters/sort options are added to that query; they do not redefine pagination.

Working wire shape (inside the existing `{ data: ... }` response envelope):

```http
GET /api/workflows/runs?status=failed&limit=50&cursor=<opaque>
```

```json
{
  "data": {
    "items": [ /* workflow run summaries */ ],
    "nextCursor": "<opaque>"
  }
}
```

`nextCursor` is `null` only when there is no later matching row in this query. There is no `hasMore` duplicate, no `nextBefore`, no `nextOffset`, no `page`, and no `total` in the standard page.

- **Request:** `limit` defaults per endpoint (normally 50; orders may keep 25) and never exceeds the shared hard cap (proposed 200; an endpoint may choose a lower max). A non-integer or non-positive value is a named 400, not silently replaced by the default. A valid value above the endpoint maximum is capped to that maximum, as AIP-158 recommends, and the server contract documents the effective cap so clients do not mistake a capped page for a full-size one.
- **Response:** `items` is always the rows for this page. Domain extras stay siblings — forms may include its existing counts/retention/definitions; replay may include retention/storage. Those extras must not be called page metadata or used as evidence that another page exists.
- **No exact total by default.** If a page included `total`, every page would pay for a full count that can disagree with a concurrently changing row query. Next/Previous comes from `nextCursor` and saved cursor history. A product that genuinely needs a count gets a dedicated counter/metric endpoint or clearly-labelled estimate, designed and measured separately — for example the admin overview's failed-run count should call a narrow `countRuns` service, not fetch a page of runs for its `total`. Existing form status badges are whole-form metrics and may stay as extras.
- **No offset parameter on the standard contract.** Do not support both `page` and `cursor` on the same API: mixed semantics make cache keys, tests and client state ambiguous. If a future product truly needs numbered random access over a small, bounded collection, design that explicitly rather than adding an `offset` fallback to every endpoint.
- **Previous is a client history concern.** The server returns forward `nextCursor` only. The shared UI helper keeps previously requested cursors so Previous calls the same server query again. No server-side cursor cache is required.

## 4. Keyset semantics — P2

A cursor is a position in a specific ordered query, not a page number and not an encoded offset.

1. **Every browsable sort has a total order.** The domain declares its default order and allowed sorts as an explicit allowlist. Each ends with a unique tie-breaker, normally the row id. Example: `startedAt DESC, id DESC`. A timestamp alone is not a safe cursor where ties are possible.
2. **The store applies a keyset predicate in SQL.** For descending `(startedAt, id)`, the next-page condition is that `(started_at, id) < (cursor.startedAt, cursor.id)` using row-value comparison; order and direction must match exactly. For other directions/columns the generated predicate and `ORDER BY` are mirrored. Nullable keys need an explicit null order or must not be offered as a sort in v1.
3. **Fetch `limit + 1`, return `limit`, build the next token from the last returned row only when the extra row exists.** That makes `nextCursor: null` factual rather than `rows.length === limit` guessing. If no row matches, return `items: []`, `nextCursor: null`.
4. **The position is self-contained.** Encode the actual sort-key values from the last row plus its tie-breaker. Do not store only an id and re-read that row to reconstruct its timestamp. If the row is deleted or its sort key changes after the page was returned, the next page still has a valid position.
5. **Indexes match each supported query/sort.** For workflow runs, existing indexes are `(org, status)` and `(org, workflowId)` (`workflows/schema.ts:165-169`), not ordered for this list. Add forward migration indexes such as `(org_id, started_at DESC, id DESC)`, `(org_id, workflow_id, started_at DESC, id DESC)` and `(org_id, status, started_at DESC, id DESC)` after checking which combinations are actually offered and reading the query plans. A keyset predicate is only efficient when the index can supply the order; changing OFFSET to a predicate without an index is not a fix. The same rule applies to forms, runtime/orders and every converted store; ClickHouse uses its own ordering keys.
6. **Concurrency guarantee, honestly stated.** Keyset paging avoids offset shifts from inserts/deletes before the cursor: rows already seen do not reappear and stable rows are not skipped. It is not a frozen snapshot of the whole collection. A row edited so it moves across the sort boundary may appear in its new position; an insert ahead of the cursor will normally appear only on a fresh first-page read. Callers that need a point-in-time export use a dedicated export/snapshot path.

## 5. The shared implementation — P3

Do not write a new pagination algorithm in each route or adapter. Provide one small set of shared pieces:

- **Wire definitions in `packages/contracts`** (for example `pagination.ts`): a factory for `limit` + `cursor` query fields and a generic page schema factory `{ items: T[], nextCursor: string | null }`. Each endpoint extends the query with its own filters and parses its own domain rows. Export a `CursorPage<T>` type. Do not export the position payload shape.
- **Server kernel primitives in `packages/server/src/kernel/http/pagination.ts`**: replace the current loose `parseLimitOffset` with the single page query parser. Parse through the contract schema; return validation failures as the normal 400 envelope (`INVALID_PAGE_LIMIT` / `INVALID_CURSOR` and the field), not defaults. One `CursorCodec` encrypts/decrypts the position, checks version/integrity and binds the query shape. A `pageFromRows(rows, limit, positionOf)` helper can produce `{ items, nextCursor }` from the `limit + 1` result. Nothing in a domain route should hand-base64 a cursor.
- **One cursor codec, self-contained and opaque.** The encrypted payload contains a format version, the endpoint/collection kind, the position tuple, and a fingerprint of the normalized filter + search + sort/direction. Use authenticated encryption (for example AES-256-GCM) with a dedicated deployment key; the external token may have a readable key-version prefix and is otherwise base64url ciphertext. Raw base64 JSON of timestamp/id is not opaque enough. `limit` is deliberately outside the fingerprint so the operator can change rows-per-page without losing their position, as Contentful does. Reusing a token with another filter, search, sort or endpoint is a 400, not a silent wrong page. A corrupt, truncated, tampered or unknown-version token is also a 400; never fall back to page one. Cursors are positions only: every request still authenticates the caller and applies org, role, document and row-visibility filters; a cursor never grants access. Keep the codec injectable for tests and key rotation.
- **Domain ports take a typed page request and return the page.** The HTTP layer does not pass raw ciphertext to a database. The service/adapter receives a validated `limit` and decoded position for its allowed order; the memory and persistent adapters return the same page shape. Domain queries still own filters and sort semantics.
- **Shared client helper** (in the existing API/client layer): append `limit`/`cursor` through a typed URL builder, parse the common page schema, invalidate the continuation and reset to no cursor when filter/search/sort changes, ignore stale responses after reset, and keep a cursor stack for Previous. It must never loop all pages to simulate filtering or sorting.
- **One conformance test suite**, run against each adapter and route: default/max/invalid limits; malformed, tampered, wrong-query and unknown-version cursors; walk with page sizes 1/25/50 returns the exact server-ordered set with no duplicates or gaps; equal sort-key rows and duplicate timestamps still page correctly; deleting or changing the boundary row does not reconstruct a broken position; changing limit continues from the same position; filter/sort change is refused; empty/final pages set `nextCursor` null; org isolation holds; queries use their intended indexes. Include data-changing concurrency tests; not only static fixtures.

**Boundary of the shared code:** share protocol, cursor cryptography/validation, page construction and tests. Do **not** build a universal SQL abstraction. Drizzle/Postgres, memory stores, ClickHouse and Jaeger have different query capabilities. Each store supplies its own keyset predicate and matching index, and proves it through the conformance suite. That is still one API contract for callers and one implementation of the common mechanics for developers.

### 5.1 Client setup and UI adoption — required part of the RFC

Fixing only server routes would leave clients calling `offset`, reading `nextBefore`/`nextOffset`, relying on `total`, or silently dropping rows. Client adoption is therefore part of the pagination change, owned by the same implementation and verified in the same round.

- **One shared client pagination layer.** Add a typed request builder for the common `limit`/`cursor` parameters and domain filters/sort, a parser using the shared `CursorPage<T>` contract, and a pagination state/history helper (for example `useCursorPager`, or a framework-neutral store consumed by the existing `$state` actions). It keeps the current page `items`, `nextCursor`, the stack of previous cursors, loading/refreshing/error state, and a request generation/abort marker. Components display that state; they do not implement cursor slicing or call `fetch` directly.
- **Filter, search and sort changes reset pagination.** The shared helper clears `nextCursor` and the history whenever the query inputs change (including default sort versus search relevance), issues only the new first-page request, and ignores responses from superseded requests. A response for an old filter must never paint rows into the new view. `limit` changes restart from the first page in the UI even though the server cursor protocol itself can preserve the position.
- **Next and Previous use the contract.** Next calls with `nextCursor`; Previous pops the saved cursor stack and requests that query again. Previous may be unavailable after a reload/deep-link until the user moves forward again, which is preferable to inventing offset arithmetic. Components do not compute page counts from `items.length`, assume a full page means more, or use `total` for navigation. Copy/labels change from “showing 1–50 of 214” to page-local wording such as “Showing 1–50” with Next/Previous; no fake total is shown.
- **Update every consuming client API and surface, not just the two examples.** Replace `loadWorkflowRuns` and `RunHistory`'s `page * PAGE_SIZE`/`total` logic; add the content entries client API and paged master list from the UX RFC on the same helper. Remove `offset`/`nextBefore`/`nextOffset`/`total`-based navigation from the client adapters and UI for every converted endpoint: workflow timelines remain the specialized `afterSeq` feed, not a page. Forms actions, notifications/account inbox and deliveries, runtime instances/definitions, commerce orders, analytics events/replay, documents/assets/ops, webhooks/agent/evidence lists and storefront content all move with their server contract. A caller shared by multiple screens is fixed once in its client service, not bypassed per component.
- **Client-side errors and stale state are explicit.** Invalid/expired cursors from the server return a recoverable error with a restart-from-first-page action; the client never silently restarts page one on an ordinary Next request because that would duplicate rows. The helper clears loading flags in `finally`/error paths, does not retry mutations implicitly, and preserves the selected filters on failure. Keep server domain extras (for example form counts or replay retention) typed beside the shared page fields; they do not drive page navigation.
- **Client tests and live walk are acceptance work.** Unit-test the request builder (cursor omitted on first page, limit encoded, filters preserved), contract parsing, filter reset, stale-response discard, Next/Previous history and final-page state. Update existing client action/wire tests rather than keeping old-shape fixtures. The merged build is then driven in the real browser for both workflow runs and content entries (search/filter then Next then Previous; round-trip to an editor; no old parameter in the network URL) and for each other converted surface as it lands. Passing only server tests or only adapter unit tests is not completion.

## 6. Decisions on the two named implementations — P4

### 6.1 Workflows: migrate the run list; keep the timeline stream special

Yes, the current workflow API should change. It is not bad for the small current data set, but it does not meet the scale standard we are adopting.

- `workflowRunListQuerySchema`: remove `offset`; add `cursor`; keep optional `limit`, default 50, max 200, and current `workflowId`/`status` filters.
- `workflowRunsDtoSchema`: replace `{ runs, total }` with the shared `{ items, nextCursor }`.
- `WorkflowService.listRuns` and both stores: accept the validated cursor position, use `startedAt DESC, id DESC` keyset SQL with deterministic indexes, fetch `limit + 1`, return `CursorPage<WorkflowRunSummary>`. The memory store must apply the same comparator/predicate. Remove the `count(*)` from this page query. Add `countRuns(orgId, filters)` only for internal summary metrics such as `composition/admin-overview.ts:275-277`; it is not added to every page response.
- `core/workflows/wire.ts` and `RunHistory.tsx`: replace numeric `offset`/`page` and total-based buttons with the shared cursor builder/history helper. Next is enabled by `nextCursor`; Previous by the stored cursor stack. The “showing start–end of total” copy becomes page-local truth without inventing a total. Keep the existing filters and permission/token scoping at the server boundary (a token still gets its own workflow filter forced server-side).
- Concurrency case to cover: with `run A, run B, run C` sorted newest first and page size 2, inserting D before page 2 must not repeat B. Current offset would return B again; keyset must start at C.
- **Not changed:** `GET /api/workflows/runs/:id/events?afterSeq=...&limit=...` is an incremental live tail over append-only `seq`. Its cursor means “where I have consumed up to” and the client owns it even when no new events exist; null next-page would lose that meaning. Keep the specialized timeline contract, share normal limit validation if useful, and document why it is not a page.
- Also inventory `/api/workflows` and `/api/workflows/tokens` under the common policy. Both can grow; the token store's 200-row cap is not a paging API. Convert them to standard cursor pages (or declare and enforce a real product bound, which is unlikely for workflows). Do not copy the old total-based pattern into either.

### 6.2 Content entries: build directly on the common contract

The new `/api/admin/content/entries` from the UX review takes the standard `limit`/`cursor` and returns `{ items, nextCursor }` plus its optional search/type/status/folder filters and sort. Its default is recently updated, `(updatedAt DESC, id DESC)` with the keyset and indexes described in that RFC; when searching, relevance is the default sort and the cursor carries that sort's actual position plus tie-breaker. Search, filters, sort and permission scope all run before the page boundary. There is no `offset`, no guessed truncation, no `x-content-truncated`, no count per keystroke. Old per-type offset behavior is replaced, not wrapped. This is one new implementation against the shared primitives, not a second bespoke pagination mechanism.

## 7. P5 — Backend-wide adoption and priority

**Policy:** any endpoint whose result set can grow without a product-enforced small bound is a collection and must expose the standard cursor page. New collections do it from their first version. Fixed enums/examples/capability manifests stay plain arrays; analytical top-N endpoints that intentionally return only a ranked head must say so and are not “complete” lists; exports use a streaming/export job, not pages; live sequence polling remains a distinct cursor semantic. None of those exceptions permits an unbounded JSON array from a database collection.

Suggested execution order after approval:

1. **Foundation:** shared contracts schemas, kernel parser/codec/page builder, client helper, common test matrix. Replace/delete the old numeric helper after its callers move — no permanent legacy mode.
2. **The two requested exemplars in one reviewed slice, server and client together:** workflow run list migration and the new content entries list built on the same primitives, including the shared client helper, updated request/state code and UI for both. Update overview counts separately and remove the obsolete offset/total DTO fields immediately.
3. **Correctness and fake-pagination sweep:** forms submissions composite cursor; runtime instances/definitions moved into database query (plus commerce order cursor uses shared composite position); notifications inbox/deliveries/contacts; document ops/assets/snapshots; webhooks/agent/evidence lists that can grow; analytics events; storefront content. Replay becomes a standard-envelope adapter over its good composite keyset.
4. **Management lists and remaining routes:** workflow definitions/tokens, schedules/runs, other small-but-unbounded lists. Every omit/exemption is recorded with a hard bound; a bit of UI copy saying “bounded” is not enough.

**Direct replacement — no compatibility release path.** No conversion keeps both old and new APIs, old and new cursor fields, or an `offset` compatibility parameter. There are no versioned/legacy endpoints to run in parallel, no compatibility methods or old method aliases, no deprecation window, no dual-run/fallback mode and no backfill. This is pre-release development: the contract and all callers change together, old tests are rewritten to the new contract, and unused old pagination helpers and methods are deleted. A schema change may need a forward migration and a reset/recreate plus seed in development; that is a clean new version, not a compatibility path. A cursor is derived from the current indexed data, so no data migration is needed merely to change pagination.

## 8. Alternatives considered

| Pattern | Benefits | Costs / failure at scale | Decision |
|---|---|---|---|
| **Keyset cursor, explicit positions (recommended)** | Index seek near the boundary; stable across head inserts/deletes; one small page query; no count scan; same wire contract across SQL/ClickHouse/memory | No page-number jumps or exact total by default; every supported order needs a unique tie-breaker, matching predicate and index; more careful cursor validation | **Default for every growing API collection.** |
| Offset + limit (workflow now, content now) | Trivial random page number; natural count; familiar to clients | Work grows with offset depth; concurrent inserts/deletes shift pages causing duplicates/gaps; separate total costs and may disagree; many implementations omit ordering or metadata | Keep only as a legacy state to remove, or for a deliberately small bounded non-API UI view if separately justified. Not the backend standard. |
| Offset plus optional cursor / both modes | Seems to offer convenience | Two query plans, two test surfaces, ambiguous client behavior when both supplied; often one path is untested or unstable; invites compatibility permanence | Reject. One mode per API; conversion is breaking and explicit. |
| Client-side pagination | Easiest frontend initially | Requires fetching full collection; impossible to satisfy millions, permissions or freshness; makes counts/sorts expensive in browser | Reject for server APIs. |
| Server-side stateful page snapshots | Could give frozen stable results, easy page numbers | Stored state, expiry and memory/Redis cost; invalidation and multi-instance complexity; overkill for simple browsing | Not default. Use only for an explicitly named export/snapshot feature. |
| Cursor only without stable ordering/index | Can look right on demo data | Row duplicates/gaps with tied timestamps, deleted rows or plan changes; sequential scan on deep pages | Not acceptable; conformance tests must include these cases. |

## 9. P6 — Scope, acceptance and non-goals

**Proposed approval scope**

- Approve one common cursor contract and shared contracts/server/client primitives.
- Approve migrating workflow run pagination and building content entries directly on it.
- Approve the client-side setup/update in §5.1 as part of the same implementation: request builders, typed parsing, paging state/history, every consuming UI/data layer, tests and browser walks.
- Approve sweeping other collections under the same policy, with the two named implementations first and the remaining ones tracked as work in the same architectural direction, not bespoke forks. Server and client for a converted surface ship together.

**Acceptance gates for implementation**

- A shared contract test suite passes for every converted adapter, including memory-store parity where the domain has one.
- HTTP contract tests prove exact response fields, defaults, 400 errors for invalid limits/cursors, no default-to-first-page on corrupt cursor, and scope/filter enforcement. Existing `parseLimitOffset` silent fallback behavior must disappear from converted routes.
- Client contract tests prove the shared URL builder/parser and pager state: first-page cursor omission, Next/Previous history, filter/search/sort reset, stale response discard, final-page and error states; no converted UI computes offsets or totals for navigation. The existing client request fixtures and actions are updated to the new shape with no old-parameter calls left.
- Workflow run test: page walk across tied `startedAt` values and a head insert has no duplicate/missing stable rows; cursor survives deletion of its boundary row; Next follows `nextCursor` not `total`; Previous uses the helper history; admin overview gets its failed-run count without a page total.
- Content list test: default recently-updated and relevance sorts both page deterministically with their indexes and actual cursor positions; filters/search reset cursor; browser never requests all rows.
- Forms test: page size 1 across a timestamp tie returns every row exactly once with the composite cursor.
- Query-plan evidence on a representative large data set for each store/index strategy; a passing set walk alone does not prove scale.
- No legacy fallback path remains in converted API routes; old offset/`nextOffset`/`nextBefore`/`total` page fields are removed from converted contracts unless a clearly separate domain metric.
- Each converted surface has both sides done: server contract implemented and its consuming client request/state/UI updated and verified. A server-only conversion is an incomplete slice and cannot be called done.

**Non-goals**

- No bi-directional server cursors in v1; the shared client helper supplies Previous from its saved cursor stack. A server `prevCursor` can be added compatibly later if a real consumer needs deep-link backward paging without local history.
- No search-engine choice here; it follows the content UX RFC's Postgres-first position. Pagination stays correct whichever index supplies ordering.
- No offline export, frozen snapshot browsing, infinite-scroll UI redesign, or streaming transport in this RFC. Existing `afterSeq` live-tail behavior is retained as a specialized feed.
- No backward-compatible API versions, compatibility shims or methods, old method aliases, deprecation/release rollover paths, dual read/write modes, fallback paths or backfill. No product code is included in this proposal; all sizes and index suggestions above are design proposals, not measured results.

## 10. Approval checklist

- [ ] **P1/P2:** standard `limit`+`cursor` → `items`+`nextCursor`, keyset positions, no total/offset in the standard.
- [ ] **P3:** one shared contract schema, parser, encrypted opaque cursor codec, page builder, client helper and conformance suite; adapters keep only domain query/index logic.
- [ ] **P4:** migrate workflow runs to cursor now; keep `afterSeq` live timeline specialized; build content entries on the standard from the start.
- [ ] **P5:** all growing backend collections follow the standard, with only explicit bounded/top-N/stream/export exceptions; rollout priorities accepted.
- [ ] **P6:** clean breaking cutover, no compatibility layer; acceptance tests and scale plans required before claiming done.

## 11. Evidence and limits

- Static audit at `main @ dee1a086`; references above identify the actual implementations. No runtime scale test, load test or concurrency test was run for this RFC. The timestamp-tie, shifting-offset and deleted-cursor-row examples are consequences of the inspected query predicates, not new benchmark claims.
- Official guidance read 2026-12-16: [Google AIP-158 Pagination](https://google.aip.dev/158), [PostgreSQL LIMIT and OFFSET](https://www.postgresql.org/docs/current/queries-limit.html), [Contentful Content Delivery API — collection and cursor guidance](https://www.contentful.com/developers/docs/references/content-delivery-api/).
- No product, test or migration files changed by this review. Implementation and its gates are future work after approval.
