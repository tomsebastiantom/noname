-- Non-transactional concurrent indexes for the content-scope C-order keyset (0032).
-- Applied statement-by-statement, each in autocommit, by packages/server/src/migrate.ts after the journaled
-- migrations. IF NOT EXISTS makes the runner safe to retry; the runner also rebuilds an interrupted INVALID index.
-- `slug COLLATE "C"` matches the ORDER BY / cursor byte order used by listTeamsPage and listCollectionsPage.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "content_collections_org_slug_c_id_idx" ON "content_collections" USING btree ("org_id","slug" COLLATE "C","id");--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "content_teams_org_slug_c_idx" ON "content_teams" USING btree ("org_id","slug" COLLATE "C");
