-- Release pointer ownership — expand phase (D16), docs/2026-11-28/RELEASE-POINTER-OWNERSHIP.md.
--
-- Add the ownership columns nullable and backfill them. The NOT NULL contract is deliberately a
-- separate, later migration: a server still on the previous release writes pointers without these
-- columns, so tightening in the same release would break it mid-rollout.
ALTER TABLE "tenant_release_pointers" ADD COLUMN "release_org_id" text;--> statement-breakpoint
UPDATE "tenant_release_pointers" AS p
SET "release_org_id" = r."org_id"
FROM "releases" AS r
WHERE r."id" = p."release_id";--> statement-breakpoint
ALTER TABLE "tenant_release_pointers" ADD COLUMN "previous_release_org_id" text;--> statement-breakpoint
UPDATE "tenant_release_pointers" AS p
SET "previous_release_org_id" = r."org_id"
FROM "releases" AS r
WHERE r."id" = p."previous_release_id";
