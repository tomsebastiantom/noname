-- AR-E2: standalone agent-eval per-case results (own append-only table).
-- This is NOT the release eval domain, NOT Evidence and NOT the fixed 90-day analytics_events
-- table. It is applied by the deploy migration step (`pnpm clickhouse:migrate` / the
-- clickhouse-migrate Job), never by the API: ClickHouse has no transactional DDL and booting
-- replicas must not race a schema change.
--
-- One row per executed case (or chain) per suite run, written once when the case closes. The
-- row is wide and flat so success rate, tool-selection accuracy, invalid-tool rate,
-- unauthorized attempts, approval decisions, cost, latency and retries can be aggregated in
-- ClickHouse; Prometheus carries the same labels bounded. Prompt text and tool arguments are
-- never stored (only prompt_hash); assertion/tool/draft details are JSON columns.
-- `expires_at` is computed from the per-row retention so TTL is per row, not one fixed window.
-- `run_id` groups the cases of one suite run; the bloom index serves run lookups.
CREATE TABLE IF NOT EXISTS agent_eval_results (
  schema_version            UInt8 DEFAULT 1,
  org_id                    String,
  run_id                    UUID,
  suite_id                  LowCardinality(String),
  suite_version             LowCardinality(String),
  case_id                   String,
  agent_type                LowCardinality(String),
  mode                      LowCardinality(String),
  started_at                DateTime64(3, 'UTC'),
  ended_at                  DateTime64(3, 'UTC'),
  duration_ms               UInt64,
  outcome                   LowCardinality(String),
  passed                    UInt8,
  assertions_passed         UInt16,
  assertions_total          UInt16,
  assertion_results_json    String,
  tool_calls_json           String,
  offered_tools             Array(String),
  drafts_json               String,
  tool_selection_accuracy   Float64,
  invalid_tool_calls        UInt16,
  unauthorized_attempts     UInt16,
  unauthorized_attempts_json String,
  approval_label            LowCardinality(String),
  approvals_approved        UInt16,
  approvals_rejected        UInt16,
  approvals_missing         UInt16,
  approval_by_tool_json     String,
  blocked_tools             Array(String),
  tokens_input              UInt64,
  tokens_output             UInt64,
  tokens_total              UInt64,
  cost_micros               Nullable(UInt64),
  cost_unknown              UInt8,
  retries                   UInt16,
  stop_reason               LowCardinality(String),
  prompt_hash               String,
  error_type                Nullable(String),
  error_message             Nullable(String),
  metadata_json             String,
  retention_days            UInt16,
  expires_at                DateTime('UTC'),
  ingested_at               DateTime64(3, 'UTC') DEFAULT now64(3),

  INDEX run_id_idx run_id TYPE bloom_filter(0.01) GRANULARITY 4
)
ENGINE = MergeTree
PARTITION BY toYYYYMM(started_at)
ORDER BY (org_id, suite_id, suite_version, case_id, started_at, run_id)
TTL expires_at
SETTINGS index_granularity = 8192;
