ALTER TABLE "form_submissions" ADD COLUMN "payment_redirect_url" text;--> statement-breakpoint
ALTER TABLE "form_upload_tickets" ADD COLUMN "declared_sha256" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "form_upload_tickets" ADD COLUMN "final_object_key" text;