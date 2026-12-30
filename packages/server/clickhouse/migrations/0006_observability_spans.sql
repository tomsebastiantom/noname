-- L164: the queryable span read model for the admin Requests/Sessions workbench (L165).
-- One row per finished span, written directly by the browser ingest boundary (sanitized at ingest,
-- server-owned tenant/release metadata) and by the server OTel finish SpanProcessor (already
-- redacted by SpanRedactionProcessor). This is a dedicated table: the agent/workflow run model and
-- the product-event log keep their own tables.
--
-- ReplacingMergeTree(ingested_at) with the key (org_id, trace_id, started_at, span_id) makes a
-- redelivered browser batch idempotent and collapses a server span re-emitted with the same identity.
-- Readers use FINAL to collapse retries immediately. `expires_at` is server-stamped from the
-- ingest/span-end time (never from the browser clock): a browser cannot extend retention by
-- backdating or future-dating its timestamps.
CREATE TABLE IF NOT EXISTS observability_spans (
  schema_version        UInt8 DEFAULT 1,
  org_id                String,
  trace_id              String,
  span_id               String,
  parent_span_id        Nullable(String),
  service               LowCardinality(String),
  kind                  LowCardinality(String),
  name                  String,
  started_at            DateTime64(3, 'UTC'),
  duration_ms           UInt64,
  status                LowCardinality(String),
  outcome               LowCardinality(String),
  route                 Nullable(String),
  session_id            Nullable(String),
  user_id               Nullable(String),
  request_id            Nullable(String),
  release               LowCardinality(String),
  environment           LowCardinality(String),
  attributes_json       String DEFAULT '{}',
  ingested_at           DateTime64(3, 'UTC') DEFAULT now64(3),
  expires_at            DateTime('UTC'),

  INDEX session_id_idx session_id TYPE bloom_filter(0.01) GRANULARITY 4,
  INDEX user_id_idx user_id TYPE bloom_filter(0.01) GRANULARITY 4
)
ENGINE = ReplacingMergeTree(ingested_at)
PARTITION BY toYYYYMM(started_at)
ORDER BY (org_id, trace_id, started_at, span_id)
TTL expires_at
SETTINGS index_granularity = 8192;
