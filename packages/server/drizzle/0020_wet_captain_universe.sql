CREATE TABLE "comms_scheduled" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"deliver_at" timestamp NOT NULL,
	"cancelled_at" timestamp,
	"processed_at" timestamp,
	"cancellation_key" text,
	"payload" jsonb NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "comms_scheduled_due_idx" ON "comms_scheduled" USING btree ("deliver_at");--> statement-breakpoint
CREATE INDEX "comms_scheduled_org_cancel_idx" ON "comms_scheduled" USING btree ("org_id","cancellation_key");--> statement-breakpoint
CREATE INDEX "comms_scheduled_org_created_idx" ON "comms_scheduled" USING btree ("org_id","created_at");