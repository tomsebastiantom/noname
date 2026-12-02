-- Safe in-place upgrades for pre-existing deployments (SRV-DO-08). Each statement is idempotent, which matters because ClickHouse cannot roll one back.
ALTER TABLE analytics_events ADD COLUMN IF NOT EXISTS audience_key Nullable(String);
ALTER TABLE analytics_events ADD COLUMN IF NOT EXISTS audience_definition_version Nullable(UInt32);
ALTER TABLE analytics_events ADD COLUMN IF NOT EXISTS binding_id Nullable(String);
ALTER TABLE analytics_events ADD COLUMN IF NOT EXISTS binding_version Nullable(UInt32);
ALTER TABLE analytics_events ADD COLUMN IF NOT EXISTS decision_id Nullable(String);
ALTER TABLE analytics_events ADD COLUMN IF NOT EXISTS page_key Nullable(String);
ALTER TABLE analytics_events ADD COLUMN IF NOT EXISTS locale Nullable(String);
ALTER TABLE analytics_events MODIFY COLUMN variant_id Nullable(String);
