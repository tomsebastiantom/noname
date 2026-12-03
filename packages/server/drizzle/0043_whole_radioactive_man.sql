CREATE TABLE "document_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"document_id" uuid NOT NULL,
	"type" text NOT NULL,
	"key" text NOT NULL,
	"segment" text DEFAULT 'default' NOT NULL,
	"environment" text DEFAULT 'live' NOT NULL,
	"version" integer NOT NULL,
	"data" jsonb NOT NULL,
	"meta" jsonb DEFAULT '{}'::jsonb,
	"published_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_by" text
);
--> statement-breakpoint
CREATE INDEX "document_versions_document_idx" ON "document_versions" USING btree ("document_id","published_at");--> statement-breakpoint
CREATE INDEX "document_versions_org_time_idx" ON "document_versions" USING btree ("org_id","published_at");