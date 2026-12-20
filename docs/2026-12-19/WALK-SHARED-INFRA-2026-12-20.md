# Shared infrastructure walk — 2026-12-20

**Trigger:** Debian k3s host `192.168.2.16` became reachable again (ping/TCP 22/6443/30432/30124).
`pnpm infra status` reported postgres, redis, cache redis, clickhouse, zitadel, keto read/write,
vault, s3, nango, jaeger, otlp all reachable. This file records the shared-DB/ClickHouse proof
that was owed by WALK-AR-A1/B1/E1/E2/D1/C1/B3; it is not a browser walk of the running app.

## Postgres (shared `192.168.2.16:30432`)

- `pnpm --filter @noname/server db:migrate` → **exit 0**; applied pending migrations including
  `0018_run_tree_budget_envelopes` (A1) and `0019_external_connections` (B3). Existing backward
  compatible migrations 0017 concurrent indexes verified.
- With real `DATABASE_URL`:
  `pnpm exec vitest run packages/server/src/domains/run-tree packages/server/src/domains/external-connections`
  → **10 files passed, 69 tests passed** (includes run-tree/budget/authority 24, handler-wiring
  run-tree + agent authority, external-connection integration, lock-race/revoke CAS). No skips
  reported in this run.
- Previous embedded-PG walks were 44/44 (A1/B1/D1) and 4/4 B3; now the real shared Postgres
  migrations/tests passed on the same code.

## ClickHouse (shared, `CLICKHOUSE_URL` from `.env`)

- `pnpm clickhouse:migrate` → **applied 0003_trace_observations and 0004_agent_eval_results**;
  head `0004_agent_eval_results`.
- `pnpm clickhouse:migrate --status` → **head=0004_agent_eval_results applied=4/4 pending=(none)**.
- Loaded `CLICKHOUSE_URL` from `.env` and ran `pnpm agent:eval --store=clickhouse` → suite
  `first-slice@1.1.0 mode=fixture passed=13 failed=0 error=0`, **exit 0** (real ClickHouse result
  adapter wrote the run).
- Query via shared ClickHouse: `SELECT count() AS c, max(run_id) FROM app.agent_eval_results` →
  **c=13, latest run_id a02f4037-831d-4f78-9f2c-41e7717dd3b3**; `system.tables` confirms
  `trace_observations` = **ReplacingMergeTree**, sorting key
  `(org_id, trace_id, run_id, started_at, span_id)`; `agent_eval_results` = **MergeTree**, sorting
  key `(org_id, suite_id, suite_version, case_id, started_at, run_id)`.

## What this closes / what remains

- Closes the shared-DB migration + DB-gated test walk for A1, B1, B3 (and run-tree parts of D1).
- Closes the shared-ClickHouse migration/status + real adapter write/readback walk for E1/E2
  (E1 table exists as ReplacingMergeTree; E2 wrote 13 rows).
- **Still owed:** live product/browser walk on a running stack (create external connection via
  signed-in HTTP, MCP tools/list → denied non-granted → revoke; workflow `agent` step end-to-end
  with real approval and trace spans; live model provider call / C2 parity), F1 load/fairness
  test, C2 Mastra parity/cutover/removal. No live model call has been made.
- Main code at this walk: `be64f260` (B3 merge); docs/evidence at later commit.
