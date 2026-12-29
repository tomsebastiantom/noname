CREATE TABLE "flag_revisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"flag_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"action" text NOT NULL,
	"actor_type" text NOT NULL,
	"actor_id" text NOT NULL,
	"changes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"snapshot" jsonb NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "document_ops" ADD COLUMN "document_revision" integer;--> statement-breakpoint
ALTER TABLE "document_ops" ADD COLUMN "source_revision" integer;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "owner_type" text;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "owner_id" text;--> statement-breakpoint
ALTER TABLE "flag_evaluations" ADD COLUMN "flag_revision" integer;--> statement-breakpoint
ALTER TABLE "flags" ADD COLUMN "revision" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "flags" ADD COLUMN "owner_type" text;--> statement-breakpoint
ALTER TABLE "flags" ADD COLUMN "owner_id" text;--> statement-breakpoint
CREATE UNIQUE INDEX "flag_revisions_flag_revision_unique" ON "flag_revisions" USING btree ("flag_id","revision");--> statement-breakpoint
CREATE INDEX "flag_revisions_flag_revision_idx" ON "flag_revisions" USING btree ("org_id","flag_id","revision" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "flag_revisions_flag_created_idx" ON "flag_revisions" USING btree ("org_id","flag_id","created_at");