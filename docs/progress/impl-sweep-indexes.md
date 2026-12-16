# impl-sweep-indexes — forward keyset indexes for paged documents/schedules

**State:** round 1 (`0012`) integrated; round 2 (`0015`) implemented and checked, uncommitted in shared `main`
worktree (coordinator integrates)
**Branch / SHA:** `main` @ `be314527` + uncommitted round-2 work
**Wave:** 2 — pagination sweep residual (round 2: remaining agents/evidence/webhooks/flags/release indexes)
**Owns:** documents/schedules/agents/evidence/webhooks/flags/release schema index declarations, Postgres
index migrations, ClickHouse ordering analysis
**Updated:** 2026-12-16T18:10:24-05:00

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

## Round 2 — forward index migration `0015_agents_evidence_flags_release_keyset_indexes` (base `be314527`)

Read the DDL sections of `impl-sweep-tail.md`, `impl-sweep-agents-evidence.md` and
`impl-sweep-audit-tail.md`. All 27 proposed index names were absent from every migration and schema. Existing
narrower indexes are retained (additive only; no `DROP`); no duplicate declarations were added.

### Round 2 files

- M `packages/server/src/domains/agent/schema.ts` (11 indexes: tasks 4, registered agents 2, approvals 1,
  drafts 3, kill switches 1)
- M `packages/server/src/domains/evidence/schema.ts` (11 indexes: records 4, links 2, audit 5)
- M `packages/server/src/domains/webhooks/schema.ts` (2)
- M `packages/server/src/domains/flags/schema.ts` (2)
- M `packages/server/src/domains/release/schema.ts` (1)
- M `packages/server/drizzle/meta/_journal.json` (idx 15 entry)
- A `packages/server/drizzle/0015_agents_evidence_flags_release_keyset_indexes.sql`
- A `packages/server/drizzle/meta/0014_snapshot.json` (backfilled, see below)
- A `packages/server/drizzle/meta/0015_snapshot.json`
- A `packages/server/src/domains/{agent,evidence,webhooks,flags,release}/schema-indexes.test.ts`

### 0015 SQL (27 `CREATE INDEX`, zero destructive statements)

All generated by Drizzle as btree indexes; `DESC NULLS LAST` is Drizzle's explicit ordering (every indexed
column is `NOT NULL`, so it is equivalent to the residual DDL's bare `DESC`). Exact SQL is in the migration
file. Index names and shapes:

- `evidence_audit_events`: `evidence_audit_org_recorded_id_idx` (`org_id, recorded_at DESC, id DESC`),
  `evidence_audit_org_subject_recorded_id_idx` (`org_id, subject_type, subject_id, recorded_at DESC, id DESC`),
  `evidence_audit_recorded_id_idx` (`recorded_at DESC, id DESC`),
  `evidence_audit_action_recorded_id_idx` (`action, recorded_at DESC, id DESC`),
  `evidence_audit_actor_recorded_id_idx` (`actor_type, actor_id, recorded_at DESC, id DESC`)
- `evidence_links`: `evidence_links_org_from_created_id_idx` (`org_id, from_id, created_at DESC, id DESC`),
  `evidence_links_org_to_created_id_idx` (`org_id, to_id, created_at DESC, id DESC`)
- `evidence_records`: `evidence_records_org_recorded_id_idx` (`org_id, recorded_at DESC, id DESC`),
  `evidence_records_org_type_recorded_id_idx` (`org_id, type, recorded_at DESC, id DESC`),
  `evidence_records_org_subject_recorded_id_idx`
  (`org_id, subject_type, subject_id, recorded_at DESC, id DESC`),
  `evidence_records_org_correlation_recorded_id_idx`
  (`org_id, correlation_id, recorded_at DESC, id DESC` **partial** `WHERE correlation_id IS NOT NULL`)
- `releases`: `releases_org_created_id_idx` (`org_id, created_at DESC, id DESC`)
- `flag_evaluations`: `flag_evals_flag_time_id_idx` (`flag_id, evaluated_at DESC, id DESC`)
- `flags`: `flags_org_status_key_id_idx` (`org_id, status, key, id` — all ASC)
- `agent_approvals`: `agent_approvals_org_task_created_id_idx`
  (`org_id, task_id, created_at DESC, id DESC`)
- `agent_drafts`: `agent_drafts_org_created_id_idx`, `agent_drafts_org_status_created_id_idx`,
  `agent_drafts_org_task_created_id_idx` (each `org_id, [status|task_id,] created_at DESC, id DESC`)
- `agent_kill_switches`: `agent_kill_switches_org_scope_created_id_idx`
  (`org_id, scope DESC, created_at ASC, id ASC`)
- `agent_tasks`: `agent_tasks_org_created_id_idx`, `agent_tasks_org_status_created_id_idx`,
  `agent_tasks_org_type_created_id_idx`, `agent_tasks_org_registered_created_id_idx`
  (each `org_id, [status|type|registered_agent_id,] created_at DESC, id DESC`)
- `registered_agents`: `registered_agents_org_slug_id_idx` (`org_id, slug, id`),
  `registered_agents_org_owner_idx` (`org_id, owner_user_id`)
- `webhook_outbound_deliveries`: `webhook_outbound_org_created_id_idx`
  (`org_id, created_at DESC, id DESC`)
- `webhook_subscriptions`: `webhook_subscriptions_org_created_id_idx`
  (`org_id, created_at DESC, id DESC`)

Every shape matches the converted adapter order: task/draft/approval/evidence lists are
`(org_id, [filter,] timestamp DESC, id DESC)`; registry is `(org_id, slug, id)` ascending; kill switches are
`scope DESC, created_at ASC, id ASC`; flags is `key ASC, id ASC`; evaluations `flag_id, evaluated_at DESC,
id DESC`; releases `org_id, created_at DESC, id DESC`; webhooks `org_id, created_at DESC, id DESC`.

### `0014` snapshot drift found and fixed

Base `be314527` contained `0014_content_admin_label_sort_indexes.sql` and its journal entry but **no
`meta/0014_snapshot.json`**. The first `db:generate` therefore diffed against 0013 and re-emitted the three
`content_admin_entries_org_{,type_,status_}label_idx` indexes (already created by 0014) alongside our 27.
Shipping that would make `0015` fail on existing deployments and also left the journal test's
snapshot-per-migration check unsatisfied.

Fix: backfilled `meta/0014_snapshot.json` as `0013_snapshot.json` + exactly the three 0014 label-index
definitions (new id `8a8523a2-27a9-425c-b437-b68b8443cb2a`, `prevId` = 0013 id
`72ce1e16-5639-4e28-83aa-d40a8c9d4207`), pointed the 0015 snapshot's `prevId` at it, and removed the three
re-emitted duplicate statements from 0015 so it contains only our 27. An assertion verified `0015` snapshot
minus our 27 indexes equals the backfilled 0014 state; a no-name `db:generate` then reported
`No schema changes, nothing to migrate`.

### Round 2 gates

| Gate | Command | Exit | Counts |
|---|---|---|---|
| Drizzle snapshot/consistency check | `pnpm --filter @noname/server db:check` | 0 | `Everything's fine` |
| Generator no-op after backfill | `pnpm --filter @noname/server db:generate` | 0 | 79 tables read; `No schema changes, nothing to migrate` |
| Schema index tests (8 files) | `pnpm exec vitest run packages/server/src/domains/{agent,evidence,webhooks,flags,release,documents,schedules,workflows}/schema-indexes.test.ts --config vitest.config.ts` | 0 | 8 files, 13 tests passed |
| Migration journal test | `pnpm exec vitest run packages/server/src/migration-journal.test.ts --config vitest.config.ts` | 0 | 1 file, 4 tests passed |
| Server typecheck | `pnpm --filter @noname/server typecheck` | 0 | clean |

No DB apply/migrate, reset/seed, stack, browser, full suite, build, or commit. DB apply and EXPLAIN of these
lists remain for the coordinator's DB-enabled gate.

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

> Start from `main @ be314527` plus this round's uncommitted files (coordinator integrates). Review and commit
> the round-2 schema/test/migration/snapshot set — including the backfilled `meta/0014_snapshot.json`, which is
> required for the generator and journal tests. In the DB-enabled gate apply
> `0015_agents_evidence_flags_release_keyset_indexes.sql` (and `0012` if not yet applied) and EXPLAIN the
> converted keyset queries for agent tasks/drafts/approvals/kill-switches/registry, evidence
> records/links/audit, webhooks, flags/evaluations and releases. Separately validate the ClickHouse projection
> SQL from §ClickHouse residual on a disposable ClickHouse of the deployed version before adding any DDL.
