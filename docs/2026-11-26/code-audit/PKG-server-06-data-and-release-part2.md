> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# `@noname/server` — audit, area 6: persistence, analytics, release/evidence, eval, reports, schedules (part 2)

> **Status:** analysis only; no code changed. **Date:** 2026-11-26.
> Read with: [rubric](01-SEVERITY-RUBRIC-AND-TAXONOMY.md) · [part 1](PKG-server-06-data-and-release.md) (contract, counts, findings table, `SRV-DO-01`–`06`).
> Section numbers continue part 1: §3 findings `SRV-DO-07`–`12`, then §4, §5, §6.

---

## 3. Findings in detail (continued)

### `SRV-DO-07` — one migration journal for 18 domain owners, and no rule for locks or backfills
- **Symptom:** all 65 tables are created and altered by one linear journal (29 files). There is no
  per-domain migration boundary, no down migration, and the repo's classifier files the dangerous
  statements as safe. Each hazard below was read in the SQL:
  - `0009` adds a **`NOT NULL` column with no default** to `agent_token_grants` — fails on any table with
    rows, and the file contains no backfill.
  - `0026` **drops two unique indexes on `documents` and recreates them in the same file** — a
    non-concurrent `CREATE INDEX` blocks writes for the rebuild, on the storefront read table.
  - `0012` adds `slug text DEFAULT '' NOT NULL`, silently stamping every existing row with `''` while
    `tenant_directory.slug` is uniquely indexed (`tenant-registry/schema.ts:36`) — a backfill producing
    a value the sibling table forbids.
  - **0 of 29** files use `CONCURRENTLY`; none sets `lock_timeout`.
- **Evidence:** `../../../packages/server/drizzle/0009_outstanding_jasper_sitwell.sql:1` (the whole file
  is `ALTER TABLE "agent_token_grants" ADD COLUMN "subject_user_id" text NOT NULL;`);
  `../../../packages/server/drizzle/0026_document_environment.sql:1-6`;
  `../../../packages/server/drizzle/0012_late_banshee.sql:1`. Deploy coupling:
  `deploy/base/app/api.yaml:137-158` runs `drizzle-kit migrate` as a Job before the API rolls out, so
  every schema change is a platform-wide gate at once. The classifier meant to catch this
  (`domains/release/migrations/classify.ts:29-36`) lists `ADD COLUMN` under **EXPAND**, has no
  `NOT NULL`/`CONCURRENTLY` rule, runs only when a release artifact of kind `migration_set` resolves to
  files (`domains/release/migration-policy.ts:8-31`, early return at `:26`), and its CLI
  (`scripts/classify-migrations.ts:58`) is not part of `pnpm verify` (`package.json:15`).
- **Root cause:** RC-D5 — the expand/contract vocabulary exists (`expand|backfill|destructive`) but
  encodes only *data-loss* destructiveness; lock level and backfill completeness are unmodelled, and the
  gate is opt-in per release artifact rather than mandatory per generated file.
- **Impact now:** `0009` cannot be applied to a non-empty production table; `0026` blocks document
  writes for the duration of the migrate Job; nothing in `verify` fails when either is committed.
- **Impact at 10×:** a rolling deploy straddles two schema versions with no expand/contract discipline;
  any table rewrite is a storefront outage window.
- **Fix:** extend the classifier with three rules and wire it into `pnpm verify` + a `db:generate`
  post-hook: (a) `ADD COLUMN … NOT NULL` without `DEFAULT` → `unsafe` unless followed in the same file by
  an `UPDATE` backfill and a separate `SET NOT NULL`; (b) `CREATE INDEX` / `DROP INDEX` / `ALTER COLUMN
  … TYPE` without `CONCURRENTLY` → `lock-heavy`; (c) a `DROP INDEX`+`CREATE` pair on one table must be
  `CONCURRENTLY` and outside a transaction. Document the convention in
  `docs/2026-10-24/DATABASE-MIGRATIONS.md` §4, which today documents only "generate, review, apply".
- **OSS precedent:** Rails' `strong_migrations` refuses `NOT NULL` without default, non-concurrent
  indexes and column-type changes on large tables, and names the safe alternative in the error;
  `gh-ost`/`pt-online-schema-change` supply the other half (the rewrite is a background copy, not a lock).
- **Effort / risk:** M / low (linter only, no data change); **Depends on:** `SRV-DO-06`.
- **Do not:** renumber or squash the journal — 29 files are already applied everywhere.

### `SRV-DO-08` — ClickHouse has a second, unversioned schema history executed by the app at boot
- **Symptom:** `analytics_events` is created and altered by application code, not by a migration. Every
  boot runs one `CREATE TABLE IF NOT EXISTS` and eight `ALTER TABLE … ADD/MODIFY COLUMN` statements,
  retried in a loop until success. Schema changes ship with code, in an order chosen at runtime, racing
  across replicas, with no record of what was applied.
- **Evidence:** `../../../packages/server/src/domains/analytics/adapters/clickhouse.ts:73-98` (DDL),
  `:102-111` (`SAFE_SCHEMA_UPGRADE_DDL`), `:113-119` (`ensureClickHouseTable` loops it), `:141-169`
  (background retry loop, `CLICKHOUSE_ENSURE_RETRY_MS`), started at
  `../../../packages/server/src/domains/analytics/index.ts:15` (`void startClickHouseEnsure()`) in every
  process that builds the domain — API and worker alike.
- **Root cause:** RC-D6 — the sink owns its own schema because it was treated as "just a sink"; the one
  database that has a TTL (90 days, `:97`) has no schema ledger at all.
- **Impact now:** a column rename needs a deploy that reads and writes both shapes, and `MODIFY COLUMN
  variant_id Nullable(String)` (`:110`) re-executes on every boot.
- **Impact at 10×:** a rolling deploy where old and new replicas both converge the schema; a failed
  `ALTER` on a real cluster leaves readiness false and analytics silently stops (correctly non-fatal —
  see §4).
- **Fix:** move the DDL to `packages/server/clickhouse/000{1..n}.sql`, applied by the existing `migrate`
  Job (an extra step with `clickhouse-client`) plus an applied-version table; reduce
  `startClickHouseEnsure` to a readiness probe (`SELECT … FROM system.tables`). Invariant: *no process
  mutates schema at boot.*
- **OSS precedent:** "migrations are a deploy step, never a boot step" is enforced by Flyway and
  Liquibase, both of which record an applied-version table and refuse application-startup DDL.
- **Effort / risk:** S / low; **Depends on:** `SRV-DO-07` (same gate).
- **Do not:** keep the ALTERs and add a "schema version" env var — the statements still race.

### `SRV-DO-09` — retention is opt-in per table: ten unbounded tables have no job
- **Symptom:** three tables have a gated sweep, six schedules exist, and every other append-only table
  grows forever with nothing that removes a row.
- **Evidence:** gates exist only for `flag_evaluations`
  (`../../../packages/server/src/domains/flags/evaluation-retention.ts:34`), `capability_idempotency`
  (`…/capabilities/idempotency-retention.ts:39`) and `provider_event_receipts`
  (`…/integrations/provider-event-retention.ts:37`). Scheduled definitions are exactly six
  (`../../../packages/server/src/domains/schedules/definitions.ts:23-68`: tenant purge, forms purge,
  comms scan, digest flush, workflow resume, workflow retention). Tables with neither, and no `delete(`
  in their adapters (`grep '\.delete\('` over `packages/server/src` = 86 matches, none for these):
  `comms_deliveries`, `comms_delivery_events`, `comms_contact_events`, `comms_inbox_items`,
  `comms_scheduled` (processed rows are only marked, `notifications/scheduled.ts:103-105`),
  `comms_digest_buffer` (flushed rows are only marked, `notifications/digest.ts:71-73`),
  `report_export_downloads`, `schedule_runs`, `document_ops`, `webhook_outbound_deliveries`.
  Correctly absent because bounded or deliberately kept: `analytics_events` (ClickHouse TTL 90d,
  `clickhouse.ts:97`), `evidence_*` and `release_attestations` (retention is "keep" and nothing deletes —
  matching `docs/2026-11-07/AUDIT-LOGGING-DESIGN.md:186-190`).
- **Root cause:** RC-D1 — `createRetentionGate` is a builder each caller must remember; there is no
  registry of "tables that grow" and no test that a new append-only table is registered.
- **Impact now:** local and e2e databases accumulate rows; `schedule_runs` and `report_export_downloads`
  grow with operator activity, not business volume.
- **Impact at 10×:** `comms_deliveries` is one row per message — same order of magnitude as sends; with
  no sweep, index size and vacuum load grow linearly and never recover.
- **Fix:** add `shared/retention-registry.ts` exporting `[{ table, windowDays, statement }]`; build one
  `schedule` definition per entry from it; add a test that every table matching
  `(_events|_runs|_deliveries|_ops|_downloads|_receipts)$` is registered or allowlisted with a reason.
  Marking-only tables get a "delete processed older than N" statement.
- **OSS precedent:** Discourse's `Jobs::CleanUp*` suite and Sidekiq periodic cleanups use one registry of
  (query, interval), one scheduler and one coverage test — so "is anything unbounded?" is answered by a
  file, not an audit.
- **Effort / risk:** M / low; **Depends on:** nothing (the schedule machinery exists).
- **Do not:** add ten ad-hoc `DELETE`s in adapters — that reproduces `SRV-DO-01`.

### `SRV-DO-10` — five hot queries have no matching index (and the ClickHouse sort key only half fits)
- **Symptom:** indexes are mostly single-column or ordered for writes; six recurring reads fall back to
  a scan or a sort. Verified case by case:
  1. `schedule_runs` by schedule — `where scheduleId = ? order by startedAt desc limit 50`
     (`schedules/service.ts:182-187`) vs the only index `(definition, started_at)`
     (`schedules/schema.ts:50`). **No index on `schedule_id`.**
  2. Comms delivery list — `org + order by created_at desc` with optional status
     (`notifications/adapters/postgres.ts:246-262`) vs single-column `org_id`, `status`, `created_at`
     (`notifications/schema.ts:48-53`). **No `(org_id, created_at)`.**
  3. Evidence record list — `org + order by recorded_at desc` with optional `type`
     (`evidence/adapters/postgres.ts:190-205`) vs `(org_id, type, recorded_at)` (`evidence/schema.ts:32`):
     `recorded_at` order is only servable when `type` is present.
  4. Comms due scan — `deliver_at <= now and processed_at is null and cancelled_at is null`
     (`notifications/scheduled.ts:85-93`) vs plain `(deliver_at)` (`notifications/schema.ts:265`).
     **Missing partial index matching the predicate** — the shape the repo already uses elsewhere.
  5. Machine transition relay — `published_at is null and success='true' and created_at <= ? order by
     created_at, id limit n` (`machines/adapters/postgres.ts:189-201`) vs the partial index on `(id)` with
     the same predicate (`machines/schema.ts:139-141`). **The index cannot supply the ORDER BY**, so the
     backlog is sorted on every poll — and the relay runs continuously (`bootstrap.ts:378-380`).
  6. Analytics reads filter `org_id` + `timestamp` and group by dimensions
     (`analytics/adapters/clickhouse.ts:277-306,331-362`), while the sort key is
     `(org_id, event_type, timestamp)` (`:96`). Only the `org_id` prefix is usable, so
     `ORDER BY timestamp DESC` and `GROUP BY variant_id` scan the tenant's 90 days.
- **Evidence:** the six `path:line` pairs above; 138 indexes for 65 tables in the final snapshot.
- **Root cause:** RC-D5 — indexes are added per column/per write as noticed, with no table of
  "hot query → serving index" and no test that fails when one is missing.
- **Impact now:** all six are operator- or background-facing: latency and CPU, not errors.
- **Impact at 10×:** the relay poll (`#5`) sorts a growing backlog every few seconds; `#1` and `#3` are
  the audit/history screens an operator opens during an incident, exactly when the table is largest.
- **Fix:** one migration, all `CONCURRENTLY` (after `SRV-DO-07`): `schedule_runs(schedule_id, started_at
  desc)`, `comms_deliveries(org_id, created_at desc)`, `evidence_records(org_id, recorded_at desc)`,
  partial `comms_scheduled(deliver_at) where processed_at is null and cancelled_at is null`, and replace
  the relay index with partial `machine_transitions(created_at, id) where published_at is null and
  success='true'`. For ClickHouse, reorder to `(org_id, timestamp)` with `event_type` as a secondary or
  add a projection per read shape. Then add the coverage test in §5.
- **OSS precedent:** the `pg_stat_statements`-driven index review GitLab's database team runs is
  organised as an explicit query→index catalogue with a CI check per named query — which transfers as a
  test table, not as a tool.
- **Effort / risk:** S / low; **Depends on:** `SRV-DO-07`.
- **Do not:** add the indexes without the partial predicates — a full `(created_at, id)` index on
  `machine_transitions` grows with every transition ever written.

### `SRV-DO-11` — analytics query parameters are validated in the adapter, not at the route
- **Symptom:** an unparseable `from`/`to` yields a 500 instead of a 400; `POST /segment-events` accepts
  an unbounded `limit`; `GET /conversions` has no `LIMIT`; `signalCategories` is accepted and silently
  ignored.
- **Evidence:** `../../../packages/server/src/domains/analytics/query-filters.ts:3-9` returns
  `new Date(raw)` with no validity check, and the adapter calls `.toISOString()` on it —
  `../../../packages/server/src/domains/analytics/adapters/clickhouse.ts:312,352,392` — which throws
  `RangeError: Invalid time value` for `from=garbage`. `routes/query.ts:139-146` passes
  `limit: body.limit || undefined` straight through (no `parseLimitOffset`, unlike `/events` at `:71`),
  and `conversionRates` has **no** `LIMIT` (`clickhouse.ts:371-395`) while `aggregate` does (`:347`).
  `segmentEvents` never reads `filters.signalCategories` (`:417-494`) although the route advertises it.
- **Root cause:** RC-D4 — the query contract lives in TypeScript types with no runtime validation, so the
  only validator is the place that breaks first.
- **Impact now:** a malformed dashboard link is a 500 in the log; an unbounded `limit` lets a caller ask
  ClickHouse for every cluster over a 90-day range.
- **Impact at 10×:** unvalidated ranges turn each dashboard refresh into a full-window aggregation.
- **Fix:** one `parseAnalyticsQuery(c)` beside `parseLimitOffset` returning a discriminated result (400
  naming the field), used by all five routes; clamp `limit` to `maxLimit: 200`; add `LIMIT` to
  `conversionRates`; delete `signalCategories` from the DTO or implement it. Invariant: *an adapter never
  receives an unvalidated date.*
- **OSS precedent:** Grafana validates the time range at the HTTP layer before it reaches any datasource
  plugin, so a bad dashboard cannot become a datasource-level scan.
- **Effort / risk:** S / low; **Depends on:** nothing.
- **Do not:** coerce with `new Date(x) || undefined` — an invalid date is not a missing one.

### `SRV-DO-12` — "API" vs "worker" is an env flag, and the default is "both in one process"
- **Symptom:** eval and analytics workers start as a side effect of building their domain, which is also
  where the routes come from. `workersEnabled()` defaults to **true**, so any deployment that does not set
  `RUN_WORKERS=false` runs eval sweeps (browser-driven, 120 s lock) and analytics ingest inside the
  process serving HTTP, sharing one 10-connection pool.
- **Evidence:** `../../../packages/server/src/domains/eval/index.ts:26` (`worker:
  startEvalWorker(deps.evidence)` inside `createEvalDomain`), called from `bootstrap.ts:964-970`; same
  shape at `domains/analytics/index.ts:22`; default at
  `../../../packages/server/src/platform/worker-runtime.ts:21-23` (`envFlag("RUN_WORKERS", true)`); pool size
  at `../../../packages/server/src/drizzle.ts:20` (`postgres(connectionString, { max: 10 })`); eval lock at
  `domains/eval/worker.ts:24` (`lockDuration: 120_000`). The k8s base sets it correctly —
  `deploy/base/app/api.yaml:66` (`false`) and `:123` (`true`) — so the separation is a property of one
  manifest, not of the code.
- **Root cause:** RC-D2 — the process's role is ambient environment state read deep inside domain
  factories, instead of an explicit parameter of the composition root.
- **Impact now:** `pnpm dev`, docker-compose and every test boot run eval in the API process; a single
  `EVAL_WORKER_CONCURRENCY` change competes with request handling for the same 10 connections.
- **Impact at 10×:** the API replica set cannot scale without also multiplying eval and ingest workers; a
  browser-heavy sweep starves HTTP under exactly the load that needs it.
- **Fix:** pass `{ runWorkers: boolean }` into `createApp()` from `index.ts`/`worker.ts` and delete
  `workersEnabled()` from the domain factories; default `false` in the API entrypoint, `true` in the
  worker entrypoint. A process then cannot be both by accident, and the manifests can drop the flag.
- **OSS precedent:** the web/worker dyno split (Heroku, Sidekiq; Celery's `-B` discouraged in production)
  makes the role a property of the entrypoint, not of a variable read five layers down.
- **Effort / risk:** S / low; **Depends on:** nothing.
- **Do not:** flip the default to `false` without changing `worker.ts` — the worker would start nothing.

---

## 4. What is already right (protect it)

- **Evidence indexing is deliberate and documented**: partial unique idempotency indexes
  (`evidence/schema.ts:46-48,75-77,134-136`), a partial correlation index whose reason is written out
  (`:43-45`), and a chain head served by `(org_id, sequence)` (`:133`). `SRV-DO-10` must not add
  overlapping indexes here.
- **Attestation is append-only by construction, not convention**: one build attestation per release
  (partial unique, `attestation/schema.ts:60-62`), one sequence per org unique (`:58`), the chain written
  under a transaction-scoped advisory lock (`attestation/adapters/postgres.ts:83-122`), and *no* FK to
  `releases` on purpose with the reason documented (`attestation/schema.ts:20-28`).
- **The audit adapter's write path is genuinely insert-only** (`evidence/adapters/postgres.ts:38-46,
  68-78,99-103,158-169`) — `SRV-DO-04` is about privileges, not about a mutation bug.
- **Tenant discipline in schema shape is good**: 60/65 tables carry `org_id`; the five that do not are a
  child with an FK (`release_artifacts`), platform-scoped tables guarded on every route (`schedules`,
  `schedule_runs` — `schedules/api.ts:18-23` calls `requirePlatformOperator`), or tables reached through a
  tenant-scoped parent (`comms_consent_state`, `notifications/adapters/postgres-contacts.ts:199-207`;
  `workflow_run_events`, reached only by `run_id` after an org check). The storefront slug lookup has a
  purpose-built expression index (`documents/schema.ts:111-124`). The only org-less query,
  `listAuditAcross` (`evidence/adapters/postgres.ts:249-277`, documented as deliberately cross-tenant),
  is served solely by `createPlatformAuditRoutes` behind `requirePlatformOperator` + `PLATFORM_AUDIT_READ`
  (`evidence/platform-audit.ts:32-36`). **No cross-tenant read reachable from a tenant route was found.**
- **Migrations are applied by a Job, not at boot** (`deploy/base/app/api.yaml:137-158`), so a failed
  migration is a visible failed object and the API does not roll out.
- **ClickHouse failure does not gate boot** (`analytics/index.ts:13-15`, `clickhouse.ts:135-169`) and
  readiness surfaces through `/health` — the right shape, even though write-path isolation is incomplete
  (`SRV-DO-02`).
- **Report download is streaming and the row is the authority**: `Readable.toWeb(stream)` makes the
  download path O(1) in memory (`reports/routes.ts:74`), a deleted row 410s even with a valid signature
  (`reports/service.ts:91-95`), the bucket is private with no public URL (`reports/storage.ts:54-56`), and
  production without R2 is a boot failure rather than a filesystem fallback (`:115-120`).
- **CSV escaping is RFC 4180-correct and injection-guarded**, with the tab prefix and a comment explaining
  why not `'` (`shared/csv.ts:1-24`).
- **The retention gate itself is well-built** (`shared/retention.ts:55-103`: interval claimed before the
  await, single in-flight sweep, never propagates into the caller) — the defect is adoption, not design.

---

## 5. Enforcement (make it stay fixed)

1. **Schema contract test** — `packages/server/src/domains/tenancy/schema-contract.test.ts` (~80 lines):
   walk every `pgTable` exported from `domains/**` with drizzle's `getTableConfig()` and assert (a)
   `org_id` present, or the name is in `NON_TENANT_TABLES` with a one-line reason; (b) at least one index
   whose first column is `org_id`, or `org_id` is the PK; (c) every `*_id` text column on a non-tenant
   table has a documented reason. Fails today on `drizzle.config.ts:22` and would have caught
   `comms_consent_state` before it was written.
2. **Migration linter rule** — extend `packages/server/src/domains/release/migrations/classify.ts` with
   `UNSAFE` rules for `add column … not null` without `default`, `create index`/`drop index`/`alter column
   … type` without `concurrently`, and `drop index`+`create index` on one table in one file. Add
   `"migrations:lint": "tsx scripts/classify-migrations.ts --block-unsafe"` to the root `package.json` and
   append it to `verify` (`package.json:15`). `0009` and `0026` then fail, which is the point. Record
   expand/contract as the required sequence (`add nullable → backfill → set not null → drop`) in
   `docs/2026-10-24/DATABASE-MIGRATIONS.md` §4, and note there is **no CI workflow in the checkout**, so
   `verify` is the only gate.
3. **Index coverage test** — `packages/server/src/db/index-coverage.test.ts`: a literal table of
   `{ table, columns, partialPredicate, querySite }` for the six cases in `SRV-DO-10`, asserted against
   `getTableConfig(table).indexes`. Adding a hot query without an index means adding a row that fails.
4. **Retention registry test** — `shared/retention-registry.ts` (new) plus a test that every table whose
   name matches `(_events|_runs|_deliveries|_ops|_downloads|_receipts)$` is registered with a window or
   allowlisted with a reason; `SRV-DO-09` becomes a failing list rather than a survey.
5. **Audit immutability test** — `packages/server/src/domains/evidence/immutability.test.ts` against the
   integration database: `UPDATE evidence_audit_events SET metadata='{}' WHERE id = …` must raise
   `insufficient_privilege` for the app role (the acceptance test at
   `docs/2026-11-07/AUDIT-LOGGING-DESIGN.md:252`), and `verifyAuditChain` over that org's rows must return
   `{ ok: false, reason: "hash_mismatch" }` when the same edit is made by the migrator role. Two asserts,
   two findings (`SRV-DO-03`, `SRV-DO-04`) closed together.
6. **Dataset authorisation test** — in `reports/service.test.ts`: an actor holding `REPORTS_EXPORT` but not
   the dataset's `permission` gets 403; plus a registry test that every registered dataset's `permission`
   is a key some role actually holds.
7. **Streaming-export guard** — replace `csvDocument(rows)` (`shared/csv.ts:39-41`) with
   `csvStream(asyncIterable)` feeding `storage.putStream`, and add a test that generates 10 000 rows from a
   one-row-at-a-time source and asserts peak retained bytes < 4 MB. Today `reports/service.ts:48-51` holds
   three copies (row array → joined string → `Buffer.from`), so a 10 000-row export of PII-heavy
   submissions is a deliberately avoidable memory spike.

---

## 6. Not verified

- **Whether `drizzle-kit generate` errors or silently ignores the dangling schema path.** Only `db:check`
  was executed (it passed). One-step check: `pnpm --filter @noname/server db:generate --name probe`, read
  the exit code, discard the generated file.
- **Real lock behaviour of `0026` on a populated `documents` table.** The statements were read; lock
  duration and whether drizzle wraps the file in one transaction were not measured. One-step check: apply
  `0026` to a copy with ~1M rows while watching `pg_locks`/`pg_stat_activity`.
- **Whether any ClickHouse query is slow at current volume, and whether `ingestBatch` collapses to one
  `INSERT` per job.** Static-only: no ClickHouse instance was queried.
- **Whether the deployed app role has `UPDATE` on evidence tables in any managed Postgres.** No
  `GRANT`/`REVOKE` exists in the repo, but privileges could be provisioned out of band. One-step check:
  `SELECT has_table_privilege('noname','evidence_audit_events','UPDATE')` per environment.
- **Whether any environment runs the API with `RUN_WORKERS` unset.** Only `deploy/base/**` was read; no
  `docker-compose.yml` exists at the checkout root to cross-check.
- **The `integrityHash` column's intent** — declared (`evidence/schema.ts:29`), never written; whether it
  is dead or a planned second chain is not established.
- **`findByReleaseAndKind` ordering for `approval` attestations** — `attestation/adapters/postgres.ts:45-58`
  has no `ORDER BY`; harmless today because only `build` is queried (`attestation/service.ts:32,79,86`),
  not proven for future callers.
- **Row counts and hot-table sizes** — no database was connected to, so every "at 10×" statement is
  reasoning from schema and call sites, not measurement.
