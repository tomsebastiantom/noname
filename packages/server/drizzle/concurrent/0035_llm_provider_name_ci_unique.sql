-- L116 review P2: replace the case-sensitive provider-name race with case-insensitive uniqueness
-- per scope. Built concurrently (the table is read by every provider listing and the migration
-- runner retries INVALID builds); dedupe ran first in 0035_llm_provider_name_ci_unique.sql.
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "llm_providers_platform_name_ci_unique" ON "llm_providers" USING btree (lower("name")) WHERE "llm_providers"."org_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "llm_providers_org_name_ci_unique" ON "llm_providers" USING btree ("org_id",lower("name")) WHERE "llm_providers"."org_id" is not null;
