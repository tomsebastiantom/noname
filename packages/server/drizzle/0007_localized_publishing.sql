-- LOCALE (L3): localized draft/published content. One editable draft stays on `documents.data`
-- (`revision` is its optimistic revision); the live public projection is one shared slice plus one
-- slice per published locale in `document_publications`. No backfill: legacy published content
-- rows (types registered as content types) are demoted to draft so the entry-level `status` agrees
-- with the empty publication state; reset/reseed dev data and publish through the new API.
CREATE TABLE "document_publications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"document_id" uuid NOT NULL,
	"scope" text NOT NULL,
	"locale" text DEFAULT '' NOT NULL,
	"data" jsonb NOT NULL,
	"source_version" integer NOT NULL,
	"published_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_by" text
);
--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "revision" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "document_publications" ADD CONSTRAINT "document_publications_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "document_publications_document_scope_locale_unique" ON "document_publications" USING btree ("document_id","scope","locale");--> statement-breakpoint
CREATE INDEX "document_publications_org_document_idx" ON "document_publications" USING btree ("org_id","document_id");--> statement-breakpoint
UPDATE "documents" AS d SET "status" = 'draft'
WHERE d."status" = 'published'
  AND EXISTS (
    SELECT 1 FROM "document_types" AS t
    WHERE t."org_id" = d."org_id" AND t."name" = d."type"
  );
