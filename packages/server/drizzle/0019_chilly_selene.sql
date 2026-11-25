CREATE TABLE "comms_device_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"user_id" text NOT NULL,
	"platform" text NOT NULL,
	"token" text NOT NULL,
	"last_seen_at" timestamp DEFAULT now() NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "form_submissions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"form_id" uuid NOT NULL,
	"form_version" integer NOT NULL,
	"status" text DEFAULT 'submitted' NOT NULL,
	"data" jsonb NOT NULL,
	"meta" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"consent_at" timestamp,
	"consent_version" text,
	"client_key" text,
	"parent_submission_id" uuid,
	"retention_until" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"deleted_at" timestamp
);
--> statement-breakpoint
ALTER TABLE "notification_preferences" ALTER COLUMN "preferences" SET DEFAULT '{"channels":{"email":true,"sms":false,"push":true,"in_app":true},"categories":{"marketing":false,"operational":true}}'::jsonb;--> statement-breakpoint
CREATE UNIQUE INDEX "comms_device_tokens_org_token_idx" ON "comms_device_tokens" USING btree ("org_id","token");--> statement-breakpoint
CREATE INDEX "comms_device_tokens_org_user_idx" ON "comms_device_tokens" USING btree ("org_id","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "form_submissions_client_key" ON "form_submissions" USING btree ("org_id","form_id","client_key") WHERE "form_submissions"."client_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "form_submissions_form_time" ON "form_submissions" USING btree ("org_id","form_id","created_at");--> statement-breakpoint
CREATE INDEX "form_submissions_org_time" ON "form_submissions" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE INDEX "form_submissions_retention" ON "form_submissions" USING btree ("retention_until");