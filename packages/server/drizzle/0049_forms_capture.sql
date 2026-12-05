CREATE TABLE "form_upload_tickets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"form_id" uuid NOT NULL,
	"form_version" integer NOT NULL,
	"field_key" text NOT NULL,
	"file_name" text,
	"object_key" text NOT NULL,
	"max_bytes" integer NOT NULL,
	"declared_mime" text NOT NULL,
	"declared_bytes" integer NOT NULL,
	"allowed_mimes" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"expires_at" timestamp NOT NULL,
	"spent_at" timestamp,
	"size_bytes" integer,
	"content_hash" text,
	"asset_id" uuid,
	"reject_reason" text,
	"client_key" text,
	"ip_hash" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "form_submissions" ADD COLUMN "payment_provider" text;--> statement-breakpoint
ALTER TABLE "form_submissions" ADD COLUMN "payment_checkout_id" text;--> statement-breakpoint
ALTER TABLE "form_submissions" ADD COLUMN "payment_amount_minor" integer;--> statement-breakpoint
ALTER TABLE "form_submissions" ADD COLUMN "payment_currency" text;--> statement-breakpoint
ALTER TABLE "form_submissions" ADD COLUMN "payment_state" text;--> statement-breakpoint
ALTER TABLE "form_submissions" ADD COLUMN "paid_at" timestamp;--> statement-breakpoint
ALTER TABLE "form_submissions" ADD COLUMN "confirmed_at" timestamp;--> statement-breakpoint
ALTER TABLE "form_submissions" ADD COLUMN "confirmation_sent_at" timestamp;--> statement-breakpoint
ALTER TABLE "form_submissions" ADD COLUMN "submitted_at" timestamp;--> statement-breakpoint
CREATE UNIQUE INDEX "form_upload_tickets_object_key" ON "form_upload_tickets" USING btree ("object_key");--> statement-breakpoint
CREATE INDEX "form_upload_tickets_org_form" ON "form_upload_tickets" USING btree ("org_id","form_id","created_at");--> statement-breakpoint
CREATE INDEX "form_upload_tickets_expiry" ON "form_upload_tickets" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "form_upload_tickets_asset" ON "form_upload_tickets" USING btree ("org_id","asset_id");--> statement-breakpoint
CREATE INDEX "form_submissions_checkout" ON "form_submissions" USING btree ("org_id","payment_checkout_id");--> statement-breakpoint
CREATE INDEX "form_submissions_form_status_time" ON "form_submissions" USING btree ("org_id","form_id","status","created_at");