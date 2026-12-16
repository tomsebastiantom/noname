# impl-sweep-indexes — forward keyset indexes for paged documents/schedules

**State:** implemented and checked; uncommitted in shared `main` worktree (coordinator integrates)
**Branch / SHA:** `main` @ `58b938cf` + uncommitted work
**Wave:** 2 — pagination sweep residual
**Owns:** documents/schedules schema index declarations, Postgres index migration, ClickHouse ordering analysis
**Updated:** 2026-12-16T14:56:41-05:00

## Done

- Added the five missing keyset index declarations from
  `docs/progress/impl-sweep-analytics-docs.md` §Residual/index DDL to the real Drizzle schemas:
  - `packages/server/src/domains/documents/schema.ts`
    - `documents_org_type_created_id_idx` on `documents (org_id, type, created_at DESC, id ASC)`
    - `documents_org_type_status_env_created_id_idx` on
      `documents (org_id, type, status, environment, created_at DESC, id ASC)`
    - `content_snapshots_org_created_id_idx` on `content_snapshots (org_id, created_at DESC, id DESC)`
  - `packages/server/src/domains/schedules/schema.ts`
    - `schedules_created_id_idx` on `schedules (created_at DESC, id DESC)`
    - `schedule_runs_schedule_started_id_idx` on
      `schedule_runs (schedule_id, started_at DESC, id DESC)`
- Checked `git status` and journal head (`0011_route_layout_list_indexes`) immediately before running
  `pnpm --filter @noname/server db:generate --name analytics_document_keyset_indexes`; only the two schema
  files were modified and the shared tree was otherwise clean.
- Generated `packages/server/drizzle/0012_analytics_document_keyset_indexes.sql`,
  `packages/server/drizzle/meta/0012_snapshot.json`, and journal entry `idx: 12` in
  `packages/server/drizzle/meta/_journal.json`. Generated SQL is in §SQL below.
- Added focused declaration assertions:
  - new `packages/server/src/domains/documents/schema-indexes.test.ts` (documents + snapshots index names)
  - extended `packages/server/src/domains/schedules/schema-indexes.test.ts` (schedules + schedule-runs names)
- ClickHouse `analytics_events` ordering inspected; **no ClickHouse migration added** (analysis and
  recommendation below). No behavior, contracts, or clients changed.

## Files

- M `packages/server/src/domains/documents/schema.ts`
- M `packages/server/src/domains/schedules/schema.ts`
- M `packages/server/src/domains/schedules/schema-indexes.test.ts`
- A `packages/server/src/domains/documents/schema-indexes.test.ts`
- A `packages/server/drizzle/0012_analytics_document_keyset_indexes.sql`
- A `packages/server/drizzle/meta/0012_snapshot.json`
- M `packages/server/drizzle/meta/_journal.json`
- A `docs/progress/impl-sweep-indexes.md`

## SQL

Generated `0012_analytics_document_keyset_indexes.sql` (verbatim):

```sql
CREATE INDEX "content_snapshots_org_created_id_idx" ON "content_snapshots" USING btree ("org_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "documents_org_type_created_id_idx" ON "documents" USING btree ("org_id","type","created_at" DESC NULLS LAST,"id");--> statement-breakpoint
CREATE INDEX "documents_org_type_status_env_created_id_idx" ON "documents" USING btree ("org_id","type","status","environment","created_at" DESC NULLS LAST,"id");--> statement-breakpoint
CREATE INDEX "schedule_runs_schedule_started_id_idx" ON "schedule_runs" USING btree ("schedule_id","started_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "schedules_created_id_idx" ON "schedules" USING btree ("created_at" DESC NULLS LAST,"id" DESC NULLS LAST);
```

No `DROP`, `ALTER`, data write, or destructive statement. `DESC NULLS LAST` is Drizzle's explicit
ordering for `.desc()`; every indexed column involved is `NOT NULL` (`created_at`, `started_at`, `id`,
`org_id`, `type`, `status`, `environment`, `schedule_id`), so it is equivalent to the residual DDL's bare
`DESC`, and the index satisfies the queries' `ORDER BY ... DESC` scan. Ascending `id` is Drizzle's default
`ASC` (implicit `NULLS LAST`, also not relevant on a `NOT NULL` primary key).

Why these match the queries:

- `listPublishedContent`: `WHERE org_id, type, status = 'published', environment = 'live' [AND collection/search]
  ORDER BY created_at DESC, id ASC`. The four equality columns lead the index; the remaining key
  columns give the exact keyset order. Optional collection/search predicates are applied on top.
- `listAssetPage`: `WHERE org_id, type = 'asset' ORDER BY created_at DESC, id ASC` with the tuple
  keyset `(created_at, id) < (...)` / `id > ...`; index order matches `created_at DESC, id ASC`.
- `listSnapshots`: `WHERE org_id ORDER BY created_at DESC, id DESC`.
- `schedules.listPage`: no filter, `ORDER BY created_at DESC, id DESC`.
- `scheduleRuns.runsPage`: `WHERE schedule_id = ? ORDER BY started_at DESC, id DESC`.
- `document_ops` already has the unique `(org_id, document_id, server_version)` index that serves its
  ascending `server_version` keyset; no new op index added.

## Decisions

| Date | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-16 | Keep old `schedule_runs_schedule_started_idx` when adding the `id` tie-breaker index | drop-and-replace (pattern in 0010) vs additive only | add `schedule_runs_schedule_started_id_idx` alongside the old index | forward-only change with no destructive DDL; avoids a planner regression window and keeps this lane purely additive. The old index is redundant for the new keyset but harmless; a later coordinator EXPLAIN pass may drop it in its own forward migration | drop the new index |
| 2026-12-16 | Index shape for document lists | partial (`WHERE type='asset'` / `WHERE status='published' AND environment='live'`) vs plain residual shape | plain indexes exactly matching the residual DDL | the lane brief asked for the residual indexes; all leading filter columns are indexed and the queries' equality predicates remain usable. Narrowing to partial indexes is a separate measured optimization | drop/recreate as partial after EXPLAIN |
| 2026-12-16 | ClickHouse ordering residual | (a) add projection in this lane; (b) rebuild `analytics_events` with a new ORDER BY and backfill/swap; (c) leave query as-is and document | (c) no DDL now; document exact projection/rebuild recommendation | the deployed image is unpinned `clickhouse-server:latest`, and no ClickHouse DB apply/test was allowed. Projection expression/planner matching for `toString(event_id)` and `ADD PROJECTION IF NOT EXISTS` are unverified on the deployed version; a failed migration blocks the pre-API migration job. An unmaterialized projection gives no existing-data benefit, while `MATERIALIZE PROJECTION` / table rebuild is a heavy, potentially large-storage mutation that needs an operational window. Query ordering is a converted behavior/cursor contract and must not change | no change to roll back |

## Gates

| Gate | Command | Exit | Counts |
|---|---|---|---|
| Drizzle snapshot/consistency check | `pnpm --filter @noname/server db:check` | 0 | `Everything's fine` (79 tables read) |
| Schedules index test | `pnpm exec vitest run packages/server/src/domains/schedules/schema-indexes.test.ts --config vitest.config.ts` | 0 | 1 file, 2 tests passed |
| Documents index test | `pnpm exec vitest run packages/server/src/domains/documents/schema-indexes.test.ts --config vitest.config.ts` | 0 | 1 file, 2 tests passed |
| Migration journal test | `pnpm exec vitest run packages/server/src/migration-journal.test.ts --config vitest.config.ts` | 0 | 1 file, 4 tests passed |
| Server typecheck | `pnpm --filter @noname/server typecheck` | 0 | clean |

Not run (lane restrictions): DB apply/migrate, reset/seed, stack, browser, full suite, build, ClickHouse
DDL/EXPLAIN. Note `packages/server/tsconfig.json` excludes `src/**/*.test.ts`, so `typecheck` covers
production source; the two index test files were compiled/executed by Vitest.

## ClickHouse residual — exact state and recommendation

Current DDL (`packages/server/clickhouse/migrations/0001_analytics_events.sql`):

```sql
ENGINE = MergeTree()
PARTITION BY toYYYYMM(timestamp)
ORDER BY (org_id, event_type, timestamp)
TTL timestamp + INTERVAL 90 DAY;
```

Current paged query (`packages/server/src/domains/analytics/adapters/clickhouse.ts:375`) is:

```sql
SELECT * FROM analytics_events
WHERE org_id = {orgId:String} [AND event_type/event_source/other filters]
  [AND (timestamp, toString(event_id)) < (toDateTime64({cursorTimestamp:String}, 3), {cursorEventId:String})]
ORDER BY timestamp DESC, toString(event_id) DESC
LIMIT n
```

The table's primary/sorting key starts `(org_id, event_type, timestamp)`: it has no `event_id` and no
timestamp-first order for org-wide (all `event_type`s) paging. Matching rows therefore still need a sort
for the converted `(timestamp DESC, toString(event_id) DESC)` keyset; partitioning by month only prunes
parts for a bounded `from/to` range. Pagination is correct (no OFFSET) but scale residual remains.

Recommendation (for a coordinator/DB-enabled follow-up):

1. On a disposable ClickHouse matching the deployed version, try an order-matching projection whose key is
   ascending, so reverse scan gives the query's DESC order and expression matches the query exactly:
   ```sql
   ALTER TABLE analytics_events
     ADD PROJECTION IF NOT EXISTS analytics_events_org_ts_event_id
     (SELECT * ORDER BY (org_id, timestamp, toString(event_id)));
   ```
   Confirm with `EXPLAIN indexes = 1` (and `EXPLAIN`) that the `listEvents` query actually selects the
   projection; otherwise do not ship it (test raw `event_id` vs `toString(event_id)`/version support).
2. Only after syntax/planner validation, add it as the next numbered forward ClickHouse migration. If existing
   history must benefit, run `ALTER TABLE analytics_events MATERIALIZE PROJECTION ...` in an operational
   window (heavy mutation, extra storage) or let it materialize on new parts; never apply it in this lane.
3. If a projection cannot be made to satisfy the expression/order, the remaining option is a documented
   rebuild/swap to a table ordered by `(org_id, timestamp, event_id)` (or a companion ordered table) with
   backfill and compatibility handling — larger blast radius, not a safe blind migration.
4. Do not change the HTTP order/cursor shape to fit the existing table: it is the accepted behavior and
   cursor contract of the converted endpoint.

No ClickHouse migration or DDL was added or applied.

## Evidence

- `drizzle-kit generate` read 79 tables and reported
  `Your SQL migration file ➜ drizzle/0012_analytics_document_keyset_indexes.sql`; the generated file contains
  exactly the five `CREATE INDEX` statements above.
- Journal tail after generation: `idx 11 0011_route_layout_list_indexes`, `idx 12
  0012_analytics_document_keyset_indexes`; `meta/0012_snapshot.json` exists; migration-journal test passed
  its four checks (every file journalled, every entry has a file, no index gaps, snapshot for every entry).
- `drizzle-kit check`: `Everything's fine`.
- Schedules index test: 2 passed (old index retained; new schedules and run keyset names present).
- Documents index test: 2 passed (two documents indexes + snapshot index names present).
- Server typecheck: exit 0, no diagnostics.
- `git status --short` at handoff shows only the files listed above; no other lanes' files edited by this lane.

## Blockers

- None external. The remaining EXPLAIN/ClickHouse validation genuinely requires a database, which this lane
  was instructed not to apply/reset/start.

## Resume here

> Start from `main @ 58b938cf` plus this lane's uncommitted files (coordinator integrates). Review and commit
> the seven changed/added files, then in the DB-enabled gate apply `0012_analytics_document_keyset_indexes.sql`
> and EXPLAIN the five keyset queries to confirm index use (`documents` published-content + asset list,
> snapshot list, schedule list, schedule-runs list). Separately validate the ClickHouse projection SQL from
> §ClickHouse residual on a disposable ClickHouse of the deployed version before adding any DDL.
