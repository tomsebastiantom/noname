CREATE TABLE "auth_lifecycle_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"action" text NOT NULL,
	"target_user_id" text NOT NULL,
	"actor_id" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"status" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"metadata" jsonb,
	"failure_reason" text,
	"provider_applied_at" timestamp with time zone,
	"finalized_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "auth_lifecycle_attempts_org_idempotency_idx" ON "auth_lifecycle_attempts" USING btree ("org_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "auth_lifecycle_attempts_open_target_idx" ON "auth_lifecycle_attempts" USING btree ("org_id","target_user_id","action") WHERE "auth_lifecycle_attempts"."status" IN ('pending', 'provider_applied');--> statement-breakpoint
CREATE INDEX "auth_lifecycle_attempts_org_target_idx" ON "auth_lifecycle_attempts" USING btree ("org_id","target_user_id","status");--> statement-breakpoint
CREATE INDEX "evidence_audit_org_occurred_id_idx" ON "evidence_audit_events" USING btree ("org_id","occurred_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "evidence_audit_org_subject_occurred_id_idx" ON "evidence_audit_events" USING btree ("org_id","subject_type","subject_id","occurred_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "evidence_audit_occurred_id_idx" ON "evidence_audit_events" USING btree ("occurred_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "evidence_audit_action_occurred_id_idx" ON "evidence_audit_events" USING btree ("action","occurred_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "evidence_audit_actor_occurred_id_idx" ON "evidence_audit_events" USING btree ("actor_type","actor_id","occurred_at" DESC NULLS LAST,"id" DESC NULLS LAST);