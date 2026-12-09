-- L34 follow-up: the rename swept the audiences schema in code (`audience_type_versions`, `audience_type_version`,
-- `type_version`) but migration 0057 only renamed the runtime tables, so the dev/live schema kept the old names and
-- every admin schema read failed with `column "type_version" does not exist` (walk-b blocker, 2026-12-09).
-- Renames only: no data copy, no behaviour change.
ALTER TABLE "audience_definition_versions" RENAME TO "audience_type_versions";--> statement-breakpoint
ALTER TABLE "audience_type_versions" RENAME CONSTRAINT "audience_definition_versions_pkey" TO "audience_type_versions_pkey";--> statement-breakpoint
ALTER INDEX "audience_definition_versions_active" RENAME TO "audience_type_versions_active";--> statement-breakpoint
ALTER INDEX "audience_definition_versions_tenant_key_version" RENAME TO "audience_type_versions_tenant_key_version";--> statement-breakpoint
ALTER TABLE "audience_experience_decisions" RENAME COLUMN "audience_definition_version" TO "audience_type_version";--> statement-breakpoint
ALTER TABLE "audience_assignments" RENAME COLUMN "definition_version" TO "type_version";
