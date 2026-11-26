CREATE TABLE "content_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"label" text NOT NULL,
	"state" text DEFAULT 'open' NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"promoted_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "snapshot_id" uuid;--> statement-breakpoint
CREATE INDEX "content_snapshots_org_state" ON "content_snapshots" USING btree ("org_id","state");--> statement-breakpoint
CREATE INDEX "documents_snapshot_idx" ON "documents" USING btree ("snapshot_id");