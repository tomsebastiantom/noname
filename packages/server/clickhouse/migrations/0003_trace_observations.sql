-- AR-E1: one shared, append-only observation table for agent runs and workflow steps.
-- This is a dedicated table, not the fixed 90-day analytics_events table. It is applied by the
-- deploy migration step (`pnpm clickhouse:migrate` / the clickhouse-migrate Job), never by the API:
-- ClickHouse has no transactional DDL and booting replicas must not race a schema change.
--
-- The wide row is written once, when a span closes, with the real start/end timestamps. Large
-- prompts/results are offloaded to the object store; these rows keep only the reference and hash.
-- `expires_at` is computed from the tenant retention policy so TTL is per row, not one fixed window.
-- `trace_id`/`span_id` are W3C Trace Context hex ids (32/16 chars); run ids are run_refs UUIDs.
-- Retry/dedup: a redelivered insert has the same traceId/runId/startedAt/spanId key, so
-- ReplacingMergeTree(ingested_at) keeps only the newest copy on merge; readers use FINAL to
-- collapse redeliveries immediately. Real attempts and retries have distinct span ids, so their
-- rows never collapse into one another.
CREATE TABLE IF NOT EXISTS trace_observations (
  schema_version       UInt8 DEFAULT 1,
  org_id               String,
  trace_id             String,
  span_id              String,
  parent_span_id       Nullable(String),
  run_id               UUID,
  root_run_id          UUID,
  parent_run_id        Nullable(UUID),
  kind                 LowCardinality(String),
  name                 Nullable(String),
  status               LowCardinality(String) DEFAULT 'ok',
  agent_type           Nullable(String),
  registered_agent_id  Nullable(UUID),

  -- Real execution timing, captured around the execution rather than reconstructed afterwards.
  started_at           DateTime64(3, 'UTC'),
  ended_at             DateTime64(3, 'UTC'),
  duration_ms          UInt64,

  -- Model attempt identity and usage. Nullable token columns plus `tokens_unknown` record which
  -- details the provider did not report; absent is never silently zero.
  provider             Nullable(String),
  model                Nullable(String),
  prompt_hash          Nullable(String),
  prompt_version       Nullable(String),
  tokens_input         Nullable(UInt64),
  tokens_output        Nullable(UInt64),
  tokens_total         Nullable(UInt64),
  tokens_cache_read    Nullable(UInt64),
  tokens_cache_write   Nullable(UInt64),
  tokens_reasoning     Nullable(UInt64),
  tokens_unknown       Array(String),
  usage_cost_micros    Nullable(UInt64),
  usage_cost_unknown   UInt8 DEFAULT 1,
  usage_raw            Nullable(String),
  finish_reason        Nullable(String),
  stop_reason          Nullable(String),

  -- Tool call identity. `args_json`/`result_json` hold redacted JSON or a small omission marker;
  -- `*_ref` points at the object store and the hash/byte columns verify what was stored there.
  tool_name            Nullable(String),
  tool_version         Nullable(String),
  tool_call_id         Nullable(String),
  args_json            String DEFAULT 'null',
  args_ref             Nullable(String),
  args_sha256          Nullable(String),
  args_bytes           Nullable(UInt64),
  result_json          String DEFAULT 'null',
  result_ref           Nullable(String),
  result_sha256        Nullable(String),
  result_bytes         Nullable(UInt64),
  error_type           Nullable(String),
  error_message        Nullable(String),

  -- Authority, approval and retry links. Approvals/idempotency/running state remain in Postgres;
  -- these are references for correlation only.
  capability_id        Nullable(String),
  grant_id             Nullable(String),
  approval_id          Nullable(UUID),
  approval_decision    Nullable(String),
  idempotency_key      Nullable(String),
  attempt              UInt16 DEFAULT 1,
  max_attempts         Nullable(UInt16),
  retry_of_span_id     Nullable(String),

  -- Applied policy as recorded on the row, so a later policy change does not rewrite history.
  redaction_mode       LowCardinality(String) DEFAULT 'redacted',
  retention_policy     LowCardinality(String) DEFAULT 'default',
  retention_days       UInt16 DEFAULT 30,
  expires_at           DateTime('UTC'),
  metadata_json        String DEFAULT '{}',
  ingested_at          DateTime64(3, 'UTC') DEFAULT now64(3),

  -- Run lookup uses the bloom filter because `run_id` follows `trace_id` in the primary sort
  -- key; trace lookup is the leading prefix. The month partition plus row TTL bounds retention.
  INDEX run_id_idx run_id TYPE bloom_filter(0.01) GRANULARITY 4
)
ENGINE = ReplacingMergeTree(ingested_at)
PARTITION BY toYYYYMM(started_at)
ORDER BY (org_id, trace_id, run_id, started_at, span_id)
TTL expires_at
SETTINGS index_granularity = 8192;
