-- Non-transactional concurrent index for the access-summary direct-document keyset (0031).
-- Applied statement-by-statement, each in autocommit, by packages/server/src/migrate.ts after the journaled
-- migrations. IF NOT EXISTS makes the runner safe to retry; the runner also rebuilds an interrupted INVALID index.
-- `key COLLATE "C"` matches the ORDER BY / cursor comparator (byte order) used by findDocumentsPage.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "documents_live_key_id_idx" ON "documents" USING btree ("org_id","environment","key" COLLATE "C","id");
