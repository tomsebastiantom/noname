-- L34 — R1 of the hard rename to the runtime / aggregate vocabulary (owner decision 2026-12-08, recorded in
-- docs/2026-12-08/ADR-RUNTIME-NAMING-AND-AGGREGATE-PORT.md): one breaking migration, no aliases, no dual read, no
-- data copy and no view layer.
--
-- What it does:
--   * renames the four execution-state tables bijectively (`ALTER TABLE ... RENAME` moves the heap and every index
--     in place, so the row counts are untouched);
--   * renames the columns that still said "machine" (`machine_name` -> `aggregate_type`, and
--     `definition_version` -> `type_version`), plus `aggregate_types.name` -> `type` — the row's identity *is* the
--     aggregate type, and the runtime port takes `type` as data (ADR D3);
--   * renames every index and primary-key constraint so nothing in the catalog keeps the old vocabulary;
--   * drops the legacy `machines` table and its `machine_status` enum. Nothing has read that table since the A5
--     cutover (definitions, versions, instances, transitions are the whole store), so dropping it deletes state no
--     code path can observe.
--
-- Rollback (recorded in the ADR §8): reverse the renames in one statement per object; the drop is not reversible,
-- which is why the rehearsal asserts the legacy table holds no live rows before the drop.

ALTER TABLE "machine_definitions" RENAME TO "aggregate_types";--> statement-breakpoint
ALTER TABLE "machine_definition_versions" RENAME TO "aggregate_type_versions";--> statement-breakpoint
ALTER TABLE "machine_instances" RENAME TO "aggregate_instances";--> statement-breakpoint
ALTER TABLE "machine_transitions" RENAME TO "aggregate_transitions";--> statement-breakpoint
ALTER TABLE "aggregate_types" RENAME COLUMN "name" TO "type";--> statement-breakpoint
ALTER TABLE "aggregate_type_versions" RENAME COLUMN "name" TO "type";--> statement-breakpoint
ALTER TABLE "aggregate_instances" RENAME COLUMN "machine_name" TO "aggregate_type";--> statement-breakpoint
ALTER TABLE "aggregate_instances" RENAME COLUMN "definition_version" TO "type_version";--> statement-breakpoint
ALTER TABLE "aggregate_types" RENAME CONSTRAINT "machine_definitions_pkey" TO "aggregate_types_pkey";--> statement-breakpoint
ALTER TABLE "aggregate_type_versions" RENAME CONSTRAINT "machine_definition_versions_pkey" TO "aggregate_type_versions_pkey";--> statement-breakpoint
ALTER TABLE "aggregate_instances" RENAME CONSTRAINT "machine_instances_pkey" TO "aggregate_instances_pkey";--> statement-breakpoint
ALTER TABLE "aggregate_transitions" RENAME CONSTRAINT "machine_transitions_pkey" TO "aggregate_transitions_pkey";--> statement-breakpoint
ALTER INDEX "machine_definitions_tenant_name" RENAME TO "aggregate_types_org_type";--> statement-breakpoint
ALTER INDEX "machine_definition_versions_org_name_version" RENAME TO "aggregate_type_versions_org_type_version";--> statement-breakpoint
ALTER INDEX "machine_instances_org_name_idx" RENAME TO "aggregate_instances_org_type_idx";--> statement-breakpoint
ALTER INDEX "machine_instances_org_idx" RENAME TO "aggregate_instances_org_idx";--> statement-breakpoint
ALTER INDEX "machine_instances_org_name_state_created_idx" RENAME TO "aggregate_instances_org_type_state_created_idx";--> statement-breakpoint
ALTER INDEX "machine_transitions_instance_idx" RENAME TO "aggregate_transitions_instance_idx";--> statement-breakpoint
ALTER INDEX "machine_transitions_unpublished_idx" RENAME TO "aggregate_transitions_unpublished_idx";--> statement-breakpoint
DROP TABLE "machines";--> statement-breakpoint
DROP TYPE "machine_status";
