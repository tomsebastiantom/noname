-- L102 residual (a): one live, non-archived `notification_email` row per normalised template key.
--
-- Backfill before the unique index exists: archive every loser of an existing duplicate group and
-- keep the deterministic winner. Preference: published first, then highest revision, then newest
-- updated_at/created_at, then highest id. Archiving is reversible (the row, data and history stay;
-- the status can be restored) and never deletes content. This statement is idempotent and safe to
-- rerun after the concurrent index is valid: with the index in place at most one non-archived row
-- per key remains, so the ranking selects no loser. The concurrent unique index itself lives in
-- drizzle/concurrent/0033_notification_template_live_key_unique.sql because `documents` is a hot
-- table and a non-concurrent CREATE INDEX would hold writes for the full build.
UPDATE "documents" AS d
SET "status" = 'archived', "updated_at" = now()
FROM (
  SELECT
    "id",
    row_number() OVER (
      PARTITION BY "org_id", lower(btrim("data"->>'template_key', U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF'))
      ORDER BY
        CASE WHEN "status" = 'published' THEN 0 ELSE 1 END,
        "revision" DESC,
        "updated_at" DESC,
        "created_at" DESC,
        "id" DESC
    ) AS "rank"
  FROM "documents"
  WHERE "type" = 'notification_email'
    AND "environment" = 'live'
    AND "status" <> 'archived'
    AND btrim("data"->>'template_key', U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF') <> ''
) AS "ranked"
WHERE d."id" = "ranked"."id" AND "ranked"."rank" > 1;--> statement-breakpoint
-- Keep the admin content projection (a derived read model) in step with the rows archived above.
-- Only archived `notification_email` rows are touched; existing rows already archived are a no-op.
UPDATE "content_admin_entries" AS e
SET "status" = 'archived', "updated_at" = d."updated_at"
FROM "documents" AS d
WHERE e."document_id" = d."id"
  AND e."status" <> 'archived'
  AND d."type" = 'notification_email'
  AND d."environment" = 'live'
  AND d."status" = 'archived';
