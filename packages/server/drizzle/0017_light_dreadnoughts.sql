CREATE TABLE "comms_consent_state" (
	"contact_id" uuid NOT NULL,
	"purpose" text NOT NULL,
	"state" text NOT NULL,
	"text_version" text NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "comms_consent_state_contact_id_purpose_pk" PRIMARY KEY("contact_id","purpose")
);
--> statement-breakpoint
CREATE TABLE "comms_consents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"contact_id" uuid NOT NULL,
	"purpose" text NOT NULL,
	"state" text NOT NULL,
	"text_version" text NOT NULL,
	"source" text NOT NULL,
	"evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"recorded_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "comms_contact_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"contact_id" uuid NOT NULL,
	"type" text NOT NULL,
	"reason" text,
	"actor_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "comms_contacts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"user_id" text,
	"email" text,
	"phone" text,
	"display_name" text,
	"locale" text DEFAULT 'en-US' NOT NULL,
	"timezone" text,
	"source" text NOT NULL,
	"external_ref" text,
	"verified_at" timestamp,
	"deleted_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "comms_suppressions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"channel" text NOT NULL,
	"address" text NOT NULL,
	"reason" text NOT NULL,
	"provider" text,
	"provider_event_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "comms_test_allowlist" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"channel" text NOT NULL,
	"address" text NOT NULL,
	"created_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "comms_deliveries" ADD COLUMN "contact_id" uuid;--> statement-breakpoint
ALTER TABLE "comms_deliveries" ADD COLUMN "purpose" text;--> statement-breakpoint
ALTER TABLE "comms_deliveries" ADD COLUMN "sandbox" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "comms_deliveries" ADD COLUMN "sandbox_to" text;--> statement-breakpoint
CREATE INDEX "comms_consents_contact_purpose_idx" ON "comms_consents" USING btree ("contact_id","purpose","recorded_at");--> statement-breakpoint
CREATE INDEX "comms_consents_org_purpose_state_idx" ON "comms_consents" USING btree ("org_id","purpose","state");--> statement-breakpoint
CREATE INDEX "comms_contact_events_contact_created_idx" ON "comms_contact_events" USING btree ("contact_id","created_at");--> statement-breakpoint
CREATE INDEX "comms_contact_events_org_created_idx" ON "comms_contact_events" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "comms_contacts_org_user_idx" ON "comms_contacts" USING btree ("org_id","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "comms_contacts_org_email_idx" ON "comms_contacts" USING btree ("org_id","email");--> statement-breakpoint
CREATE UNIQUE INDEX "comms_contacts_org_phone_idx" ON "comms_contacts" USING btree ("org_id","phone");--> statement-breakpoint
CREATE INDEX "comms_contacts_org_created_idx" ON "comms_contacts" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "comms_suppressions_org_channel_address_idx" ON "comms_suppressions" USING btree ("org_id","channel","address");--> statement-breakpoint
CREATE INDEX "comms_suppressions_org_channel_created_idx" ON "comms_suppressions" USING btree ("org_id","channel","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "comms_test_allowlist_org_channel_address_idx" ON "comms_test_allowlist" USING btree ("org_id","channel","address");--> statement-breakpoint
CREATE INDEX "comms_deliveries_contact_id_idx" ON "comms_deliveries" USING btree ("contact_id");