-- Non-transactional concurrent index for inbox delivery idempotency (0023).
-- Applied statement-by-statement, each in autocommit, by packages/server/src/migrate.ts after the
-- journaled Drizzle migrations. IF NOT EXISTS makes the runner safe to retry after an interrupted build.
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "comms_inbox_org_idempotency_idx" ON "comms_inbox_items" USING btree ("org_id","idempotency_key");
