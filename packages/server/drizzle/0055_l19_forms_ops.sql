ALTER TABLE "form_submissions" ADD COLUMN "tags" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
CREATE INDEX "form_submissions_tags" ON "form_submissions" USING gin ("tags");--> statement-breakpoint
-- The submissions search index (RFC-FORM-003 section 6; the ordered pair the L17 handoff section 5.3 named, now that a schema round
-- may write it).
--
-- The predicate matches **answer values**, not the row's JSON text: `jsonb_each_text(data)` yields values only, so
-- searching "email" cannot match every row of a form that has an email question. A trigram index over `data::text`
-- would therefore never be read: the planner cannot use an index on an expression the predicate does not reference.
-- So the column and the predicate change together: a STORED generated column over the same values the old clause
-- extracted per row, a GIN trigram index over it, and `adapters/postgres.ts` now reads `search_text ILIKE <pattern>`.
-- `string_agg(value, ' ' ORDER BY key)` because a generated column's expression must be immutable and deterministic.
--
-- `search_text` IS declared in `domains/forms/schema.ts` with `generatedAlwaysAs(sql\`form_submissions_search_text(data)\`)`,
-- so `drizzle-kit generate` reports no drift and the documented `db:migrate` path creates it; the function itself lives
-- in this migration. Its one reader is the search clause, and `search-index.test.ts` pins the pair so a future edit
-- cannot index one thing and read another.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
--> statement-breakpoint
CREATE FUNCTION form_submissions_search_text(data jsonb) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $$ SELECT coalesce(string_agg(value, ' ' ORDER BY key), '') FROM jsonb_each_text(data) $$;
--> statement-breakpoint
ALTER TABLE "form_submissions"
  ADD COLUMN "search_text" text GENERATED ALWAYS AS (form_submissions_search_text(data)) STORED;
--> statement-breakpoint
CREATE INDEX "form_submissions_search_text_trgm" ON "form_submissions" USING gin ("search_text" gin_trgm_ops);