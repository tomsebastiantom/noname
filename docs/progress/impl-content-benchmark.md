# impl-content-benchmark — Content search scale benchmark

**State:** ABORTED per lead instruction (2026-12-16): user deferred scale benchmarking. No benchmark results.
**SHA:** main `9479bd594bc50652188cd911fffeb81a41b9ba1c` (migrations through 0015)
**Branch / SHA (baseline):** main @ `9479bd59`
**Scope:** benchmark only; no tracked code changed. Scratch scripts under `.dsh/scratch/content-bench/`.

## Outcome

- **No `EXPLAIN (ANALYZE, BUFFERS)` result, latency sample, p50/p95/p99, index-size measurement or write-cost result was produced.** The benchmark did not complete and must not be cited as evidence.
- The 1,000,000-entry load **did not complete**. At most recent verified state the scratch database held 525,000 `documents` rows and 525,000 `content_admin_entries` rows (batch 21 of 40, each 25,000 rows). After that the Node loader lost its TCP connection (`Cannot read properties of null (reading 'write')`); a later probe got `ECONNREFUSED 127.0.0.1:30432` and port 30432 had no listener. The actual current scratch-DB row count is therefore **unverified**.
- Lead then instructed: stop, do not run anything else, leave the scratch DB, report no results.

## What was actually done (scratch database only; app DB was read-only)

- Created isolated database `noname_content_bench` on the same Postgres server (`127.0.0.1:30432`, PostgreSQL 16.15; role `noname`, superuser with CREATEDB). The seeded `app` database was only read for schema/row samples; it was not migrated, reset or written.
- Applied the real migration chain with `pnpm --filter @noname/server db:migrate` and `DATABASE_URL=postgres://noname:noname_dev@127.0.0.1:30432/noname_content_bench`: exit 0. Verified 16 rows in `drizzle.__drizzle_migrations`, 79 public tables, 15 indexes on `content_admin_entries`, and `pg_trgm` 1.6.
- Built a deterministic synthetic dataset in `.dsh/scratch/content-bench/dataset.mjs` (four tenant content types: article/product/page/note; mixed statuses/folders/timestamps; long text, richText and sparse notes) using set-based SQL generation (`generate_series` over a temporary staging table). Smoke-tested at 200/600 rows in the scratch DB.
- Bulk-load approach (scratch DB only): dropped the 32 non-primary indexes on `documents` and `content_admin_entries`, dropped FK `content_admin_entries_document_id_documents_id_fk` during loading, loaded in 25,000-row transactions with JIT disabled and `statement_timeout=0` for the load session, intending to re-add the FK and recreate every index from captured `pg_indexes` definitions afterwards. **That final rebuild never happened.**
- The first direct load attempt (indexes present, 50,000-row batch, server defaults) failed with `statement_timeout=30s` inside the entries INSERT FK check; the transaction rolled back. The server role has `statement_timeout=30000`, `lock_timeout=5000`, `idle_in_transaction_session_timeout=60000`, `shared_buffers=128MB`, `work_mem=4MB`, `maintenance_work_mem=64MB`, `jit=on`.
- Loaded 21 committed batches of 25,000 rows (525,000 docs + 525,000 projection rows) before the connection loss. All earlier 600-row smoke docs were truncated from the scratch DB before the full load.

## Current scratch-DB state (unverified since connection loss; do not use as benchmark evidence)

- Database name: `noname_content_bench` (retained per lead instruction).
- At last confirmation: 525,000 docs / 525,000 projection rows, all secondary indexes dropped (only primary keys present), FK dropped (not yet restored). Schema migrations were applied before the index/FK drops; `drizzle.__drizzle_migrations` has 16 entries.
- The dataset is therefore **partially loaded and not schema-complete for benchmarking**. Do not run benchmark measurements against it without inspection/repair.

## Limitations / not run

- No query `EXPLAIN`, no server-side latency samples, no concurrent-client run, no API-service overhead measurement, no index-size measurement, no write-cost measurement, no correctness walk of cursor pages. No claims about the p95 ≤ 300 ms target can be made.
- No cleanup performed (lead said to leave the scratch DB). When the stack is available again, drop it with a privileged connection, e.g. `DROP DATABASE noname_content_bench;` after confirming the name and that no session is connected.

## Resume

> Start from `main @ 9479bd59`. User deferred the scale benchmark; do not resume without a new explicit instruction.
> Scratch scripts/logs are under `.dsh/scratch/content-bench/` (`populate-log.jsonl`, `load-log.jsonl`, `index-defs.json`).
> First check whether `127.0.0.1:30432` is reachable (it was refusing connections after the load interruption). If it is,
> inspect `noname_content_bench` (expected partial 525k rows and missing secondary indexes/FK) and drop it before any
> new benchmark. Then rerun from a fresh isolated DB with the existing scripts/findings (bulk load, re-add FK, rebuild
> indexes/ANALYZE, then single-query EXPLAIN/p50/p95 and concurrency runs).
