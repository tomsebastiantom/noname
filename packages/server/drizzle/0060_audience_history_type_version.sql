-- L34 follow-up (walk-g DEF-WG-1): the rename swept `audience_assignment_history.definition_version` in code
-- (`audiences/schema.ts`, inserts write `type_version`) but no migration renamed the column, so every membership
-- insert failed `42703 column "type_version" does not exist` and rolled the assigning transaction back.
-- Rename only: no data copy, no behaviour change.
ALTER TABLE "audience_assignment_history" RENAME COLUMN "definition_version" TO "type_version";
