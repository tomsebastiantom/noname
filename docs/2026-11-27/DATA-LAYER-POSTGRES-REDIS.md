> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# Data layer review — PostgreSQL and Redis/Dragonfly — 2026-11-27

> **Status 2026-11-28 — snapshot, not a live register.** This document records the measured state of 2026-11-27
> and is not updated. For what is fixed, partial, open or deferred — with evidence per finding — read
> [FINDINGS-STATUS.md](../2026-11-28/FINDINGS-STATUS.md). P2/P8/P9 and R1/R2/R4/R6/R7/R9 are closed; R3 needs a
> re-measure; R8 is no longer applicable (the manifest became a computed document, see
> [BOOTSTRAP-AND-MANIFEST](../2026-11-28/BOOTSTRAP-AND-MANIFEST.md)); P1/P3–P7/P10 and R5 are deferred on their triggers.

> **Date:** 2026-11-27 · **Skills:** `postgresql` (JSONB/CTE/index/tuning/replication) and `redis` (structures, caching patterns, pub/sub, scripting) · **Scope:** `packages/server` data access — 29 Drizzle migrations (65 tables, 140 index statements; live: 63 tables, 196 indexes), 77 raw `sql` blocks — plus the Redis client sites, `docker-compose.yml` and `deploy/base/infra/dragonfly.yaml`.
> **Status:** v2 — **measured against the live k3s stack, not just the source.** New file; no source, schema or manifest changed, and no earlier analysis document modified.
> **Live environment (read on 2026-11-27 18:38 UTC):** PostgreSQL **16.15** on `127.0.0.1:30432` (NodePort), database `app`, **15 MB**; Dragonfly reporting `redis_version 7.4.0`, `redis_mode=cluster`, on `127.0.0.1:30379`, uptime **933,174 s (10.8 days)**, 152 keys. Both reached through the Rancher Desktop k3s cluster. `EXPLAIN (ANALYZE, BUFFERS)` was executed for four queries; `INFO`, `SLOWLOG`, `CONFIG GET`, `SCAN` and `TTL` were read. **Receipts in §1b.**
> **Still not verified:** no load test, no concurrent-user run, no failover test. Plan timings below are single-execution on a small dataset — they prove *plan shape*, not production latency.

---

## 1. What each store is for (as built)

| Store | Role | Evidence |
|---|---|---|
| **PostgreSQL 16** | System of record: documents/content, audiences, flags, machines, workflows, evidence, comms, forms, releases, tenants, webhooks | 29 migrations; live: **63 tables**, 196 indexes, 15 MB |
| **Dragonfly** (Redis protocol) | BullMQ queues + workers, rate-limit counters, breaker state, catalog-manifest cache, cross-replica fan-out | 5 explicit client sites + per-queue connections; live: 152 keys, all BullMQ except one |
| **ClickHouse** | Analytics events and spans | `domains/analytics/adapters/clickhouse.ts` — already the right boundary; both skills say *not* to put large OLAP in Postgres or Redis |
| **S3/R2** | Assets; collab blobs moved to Postgres (`0ff8e51`) | `domains/documents/adapters/r2.ts` |

**Verdict:** the split is correct by both skills' boundaries. The problems are inside each store.

---

## 1b. Live measurements — the receipts (2026-11-27 18:38 UTC)

### PostgreSQL

| Measure | Value |
|---|---|
| Version / DB size | PostgreSQL 16.15 · `app` · **15 MB** |
| Tables / indexes / FKs | **63 tables** (65 in migrations) · **196 indexes** (140 create-index statements) · **8 FKs** |
| GIN / BRIN / GiST indexes | **0** |
| Extensions installed | `pgcrypto`, `uuid-ossp`, **`pg_trgm`** — **`pg_stat_statements` absent** |
| `max_connections` / current | 100 / 1 active |
| `shared_buffers` / `work_mem` / `effective_cache_size` | 160 MB / 4 MB / 5 GB |
| `statement_timeout` / `lock_timeout` / `idle_in_transaction_session_timeout` | **0 / 0 / 0** (no limits) |
| `log_min_duration_statement` / `track_io_timing` | **-1 (off) / off** |
| `autovacuum` / `naptime` | on / 60 s |

Largest relations and their scan mix (`pg_stat_user_tables`):

| Table | Size | Live rows | seq_scan | idx_scan | Dead |
|---|---:|---:|---:|---:|---:|
| `schedule_runs` | 2,496 kB | 5,614 | 313 | 5,500 | 163 |
| `document_ops` | 400 kB | 385 | 0 | 185 | 2 |
| `documents` | 392 kB | 57 | 170 | 3,118 | 12 |
| `flag_evaluations` | 248 kB | 385 | 1 | 71 | 0 |
| `comms_deliveries` | 224 kB | 10 | 2 | 110 | **36** |
| `workflow_runs` | 112 kB | **0** | 1,368 | 285 | 45 |
| `form_submissions` | 96 kB | 21 | 20 | 36 | 1 |

### Dragonfly

| Measure | Value |
|---|---|
| Version / mode / uptime | 7.4.0 · `cluster` (emulated) · 933,174 s |
| Used / peak / max memory | 2.53 MiB / 2.66 MiB / **819.20 MiB** |
| Eviction policy | **`noeviction`** (from `INFO memory`; `CONFIG GET maxmemory-policy` returns empty on Dragonfly) |
| Evicted / expired keys | **0 / 71,346** |
| Keys / keys-with-TTL | 152 / **0** (`expires=0`) |
| Keyspace hits / misses | 652,629 / 1,429,495 (31% — dominated by queue probing, not cache) |
| Connections received | **81,360** (~1.6/s over 10.8 days) |
| `PING` calls | **123,410** (avg 167 µs) |
| Top command | `evalsha` **497,904** calls, avg **269 µs**, **134 s** total CPU |
| Slow log | 10 entries, **all `PING` at 11–14 ms**, from distinct client ports |
| Persistence | `last_saved_file` **empty**, `rdb_changes_since_last_success_save` **351,489**, last success **10.8 days ago (process start)** |
| Manifest key | `tenant:manifest:398655937176469540` — type `string`, **58 bytes**, `ttl=-1` |

Three predictions from v1 of this document were **wrong**, and the live run is what corrected them:

1. **"0 GIN indexes therefore no extension"** — wrong: `pg_trgm` **is** installed (out-of-band, not in any migration). The gap is the missing *index*, not the extension. Cheaper fix than I wrote.
2. **"the workflow claim query may be unindexed"** — wrong: `workflow_runs_due (status, next_step_at)` exists and is the right index. The 1,368 `seq_scan`s are the planner correctly choosing a sequential scan on an **empty table**.
3. **"the manifest cache may be a big key"** — wrong: 58 bytes.

---

## 2. What is already right (do not "optimize" these away)

1. **Partial + expression indexes exist**: `documents_store_slug_unique` is `btree ((data->>'slug')) WHERE type='tenant_settings' AND key='default'`, and idempotency lookups are partial unique indexes on `(org_id, type, idempotency_key)`.
2. **The work-claim index exists** — `workflow_runs_due (status, next_step_at)` plus `workflow_runs_lease (status, lease_expires_at)`, and the claim uses `FOR UPDATE SKIP LOCKED` in one statement (`workflows/store.ts:174`). That is the pattern the Postgres skill recommends, already implemented.
3. **`documents` is index-served in production shape**: 3,118 index scans vs 170 sequential on 57 rows.
4. **Idempotency enforced by the database**, not by application checks.
5. **No `KEYS` misuse**: the only `SCAN` in the live histogram is the one this review ran (1 call). No `KEYS`, no `FLUSHALL`, no `MONITOR`.
6. **No hand-rolled Redlock** — 0 `SET … NX` lock implementations; locking is BullMQ's, with `--lock_on_hashtags` configured in both compose and the k3s Deployment, which is exactly what the skill requires.
7. **`REDIS_URL` parsing is production-grade** — TLS, ACL username and db index all honoured (`shared/redis.ts:1-27`).
8. **Fan-out health is connection-driven and publishes are bounded at 2 s** (`shared/redis-fanout.ts:1-27`).
9. **Set-based batching where it matters** — `jsonb_agg(... order by …)` builds a digest in one statement (`notifications/digest.ts:68`).

---

## 3. PostgreSQL — what to fix

### 🟡 P1 — `pg_trgm` is installed; the trigram index it exists for is not

**Symptom:** 78 JSONB columns and 21 JSONB path predicates (7 files), **0 GIN indexes**. Live: `documents` search by `meta->>'searchText' ILIKE` and by `data->>'hash'` both run as `Seq Scan … Rows Removed by Filter: 57` (Execution 0.110 ms / 0.061 ms). `pg_trgm` is present and unused.

**Severity, measured honestly:** at **57 rows** the sequential scan is the *correct* plan — the index will not be chosen, and creating it now would buy nothing today. This is a **capacity trigger, not a current defect**. The unindexed predicates are: `meta->>'searchText' ILIKE '%…%'` (`documents/adapters/postgres.ts:541`, needs trigram GIN — a btree cannot serve a leading wildcard), `data->>'hash'` (`:556`), `data->'integrations'->'stripe'->>'connectionId'` (`:101-102`), `jsonb_path_exists` (`:96`) and `input->>'targetLayoutDocumentId'` (`agent/adapters/postgres.ts:63`).

**Fix — when `documents` passes ~10k rows (or immediately, it is cheap):**

```sql
-- pg_trgm already installed; this is the missing object
CREATE INDEX CONCURRENTLY documents_search_trgm_idx
  ON documents USING gin ((meta->>'searchText') gin_trgm_ops);
CREATE INDEX CONCURRENTLY documents_data_path_ops_idx
  ON documents USING gin (data jsonb_path_ops);
CREATE INDEX CONCURRENTLY documents_content_hash_idx
  ON documents ((data->>'hash'));
```

**Operational note that matters more than the SQL:** `CREATE INDEX CONCURRENTLY` cannot run inside a transaction, and the Drizzle migrator wraps a migration in one — so this needs a separate non-transactional step, not a `0029_*.sql` append. Doing it inside the migration turns a routine deploy into a write lock on `documents`.

### 🔴 P2 — The database is unobservable and unbounded (measured)

**Symptom (all live):** `pg_stat_statements` is **not installed** (only `pgcrypto`, `uuid-ossp`, `pg_trgm`); `log_min_duration_statement = -1` (no slow-query log); `track_io_timing = off`; and all three guard rails are **0**: `statement_timeout`, `lock_timeout`, `idle_in_transaction_session_timeout`.

**Consequence (this is the highest-severity database finding, higher than any missing index):** a single runaway query — an accidental cross-tenant scan, a lost `WHERE`, a lock wait — runs until it finishes, holds one of the pool's 10 connections (`drizzle.ts:23`), and leaves no log line on the server. With `max_connections=100` and no PgBouncer, a handful of such queries plus a few replicas is a full outage with no evidence to diagnose it. Nothing in this stack can currently answer "what was slow at 03:00".

**Fix:** `ALTER SYSTEM SET statement_timeout = '30s'; lock_timeout = '5s'; idle_in_transaction_session_timeout = '60s'; log_min_duration_statement = '500ms'; track_io_timing = on;` then `pg_reload_conf()`, and add `pg_stat_statements` to `shared_preload_libraries` (needs a server restart) plus `CREATE EXTENSION pg_stat_statements`. The 30 s statement timeout is deliberately above the workflow's 30 s advance ceiling, so it does not break the runner.

### 🟡 P3 — UUID v4 primary keys on 59 tables (skill gotcha #10)

**Symptom:** `"id" uuid PRIMARY KEY DEFAULT gen_random_uuid()` in 59 places.

**Consequence:** random keys scatter B-tree inserts. At today's 57–5,614 rows this is not measurable, so severity is forward-looking: the high-write tables (`evidence_records`, `workflow_run_events`, `comms_deliveries`, `form_submissions`) pay 2–3× insert cost once they are large.

**Fix (forward-only, no rewrite):** new append-only tables get a time-ordered id (`uuidv7()` or `bigint generated always as identity`); do not migrate existing keys — rewriting a primary key costs more than the win.

### 🟡 P4 — Referential integrity is a release-domain-only property (measured)

**Symptom:** live: 8 foreign keys exist, and **all 8 are in the release domain** — `release_artifacts.release_id`, `release_environments.active_release_id`, `release_environments.previous_release_id`, `tenant_release_pointers.release_id`, `tenant_release_pointers.previous_release_id`, `release_channels.release_id`, `release_channels.previous_release_id`, `audience_experience_outcomes.decision_id`. Every other relation — `form_submissions.form_id`, `workflow_runs.workflow_id`, `documents.collection_id` — has none. Row-level security: **0**.

**Consequence:** an orphan row is possible wherever the application forgets a check, and it surfaces later as a broken join rather than a write error. When FKs are added, each child column needs its own index or every parent delete scans the child (skill gotcha #12). RLS stays out until the acting-org derivation is fixed (the 2026-11-26 audit's tenant finding) — otherwise it adds the appearance of isolation around the same hole.

**Fix:** add FKs for the relations the code already assumes, with child indexes, using `NOT VALID` + `VALIDATE CONSTRAINT` to avoid a long lock; do it in one migration per domain.

### 🟡 P5 — Pool of 10 per process, no PgBouncer, ceiling 100 (measured)

**Symptom:** `postgres(connectionString, { max: 10 })` (`drizzle.ts:23`); `max_connections = 100`; live connection count 1 (idle dev). 9 worker entry points (`domains/*/{worker,broadcast-worker,provider-event-worker,outbound-worker}.ts`) each add their own.

**Consequence:** with R API replicas and W workers the ceiling is `10R + workers` against 100; each connection costs 5–10 MB (skill gotcha #2). It is not pressed today — it will be the first thing a second replica reveals.

**Fix:** PgBouncer in transaction mode in front of the API (session mode for anything holding prepared statements across transactions), then raise `max` deliberately behind it.

### 🟡 P6 — `count(*)::int` totals on tables that grow (9 sites)

**Symptom:** `forms/adapters/postgres.ts:152`, `notifications/adapters/postgres-contacts.ts:258`, `notifications/adapters/postgres.ts:465`, `reports/adapters/postgres.ts:96`, `workflows/store.ts:236` + 4 more.

**Consequence:** a total-count is a full scan per page view (skill gotcha #11); `form_submissions` and `comms_deliveries` are the unbounded ones. Live sizes are 21 and 10 rows — no cost today, linear cost later.

**Fix:** `pg_class.reltuples` for the display count on the two largest, or a counter row updated in the same transaction. Keep exact counts where the table is bounded.

### 🟡 P7 — OFFSET pagination on four lists (measured as correct today)

**Symptom:** `documents/adapters/postgres.ts:200,232`, `notifications/adapters/postgres.ts:260,448`. Live plan for the deep page: `Sort (quicksort 28 kB) → Seq Scan on documents (55 rows)`, Execution 0.153 ms.

**Consequence:** linear cost in page depth once the table is large. Today it is free, which is why this stays a Warning and not a defect.

**Fix:** keyset pagination (`WHERE (created_at, id) < ($cursor)`) behind the same API shape; `documents_tenant_type` already leads with `org_id`.

### 🟡 P8 — The hottest table's list query has no usable index (measured)

**Symptom:** `schedule_runs` is the largest relation (5,614 rows, 2,496 kB) and the only table with real write churn: **5,610 inserts, 5,606 updates**. Its indexes are `(definition, started_at)` and `pkey` — there is no index on `started_at` alone or on `(org_id, …)`. A "most recent runs" read therefore plans as:

```
Limit → Sort (top-N heapsort, 35 kB) → Seq Scan on schedule_runs (5,614 rows, 219 buffers)   Execution 3.032 ms
```

**Consequence:** a 3 ms scan today, growing linearly with every scheduler tick (one insert + one update per run, forever). This is the first query in the system that will show up as a slow endpoint, and it is invisible in the current scan stats because 5,500 of the reads still hit the `pkey` path.

**Fix:** `CREATE INDEX schedule_runs_started_idx ON schedule_runs (started_at DESC);` (or `(org_id, started_at DESC)` if the list is tenant-scoped — check the route). Add retention/partitioning for `schedule_runs` at the same time: it is append-only history.

### 🟡 P9 — Churn tables are never vacuumed (measured)

**Symptom:** `last_autovacuum` is **`never`** for `comms_deliveries` (10 live rows, **36 dead**, 52 updates), `content_teams` (0 live / 7 dead), `content_collections` (0 / 7), `content_snapshots` (1 / 7), `machine_transitions` (5 / 5). `workflow_runs` holds 45 dead against 0 live rows. Autovacuum is on with `naptime = 60s`, but the default threshold (`50 + 0.2 × rows`) is never reached on tables this small.

**Consequence:** bloated relations and stale statistics on exactly the tables that are rewritten constantly (`comms_deliveries` is an update-in-place status table). Wasted space is trivial now; **stale planner statistics are not** — they are why the planner keeps choosing sequential scans and why estimates drift. On a small table it is harmless; the pattern is the one that becomes a production incident at 10× volume.

**Fix:** per-table autovacuum settings for the churn tables: `ALTER TABLE comms_deliveries SET (autovacuum_vacuum_scale_factor = 0.02, autovacuum_analyze_scale_factor = 0.02);` — the skill's gotcha #6, applied narrowly rather than globally.

### 🟢 P10 — Partitioning is still not needed — but the trigger now has a number

**Symptom:** 0 `PARTITION BY`; the largest live table is 2.5 MB.

**Consequence:** none today (skill Q12: below ~100 GB the operational cost exceeds the win).

**Fix:** record the trigger next to the retention schedule: "partition `schedule_runs` and `evidence_records` when either passes 100 GB, or when the retention job is disabled".

---

## 4. Redis / Dragonfly — what to fix

### 🔴 R1 — Queue state is not persisted at all (measured)

**Symptom:** `deploy/base/infra/dragonfly.yaml` is a **Deployment with no volume, no PVC and no snapshot flags**; its args are only `--proactor_threads=1 --cluster_mode=emulated --lock_on_hashtags`. Live: `last_saved_file` is **empty**, `last_success_save` = process start (**10.8 days ago**), and `rdb_changes_since_last_success_save` = **351,489**.

**Consequence:** every queued, retrying or scheduled BullMQ job — digest sends, marketing broadcasts, webhook deliveries, tenant provisioning, catalog builds (the live keys show all of these) — exists **only in the memory of one pod**. Any restart (deploy, node drain, k3s upgrade, laptop sleep) destroys 351k un-checkpointed writes. The `bull:{platform-schedules}` repeat configs (119 keys) go with them, so scheduled sweeps stop silently until something re-registers them. The container also has no `--maxmemory`; the observed 819 MiB is Dragonfly's default 80% of the 1 GiB limit, so the ceiling moves if the limit moves.

Scope stated plainly: this is the local/cluster k3s environment and the repo's only Dragonfly definition — there is no production overlay for it. The mechanism is certain; the exposure is "wherever this manifest is used".

**Fix:** add a PVC mounted at `/data` plus `--dir /data` (and either periodic `SAVE`/snapshot flags or a sidecar `redis-cli SAVE`), and set `--maxmemory` explicitly rather than inheriting 80% of the pod limit. Then verify with `INFO persistence` that `last_saved_file` is non-empty and `rdb_changes_since_last_success_save` falls.

### 🟡 R2 — `noeviction` on a 1-vCPU, 819 MiB instance that also serves as the cache

**Symptom:** `maxmemory = 819.20 MiB`, policy **`noeviction`**, `evicted_keys = 0`. The same instance holds both the BullMQ keys and the `tenant:manifest` cache.

**Consequence:** at the ceiling, writes fail (`OOM command not allowed`) — new jobs cannot be enqueued, which presents as "the platform stopped sending" rather than as a Redis error. Turning on eviction instead would evict queue keys and lose jobs. The skill's anti-pattern #10 (don't share one instance across workloads) is the only answer that fixes both.

**Fix:** split — a queue instance with an explicit `--maxmemory` and no eviction, and a cache instance with `cache_mode=true` for the manifest cache. If splitting is too much for now, at least pin `--maxmemory` and monitor `memory_used` against it.

### 🟡 R3 — One proactor thread, 100 m CPU request, and the queue's Lua dominates (measured)

**Symptom:** `--proactor_threads=1` with `requests.cpu: 100m` and no CPU limit; `evalsha` is called **497,904** times at **269 µs** each = **134 s** of command time, and the slow log's only entries are **`PING` at 11–14 ms** (from the readiness probe's fresh connections).

**Consequence:** every command is serialized behind that one thread, so a 10 ms stall in `PING` means a 10 ms stall in every job move. The measured PING latency is the cleanest evidence that the CPU budget is the current bottleneck, not memory.

**Fix:** raise `requests.cpu` to at least 1 and give `--proactor_threads` one thread per allocated core (Dragonfly's guidance); keep the instance pinned to a node with guaranteed CPU. Re-measure `evalsha` avg and PING latency after.

### 🟡 R4 — 81,360 connections and 123,410 PINGs for one small app (measured)

**Symptom:** over 10.8 days the instance accepted **81,360 connections** (~1.6/s) and **123,410** `PING`s; the slow-log entries come from **different client ports** each time, i.e. a new TCP connection per check. The k3s readiness probe is `redis-cli -h localhost ping` every 5 s; compose does the same.

**Consequence:** connection setup is not free on a single-threaded server, and it inflates `total_connections_received` so the metric can never be used to spot a real connection leak. It also means the only slow queries the server has ever logged are health checks, which will mask real slow commands in the same log.

**Fix:** probe with a TCP check (`nc -z localhost 6379`) or a long-lived client sidecar instead of spawning `redis-cli` per probe, and raise `periodSeconds` to 15–30.

### 🟡 R5 — Cross-replica fan-out is at-most-once, and the code says so

**Symptom:** `shared/redis-fanout.ts:1-27` documents it: *"Fan-out remains at-most-once: … a cross-replica message lost while Redis is down is still lost. Durable delivery is an architectural change."* Consumers: event bus, SSE, collab relay.

**Consequence:** with more than one replica a Redis blip drops inbox/SSE notifications and collab frames with no retry and no replay — invisible, because local delivery still succeeds. The skill's Pub/Sub vs Stream table is the exact diagnosis: Pub/Sub has no persistence, no ACK, no consumer group; Stream has all three.

**Fix:** for channels that must not lose a message (inbox items, notification delivery), move to **Stream + consumer group** (`XADD` / `XGROUP` / `XREADGROUP` / `XACK`) with `MAXLEN ~`; keep Pub/Sub for presence/cursor frames where a lost frame is harmless. Note: the repo currently contains **zero** `XADD`/`XTRIM`/`SMEMBERS` calls (`git grep` → 0), so the stream-shaped counts in `INFO commandstats` come from library internals, not from application code — do not read them as existing Stream usage.

### 🟡 R6 — Five explicit clients, and one purpose gets the wrong offline behaviour

**Symptom:** connections are constructed in 5 sites — `domains/eval/results.ts:19`, `domains/notifications/admission-redis.ts:14`, `domains/tenant/adapters/redis-manifest-store.ts:11`, `shared/redis-counter.ts:17`, `shared/redis-fanout.ts:83` — plus one per BullMQ queue. All inherit `maxRetriesPerRequest: null` from `getRedisConnection()`.

**Consequence:** `null` is *required* for BullMQ and *wrong* for a request-path counter: while Redis is unreachable, ioredis queues every `INCR` in memory, so admission checks pile up and the process grows. The fan-out path guards this with a 2 s timeout; the counter path does not.

**Fix:** keep `null` for queue connections; construct counters/breakers with `maxRetriesPerRequest: 1, enableOfflineQueue: false`.

### 🟡 R7 — A rate-limit key can become permanent

**Symptom:** the same three lines appear **twice** — `domains/notifications/admission-redis.ts:23,32` and `shared/redis-counter.ts:28` (that file's comment says "structurally identical to the notifications counter") — each doing `if (value === 1) await connection.pexpire(key, ttlMs)`. The TTL is set only on the creation increment. Live corroboration: the instance reports **`expires=0`** — nothing on it is expiring right now, so a key created without a TTL would be invisible until it throttles someone.

**Consequence:** if a key exists without a TTL (crash between `INCR` and `PEXPIRE`, a key from an older version, a manual `SET`), no later increment repairs it and that tenant or address stays throttled **forever**, with no error explaining it.

**Fix:** `if (value === 1 || (await connection.pttl(key)) < 0) await connection.pexpire(key, ttlMs)`, or make the pair atomic in one `EVAL`.

### 🟡 R8 — Caches without a TTL never self-heal (measured)

**Symptom:** `domains/tenant/adapters/redis-manifest-store.ts:20,28,35` write the catalog manifest with no expiry; only the build-status key has one (`:39`, 24 h). Live: `tenant:manifest:398655937176469540` — **ttl = -1**, 58 bytes. Eval results do have a 7-day TTL (`eval/results.ts:27`).

**Consequence:** the manifest is corrected only when a publish writes it. A missed invalidation leaves a stale storefront manifest indefinitely, and the failure mode is a wrong page, not an error. The big-key risk I hypothesised is disproved (58 bytes), so this is purely a staleness/durability issue, not a memory one.

**Fix:** add a floor TTL (`EX 604800`) so a lost invalidation converges within a week; keep write-through invalidation as the normal path.

### 🟢 R9 — TTL jitter is missing everywhere

**Symptom:** every TTL is a round constant — 7 days (`eval/results.ts:16`), 24 h (`redis-manifest-store.ts:9`).

**Fix:** `TTL × (0.9 + random × 0.2)` at both sites. One line, no behavioural difference below the threshold.

---

## 5. Quick wins, re-ranked with the live evidence

| # | Change | Effort | Why now |
|---|---|---|---|
| 1 | **PVC for Dragonfly + explicit `--maxmemory`** (R1) | ~1 h | stops losing queued work on every restart — the only finding here with certain data loss |
| 2 | **`statement_timeout` / `lock_timeout` / `idle_in_transaction_session_timeout` + slow log** (P2) | ~30 min + reload | turns "no idea what is slow" into a log line; contains a runaway query |
| 3 | **`schedule_runs(started_at DESC)` index** (P8) | 15 min | the only measured seq-scan-plus-sort on a growing table (3 ms today) |
| 4 | **Probe change** (R4) | 10 min | removes 123k needless connections and clears the slow log for real data |
| 5 | Per-table autovacuum on `comms_deliveries` (P9) | 10 min | keeps statistics honest on the update-heavy table |
| 6 | `maxRetriesPerRequest` split for counters (R6) | 20 min | removes unbounded offline queueing in a request path |
| 7 | Rate-limit TTL repair (R7) | 10 min | removes a permanent-throttle failure mode |
| 8 | Manifest TTL floor + jitter (R8, R9) | 15 min | a lost invalidation self-heals |
| 9 | `pg_stat_statements` (P2) | ~1 h + restart | makes everything above measurable |
| 10 | `cpu: 1` request + proactor threads (R3) | ~1 h | the measured `evalsha` 269 µs / PING 13 ms is CPU starvation |
| 11 | GIN + trigram indexes on `documents` (P1) | ~2 h + non-transactional step | not needed at 57 rows — the trigger is 10k |
| 12 | Split queue/cache instances (R2) | ~1 h | decides the eviction policy instead of inheriting it |
| 13 | Keyset pagination (P7) | 1–2 days | removes the linear deep-page cost |
| 14 | FKs + child indexes (P4) | 1–2 days | integrity is currently a release-domain-only property |
| 15 | Stream + consumer group for inbox fan-out (R5) | 2–3 days | at-least-once across replicas |
| 16 | uuidv7 / identity for new append-only tables (P3) | design decision | forward-only; invisible at current sizes |

---

## 6. Measurement plan — what to re-run

The receipts in §1b are the baseline. Re-run these after each change above:

```sql
-- after P2's index/plan changes
SELECT calls, round(total_exec_time::numeric,1) total_ms, round(mean_exec_time::numeric,2) mean_ms, query
FROM pg_stat_statements ORDER BY total_exec_time DESC LIMIT 20;

SELECT relname, seq_scan, seq_tup_read, idx_scan, n_live_tup, n_dead_tup, last_autovacuum
FROM pg_stat_user_tables ORDER BY seq_tup_read DESC LIMIT 15;

EXPLAIN (ANALYZE, BUFFERS) SELECT id FROM schedule_runs ORDER BY started_at DESC LIMIT 20;   -- P8: expect Index Scan
EXPLAIN (ANALYZE, BUFFERS) SELECT id FROM documents WHERE org_id=$1 AND (meta->>'searchText') ILIKE '%x%';  -- P1: expect Bitmap Index Scan once > 10k rows
```

```bash
redis-cli INFO memory        # used_memory vs maxmemory, evicted_keys
redis-cli INFO stats         # total_connections_received (R4), expired_keys
redis-cli INFO persistence   # last_saved_file must be non-empty, rdb_changes_since_last_success_save must be small (R1)
redis-cli INFO commandstats  # evalsha avg_usec (R3)
redis-cli SLOWLOG GET 20     # should stop being only PING
redis-cli DBSIZE; redis-cli INFO keyspace   # expires (R7) should be > 0 once counters carry TTLs
redis-cli --bigkeys          # not supported by Dragonfly in this build; use SCAN + STRLEN instead
```

Note for the next reviewer: Dragonfly rejects `MEMORY DOCTOR` (`ERR Unknown subcommand`) and returns an empty string for `CONFIG GET maxmemory-policy`; read the policy from `INFO memory`'s `maxmemory_policy` field instead. `MEMORY USAGE` is also unavailable — `STRLEN`/`LLEN` per key type is the substitute.

---

## 7. What NOT to do (both skills' boundaries, applied here)

- **Do not turn on `cache_mode` on the instance that holds the queue.** It trades a visible OOM for silently vanished jobs (R2).
- **Do not use Redis as a system of record.** It currently isn't (R1 is about durability of a *queue*, not of business data).
- **Do not create the GIN indexes before the table justifies them** — at 57 rows the planner will ignore them and you will have added write cost for nothing (P1).
- **Do not partition now.** The trigger is recorded (P10).
- **Do not add RLS before the acting-org derivation is fixed** — it would add the appearance of isolation around the same hole.
- **Do not rewrite UUID primary keys.** Forward-only (P3).
- **Do not move analytics back into Postgres.** ClickHouse already carries it.

---

## 8. Verification checklist (measured where possible)

| # | Check | Measured today | Target |
|---|---|:---:|---|
| 1 | Queue state survives a restart | ❌ no PVC, 351,489 unsaved writes | PVC + verified `last_saved_file` |
| 2 | Query guard rails exist | ❌ all timeouts 0, no slow log | 30 s / 5 s / 60 s + 500 ms log |
| 3 | Query telemetry exists | ❌ no `pg_stat_statements` | top-20 reviewed weekly |
| 4 | Largest table's list query index-served | ❌ seq scan + sort, 3.0 ms | Index Scan |
| 5 | JSONB predicates covered by an index | 1 of 21 (slug) | the hot ones, once > 10k rows |
| 6 | Pagination totals O(1) on growing tables | 9 × `count(*)` | 2 estimated |
| 7 | Deep pagination uses keyset | 4 OFFSET sites | 0 on lists > 1k rows |
| 8 | Referential integrity in schema | 8 FKs, all release | the assumed relations |
| 9 | Autovacuum keeps churn tables clean | 36 dead / 10 live, autovac never | per-table scale factor |
| 10 | Queue and cache isolated | one instance, `noeviction` | two, or an explicit policy |
| 11 | Rate-limit key cannot stick | can stick; `expires=0` | repaired / atomic |
| 12 | Cache invalidation has a recovery floor | ttl = -1 | TTL floor |
| 13 | Fan-out guarantee is intentional | at-most-once, documented | at-least-once where it matters |
| 14 | Redis CPU is not the bottleneck | PING 11–14 ms in slow log | < 1 ms |

---

*New document, v2. `ARCHITECTURE-AUDIT.md`, `TECH-DEBT-ASSESSMENT.md`, `DDD-ARCHITECTURE-EVALUATION.md`, `DDD-ARCHITECTURE-STYLES-EVALUATION.md` were read for cross-reference only and are unchanged. Live collection used throwaway scripts under `packages/server/.tools-live-*.mjs` (deleted after use) and read-only queries; nothing in the database or cache was modified.*
