-- L116 review P2: provider names are unique case-insensitively within their scope.
--
-- The concurrent unique indexes live in drizzle/concurrent/0035_llm_provider_name_ci_unique.sql
-- because CREATE INDEX CONCURRENTLY cannot run inside Drizzle's migration transaction. Dedupe
-- before that build: keep the earliest provider (created_at, id) of each case-insensitive group
-- and rename every loser to a deterministic, unique 80-character-or-shorter name carrying its
-- own id. Renaming preserves the provider row, its credentials and its model history (nothing is
-- deleted); the statement is idempotent once the index exists because no duplicate group remains.
UPDATE "llm_providers" AS p
SET "name" = rtrim(left(p."name", 37)) || ' [dup ' || p."id"::text || ']',
    "updated_at" = now()
FROM (
  SELECT
    "id",
    row_number() OVER (
      PARTITION BY lower("name")
      ORDER BY "created_at" ASC, "id" ASC
    ) AS "rank"
  FROM "llm_providers"
  WHERE "org_id" IS NULL
) AS "ranked"
WHERE p."id" = "ranked"."id" AND "ranked"."rank" > 1;--> statement-breakpoint
UPDATE "llm_providers" AS p
SET "name" = rtrim(left(p."name", 37)) || ' [dup ' || p."id"::text || ']',
    "updated_at" = now()
FROM (
  SELECT
    "id",
    row_number() OVER (
      PARTITION BY "org_id", lower("name")
      ORDER BY "created_at" ASC, "id" ASC
    ) AS "rank"
  FROM "llm_providers"
  WHERE "org_id" IS NOT NULL
) AS "ranked"
WHERE p."id" = "ranked"."id" AND "ranked"."rank" > 1;
