CREATE TABLE "report_export_downloads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"export_id" uuid NOT NULL,
	"downloaded_by" text,
	"ip_hash" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "report_exports" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"dataset" text NOT NULL,
	"spec" jsonb NOT NULL,
	"status" text DEFAULT 'ready' NOT NULL,
	"row_count" integer DEFAULT 0 NOT NULL,
	"checksum_sha256" text NOT NULL,
	"storage_key" text NOT NULL,
	"created_by" text NOT NULL,
	"idempotency_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"workflow_run_id" text
);
--> statement-breakpoint
CREATE INDEX "report_export_downloads_export" ON "report_export_downloads" USING btree ("export_id","created_at");--> statement-breakpoint
CREATE INDEX "report_exports_org_created" ON "report_exports" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "report_exports_org_idempotency" ON "report_exports" USING btree ("org_id","idempotency_key") WHERE "report_exports"."idempotency_key" is not null;