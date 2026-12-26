-- Non-transactional concurrent index for the lifecycle-attempt retention sweep (0030).
-- Applied statement-by-statement, each in autocommit, by packages/server/src/migrate.ts after the journaled Drizzle
-- migrations. IF NOT EXISTS makes the runner safe to retry; the runner also rebuilds an interrupted INVALID index.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "auth_lifecycle_attempts_status_updated_idx" ON "auth_lifecycle_attempts" USING btree ("status","updated_at");
