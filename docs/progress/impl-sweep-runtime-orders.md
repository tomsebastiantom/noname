# L7 — SWEEP group B (runtime instances/definitions + commerce orders)

**State:** core slice integrated at `e4e0de00`; follow-up forward migration 0010 + runtime schema index declarations added on top, uncommitted (no DB apply)
**Branch / SHA:** `main` @ `e4e0de00` + uncommitted runtime keyset migration changes
**Wave:** 2 — L7
**Owns:** `packages/server/src/domains/runtime/**` (routes/engine/ports/adapters/memory/tests), `packages/contracts/src/{runtime,commerce-orders}.ts` (+ tests), `packages/verticals/src/commerce/capabilities.ts` (+ test), `packages/extensions/src/commerce/**` inspected only, `docs/progress/impl-sweep-runtime-orders.md`
**Updated:** 2026-12-16T13:57:00-05:00

## Done

- **Runtime contracts** — `stateMachinesDtoSchema` (kept exported name, now a page) and `stateMachineInstancesDtoSchema` are `cursorPageSchema(...)` = strict `{items,nextCursor}`; old bare arrays and stale page metadata are rejected. No route table/client rename was needed. `runtime.test.ts` pins shape/page strictness. No edit to `packages/contracts/src/index.ts` (other lane owns it).
- **Runtime list stores** — replaced `listDefinitions(orgId)` / `listInstances(orgId)` load-then-slice with store-level paged methods:
  - definitions: `ORDER BY name ASC, version ASC` keyset `(type,version) > (cursor.name,cursor.version)` in Postgres; memory returns the latest version per name, same order/keyset, `limit+1`.
  - instances: `ORDER BY created_at DESC, id DESC` keyset over `[createdUtcMicros,id]`; org + cart visibility predicate run in SQL; memory mirrors owner/guest cart visibility, order and keyset. Non-cart rows stay visible; a signed-in user sees own carts + unclaimed guest carts (preserved old list rule); unauthenticated callers see no carts; other users' carts never returned.
- **Runtime ports/engine** — `StateMachineStorage` takes typed page requests (`limit`, decoded position), returns at most `limit+1` rows with exact `cursorSortAt` micros; no ciphertext reaches stores. `StateMachineRuntime.listDefinitions/listInstances` return `CursorPage`. Removed the engine's load-all/filter/sort fallback: `searchInstances` is required on the storage port.
- **Runtime HTTP** — `GET /api/runtime/definitions` (RUNTIME_READ) and `GET /api/runtime/instances` (STOREFRONT_VIEW) use `parsePageRequest` with the shared codec, query fingerprint and endpoint caps (default 50, max 200), reject any query besides `limit`/`cursor` (`offset` -> 400 BAD_REQUEST), and emit named `INVALID_PAGE_LIMIT` / `INVALID_CURSOR` 400s. `createRuntimeRoutes` and `createRuntimeDomain` accept an optional injected `cursorCodec`; absent, the process memoises `cursorCodecFromEnv()` lazily (same env requirement as workflow runs).
- **Runtime search** — id-only base64 cursor and boundary-row subquery are deleted. `searchInstances` decodes the shared opaque token bound to kind `runtime.instances.search` and the canonical fingerprint of normalized filters + sort; position is `[exact sort-date UTC microseconds, id]` from the row's actual sort expression (context date when valid; `createdAt` fallback otherwise). Postgres/memory both apply the same keyset and `limit+1`; memory parses ISO offsets and microseconds (rounds like Postgres beyond 6 digits). The cursor survives deletion of the boundary row and is refused (`INVALID_CURSOR`/`wrong_query`) when filters or sort change; changing only `limit` continues from the same position.
- **Commerce** — `commerce.orders.search` continues to pass its cursor through `runtime.searchInstances`; cursor bound is widened from 512 to shared `MAX_PAGE_CURSOR_LENGTH` (2048). `orderPageSchema` is now the shared strict cursor page. Orders admin client already used `items/nextCursor` and needed no shape change. No runtime list client caller exists in admin/catalog/extensions (grep `runtime/instances|runtime/definitions|listInstances`); orders admin already pages with `nextCursor`.
- **Tests added/updated** — `packages/server/src/domains/runtime/http/routes/pagination.test.ts`: strict page shape, definitions name-order walk + org isolation + limit-independent cursor, instances visibility/tie walk at limits 1/2, invalid limit/legacy offset/corrupt/wrong-kind cursors, permission guards. `packages/server/src/domains/runtime/search-page.test.ts`: context-date ties/offset/microsecond/fallback walk, boundary-row deletion, wrong-filter/last-page/limit-change, malformed/tampered cursors, commerce capability round-trip. `packages/contracts/src/commerce-orders.test.ts` and updated `runtime.test.ts`; commerce capability test asserts cursor pass-through.
- **Follow-up migration 0010** — added `packages/server/src/domains/runtime/schema.ts` DESC keyset index declarations and generated `packages/server/drizzle/0010_runtime_instance_keyset_indexes.sql`, `meta/0010_snapshot.json` and the journal entry from the committed 0009 snapshot (`prevId` = 0009 snapshot id, 79 tables, only `state_machine_instances` indexes changed). Drops the old ascending `(org_id,state_machine,current_state,created_at,id)` index and creates the three DESC keyset indexes below. Generated with `drizzle-kit generate`, not applied to any DB.

## Decisions

| Date | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-16 | Where runtime cursor encode/decode lives | store codec (crypto in adapter) vs route-only vs service/engine + typed store request | engine/service owns shared codec + fingerprint; HTTP parses/validates position; stores see typed `{limit,position}` | Matches workflow-runs precedent (Google AIP-158 opaque token; PostgreSQL row-value keyset); keeps persistence ports crypto-free and memory/Postgres symmetric | Move codec into route; internal only |
| 2026-12-16 | Timestamp precision/encoding | JS ms only vs text timestamp vs UTC micros string | `[sortAtMicros:string, id]` with SQL exact `extract(epoch)*1e6`; memory mirrors microseconds/offset parsing | PostgreSQL timestamp precision is microseconds; truncating to JS ms skips ties; context-date `CASE` fallback to `created_at` must match memory | Bump cursor payload kind/version with pre-release direct replacement |
| 2026-12-16 | Settings list order | createdAt vs name/version | name ASC, version ASC; name is unique per org so no timestamp ties | Deterministic and matches management UI expectations; existing unique `(org_id,type)` index supplies order | Change sort + kind fingerprint |
| 2026-12-16 | Cart visibility layer | filter after load in route (parent bug) vs dedicated SQL predicate in list method | store-level predicate in both adapters | Parent capped `listInstances` at 200 DB rows then filtered in JS, so visible rows beyond 200 were unreachable and pages were built from a truncated set; SQL predicate fixes both correctness and privacy | No compatibility fallback; direct replacement |
| 2026-12-16 | Migration ownership | create 0010 in shared worktree during the original lane vs record DDL then generate after integration | recorded DDL first; after integration at e4e0de00 generated 0010 from the committed 0009 journal/snapshot | Another lane's 0009 journal/snapshot was concurrent during the first pass; generating after integration from clean 0009 avoids clobbering it (analytics lane only reading the journal) | Revert 0010 + schema declarations; DB has not been migrated |

## Migration / indexes (0010 added, not applied)

`packages/server/drizzle/0010_runtime_instance_keyset_indexes.sql` now follows 0009:

```sql
DROP INDEX "state_machine_instances_org_type_state_created_idx";--> statement-breakpoint
CREATE INDEX "state_machine_instances_org_created_keyset_idx" ON "state_machine_instances" USING btree ("org_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "state_machine_instances_org_type_created_keyset_idx" ON "state_machine_instances" USING btree ("org_id","state_machine","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "state_machine_instances_org_type_state_created_keyset_idx" ON "state_machine_instances" USING btree ("org_id","state_machine","current_state","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);
```

Definitions need no new index: the unique `state_machines` row per `(org_id,type)` is covered by the existing unique `(org_id,type)` for `ORDER BY type,version`. Old `orgTypeIdx`/`orgIdx` on instances are left-prefix-redundant once the new composites exist and were intentionally left in place (not dropped) to keep this migration limited to the DDL recorded earlier.

**Known residual:** ordering/filtering by an arbitrary `contextDateField` (commerce uses `paidAt`) is a runtime JSON expression (`CASE ... THEN (context->>field)::timestamptz ELSE created_at AT TIME ZONE 'UTC' END`). A generic btree cannot index arbitrary context keys and the text->timestamptz cast is not an immutable expression for a generic index. These queries use the `(org_id,state_machine,created_at DESC,id DESC)` / `(org_id,state_machine,current_state,created_at DESC,id DESC)` indexes for the org/state/status prefix and sort the matching rows by the date expression. If paidAt-sorted commerce orders at large scale need index-order keyset, the coordinator needs a dedicated indexed timestamp column (or per-field generated column/index) — not something a generic runtime migration can supply. This was not measured with EXPLAIN because the lane may not apply the DB/migration.

## Gates

| Gate | Command | Exit | Counts |
|---|---|---|---|
| Contracts focused tests | `pnpm exec vitest run packages/contracts/src/runtime.test.ts packages/contracts/src/commerce-orders.test.ts --config vitest.config.ts` | 0 | 2 files passed, 7 tests passed |
| Runtime HTTP page tests | `pnpm exec vitest run packages/server/src/domains/runtime/http/routes/pagination.test.ts --config vitest.config.ts` | 0 | 1 file passed, 4 tests passed |
| Runtime search/order tests | `pnpm exec vitest run packages/server/src/domains/runtime/search-page.test.ts packages/server/src/domains/runtime/engine.test.ts --config vitest.config.ts` | 0 | 2 files passed, 13 tests passed (search 5 incl. commerce capability; engine 8) |
| Existing runtime tests | `pnpm exec vitest run packages/server/src/domains/runtime/http/routes/instances.test.ts packages/server/src/domains/runtime/engine-split.test.ts --config vitest.config.ts` | 0 | 2 files passed, 23 tests passed |
| Commerce capability tests | `pnpm exec vitest run packages/verticals/src/commerce/capabilities.test.ts --config vitest.config.ts` | 0 | 1 file passed, 21 tests passed |
| Commerce extension actions | `pnpm exec vitest run packages/extensions/src/commerce/actions.test.ts --config vitest.config.ts` | 0 | 1 file passed, 8 tests passed |
| Biome (owned files) | `pnpm exec biome check <21 changed files>` (plus `instance-query.ts`, `search-page.test.ts`) | 0 | clean after format/organize-import fixes |
| Contracts typecheck | `pnpm --filter @noname/contracts typecheck` | 0 | clean |
| Verticals typecheck | `pnpm --filter @noname/verticals typecheck` | 0 | clean |
| Extensions typecheck | `pnpm --filter @noname/extensions typecheck` | 0 | clean |
| Server typecheck | `pnpm --filter @noname/server typecheck` | 0 | clean after concurrent content lane fixed its `admin-content.ts` Hono import; our earlier run had only that unrelated error |
| Client typecheck | `pnpm --filter @noname/client typecheck` | 0 | clean |
| Server test typecheck | `pnpm --filter @noname/server typecheck:test` | 1 | **pre-existing/unrelated**: many errors across tenant-registry/workflows/documents/kernel tests; grep of full output for `domains/runtime` found no matches for our files |
| Drizzle snapshot/journal check (0010) | `pnpm --filter @noname/server exec drizzle-kit check` | 0 | "Everything's fine"; snapshot prevId matches 0009, 79 tables, only `state_machine_instances` indexes changed (3 new DESC indexes, old ascending 4-col index removed in snapshot) |
| Migration journal test | `pnpm exec vitest run packages/server/src/migration-journal.test.ts --config vitest.config.ts` | 0 | 1 file passed, 4 tests passed |

## Evidence

- HTTP tests assert response data keys are exactly `items,nextCursor`; definitions walk names `alpha,beta,gamma` across limit change; org-2 `delta` isolated; instance walk at limit 1 and 2 equals expected order including same-`createdAt` ties, excludes other user's cart and other org; anonymous sees zero carts; RUNTIME_READ/STOREFRONT_VIEW denials return 403; `limit=0/negative/fractional/text` -> 400 `INVALID_PAGE_LIMIT`; `offset=1` -> 400 `BAD_REQUEST`; garbage token -> 400 `INVALID_CURSOR`; definitions token on instances -> `INVALID_CURSOR` reason `wrong_kind`; limit 500 returns at most 200.
- Search tests seed cart orders with `paidAt` values including an equal-microsecond tie, `+02:00` offset, invalid/missing dates (createdAt fallback) and excluded active/other-machine rows; walk at limit 1 and 2 equals `[fallbackNewest, offsetConverted, tie-id-desc, fallbackOldest]`; cursor decoded to `[Date.parse(createdAt)*1000 micros, id]`; deleting boundary row from the wrapped store still returns next row; changed search/states/contextDateField -> `InvalidCursorError` code `INVALID_CURSOR` httpStatus 400 reason `wrong_query`; limit change continues same position; malformed/tampered tokens rejected; `commerce.orders.search` capability (real memory runtime) paginates limit 1 and rejects changed status with the same error.
- No DB migration apply, reset, seed, stack, browser, full suite, build or commit/push was run (lane restrictions). Coordinator must apply 0010, run DB conformance/EXPLAIN and live walk.

## Residual / notes for coordinator

- **0010 not applied to any DB.** Migration SQL + schema declarations + generated 0010 snapshot/journal are in the worktree; coordinator applies 0010 in the forward-migration/reset gate and reruns DB conformance/EXPLAIN.
- **Context-date index residual** described above. `paidAt` order is correct but not index-ordered by generic schema.
- **Env requirement:** runtime list/search cursors require `PAGINATION_CURSOR_KEYS` (+ `PAGINATION_CURSOR_ACTIVE_KEY` if multiple) like workflow runs; missing config fails loud when a page needs encode/decode. Existing route tests that don't hit list endpoints don't require it; new tests inject fixed-key codec.
- **No commit/push** (prohibited for lane); core slice is integrated at `e4e0de00`; only the 0010 migration follow-up (schema.ts, drizzle/0010, meta/0010_snapshot.json, meta/_journal.json and this progress update) is uncommitted on top.
- Other existing runtime tests not rerun after change (cutover/versioning/publish/relay etc. were not directly touched); server typecheck passes, focused runtime suites above pass.

## Resume here

> From `main @ e4e0de00` + uncommitted migration 0010 follow-up. Read RFC-API-PAGINATION §§3–5; start at `packages/server/src/domains/runtime/schema.ts` / `packages/server/drizzle/0010_runtime_instance_keyset_indexes.sql`. Run `pnpm --filter @noname/server exec drizzle-kit check` and the migration focused test from Gates. Next: coordinator commits the 0010 follow-up, applies 0010 in the DB reset/migration gate, runs DB keyset/EXPLAIN conformance + full gates, then real-browser admin order/instances walk.
