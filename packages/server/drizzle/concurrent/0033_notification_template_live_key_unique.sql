-- Non-transactional concurrent unique index for live notification-email template keys (0033).
-- Applied statement-by-statement, each in autocommit, by packages/server/src/migrate.ts after the
-- journaled migrations. IF NOT EXISTS makes the runner safe to retry; the runner also rebuilds an
-- interrupted INVALID index and verifies indisvalid after the build. The journaled 0033 migration
-- archives existing duplicate live rows first; a duplicate that races into the window between that
-- backfill and this build makes the build fail loudly (never a silent partial state).
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "documents_notification_email_live_key_unique" ON "documents" USING btree ("org_id",lower(btrim("data"->>'template_key', U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF'))) WHERE "documents"."type" = 'notification_email' AND "documents"."environment" = 'live' AND "documents"."status" <> 'archived' AND btrim("documents"."data"->>'template_key', U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF') <> '';
