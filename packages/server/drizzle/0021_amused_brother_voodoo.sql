CREATE TABLE "comms_digest_buffer" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"user_id" text NOT NULL,
	"digest_key" text NOT NULL,
	"due_at" timestamp NOT NULL,
	"item" jsonb NOT NULL,
	"flushed_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "comms_digest_buffer_due_idx" ON "comms_digest_buffer" USING btree ("flushed_at","due_at");--> statement-breakpoint
CREATE INDEX "comms_digest_buffer_org_user_idx" ON "comms_digest_buffer" USING btree ("org_id","user_id");