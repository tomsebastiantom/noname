-- L163: the one unified error occurrence read model for browser, HTTP boundary and worker errors.
-- Written directly by the API/worker boundaries (never grouped at read time, never shared with
-- analytics_events). Postgres error_issues owns lifecycle/state and the stable list keyset;
-- ClickHouse owns occurrences and the occurrence/session counts per issue.
--
-- ReplacingMergeTree keeps an identical (org_id, issue_id, occurrence_id) idempotent; queries use
-- FINAL so a retried browser report never double-counts. The ORDER BY deliberately excludes the
-- timestamp so a retry with a different clock cannot create a second row. No partition is used
-- because dedup must work across the whole table; TTL still applies per stored part.
CREATE TABLE IF NOT EXISTS error_occurrences (
  occurrence_id             UUID,
  issue_id                  String,
  org_id                    String,
  user_id                   String,
  session_id                UUID,
  trace_id                  String,
  span_id                   String,
  request_id                String,
  timestamp                 DateTime64(3, 'UTC'),
  service                   LowCardinality(String),
  source                    LowCardinality(String),
  route                     String,
  type                      String,
  http_status               Nullable(UInt16),
  message                   String,
  stack                     String,
  breadcrumbs               String,
  tags                      String,
  url                       Nullable(String),
  user_agent                String,
  count                     UInt32 DEFAULT 1,
  release                   LowCardinality(String),
  environment               LowCardinality(String),
  ingested_at               DateTime64(3, 'UTC') DEFAULT now64(3),

  INDEX issue_id_idx issue_id TYPE bloom_filter(0.01) GRANULARITY 4
)
ENGINE = ReplacingMergeTree(ingested_at)
ORDER BY (org_id, issue_id, occurrence_id)
TTL toDateTime(timestamp) + INTERVAL 90 DAY
SETTINGS index_granularity = 8192;
