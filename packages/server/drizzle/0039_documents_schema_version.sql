-- DOC-01: which schema a stored document was written against.
-- Additive with a default: existing rows were all written against schema 1, so no backfill is needed and the column can be NOT NULL.
-- Rollback: ALTER TABLE documents DROP COLUMN schema_version;
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "schema_version" integer NOT NULL DEFAULT 1;
