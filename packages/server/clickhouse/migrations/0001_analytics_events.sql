-- SRV-DO-08: applied by the deploy migration step, never by the API (ClickHouse has no transactional DDL).
CREATE TABLE IF NOT EXISTS analytics_events (
  event_id     UUID,
  org_id    String,
  event_type   LowCardinality(String),
  event_source LowCardinality(String),
  timestamp    DateTime64(3, 'UTC'),
  session_id   UUID,
  schema_id    Nullable(UUID),
  variant_id   Nullable(String),
  audience_key Nullable(String),
  audience_definition_version Nullable(UInt32),
  binding_id Nullable(String),
  binding_version Nullable(UInt32),
  decision_id Nullable(String),
  page_key Nullable(String),
  locale Nullable(String),
  -- Legacy history only: retained for existing 90-day rows; new writes never populate it.
  context_hash Nullable(String),
  meta         String
)
ENGINE = MergeTree()
PARTITION BY toYYYYMM(timestamp)
ORDER BY (org_id, event_type, timestamp)
TTL timestamp + INTERVAL 90 DAY;
