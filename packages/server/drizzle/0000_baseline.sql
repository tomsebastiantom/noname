-- Hand-written objects the schema generator cannot reproduce (restored from the pre-squash journal,
-- 0055_l19_forms_ops): the trigram extension and the function that the generated `form_submissions.search_text`
-- column depends on. Both must exist before the table that uses them.
CREATE EXTENSION IF NOT EXISTS pg_trgm;--> statement-breakpoint
CREATE FUNCTION form_submissions_search_text(data jsonb) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $$ SELECT coalesce(string_agg(value, ' ' ORDER BY key), '') FROM jsonb_each_text(data) $$;--> statement-breakpoint
CREATE TYPE "public"."document_status" AS ENUM('draft', 'published', 'archived');--> statement-breakpoint
CREATE TYPE "public"."release_artifact_kind" AS ENUM('client_bundle', 'server_image', 'worker_image', 'migration_set', 'config');--> statement-breakpoint
CREATE TYPE "public"."release_state" AS ENUM('building', 'ready', 'retired');--> statement-breakpoint
CREATE TYPE "public"."release_attestation_kind" AS ENUM('build', 'approval');--> statement-breakpoint
CREATE TYPE "public"."flag_status" AS ENUM('active', 'inactive', 'archived');--> statement-breakpoint
CREATE TYPE "public"."flag_type" AS ENUM('boolean', 'multivariate', 'percentage');--> statement-breakpoint
CREATE TYPE "public"."agent_approval_decision" AS ENUM('approved', 'rejected');--> statement-breakpoint
CREATE TYPE "public"."agent_draft_kind" AS ENUM('layout', 'content', 'aggregate_type', 'audience', 'template');--> statement-breakpoint
CREATE TYPE "public"."agent_draft_status" AS ENUM('draft', 'approved', 'applied', 'rejected');--> statement-breakpoint
CREATE TYPE "public"."agent_task_status" AS ENUM('pending', 'running', 'awaiting_approval', 'completed', 'failed', 'approved', 'rejected');--> statement-breakpoint
CREATE TYPE "public"."agent_task_type" AS ENUM('generate_layout', 'generate_content', 'generate_aggregate_type', 'analyze_analytics', 'orchestrate');--> statement-breakpoint
CREATE TABLE "outbox_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"topic" text NOT NULL,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_at" timestamp with time zone,
	"attempts" text DEFAULT '0' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "auth_avatar_pointers" (
	"org_id" text NOT NULL,
	"user_id" text NOT NULL,
	"version" text NOT NULL,
	"object_key" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "auth_avatar_pointers_org_id_user_id_pk" PRIMARY KEY("org_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "content_collections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"slug" text NOT NULL,
	"label" text NOT NULL,
	"parent_id" uuid,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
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
CREATE TABLE "content_teams" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"slug" text NOT NULL,
	"label" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "document_ops" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"document_id" uuid NOT NULL,
	"server_version" bigint NOT NULL,
	"operation" text NOT NULL,
	"actor_type" text NOT NULL,
	"actor_id" text NOT NULL,
	"on_behalf_of" text,
	"task_id" uuid,
	"client_id" text,
	"client_seq" bigint,
	"payload" jsonb,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "document_types" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"name" text NOT NULL,
	"schema" jsonb NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "document_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"document_id" uuid NOT NULL,
	"type" text NOT NULL,
	"key" text NOT NULL,
	"segment" text DEFAULT 'default' NOT NULL,
	"environment" text DEFAULT 'live' NOT NULL,
	"version" integer NOT NULL,
	"data" jsonb NOT NULL,
	"meta" jsonb DEFAULT '{}'::jsonb,
	"published_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_by" text
);
--> statement-breakpoint
CREATE TABLE "documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"type" text NOT NULL,
	"key" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"schema_version" integer DEFAULT 1 NOT NULL,
	"segment" text DEFAULT 'default' NOT NULL,
	"environment" text DEFAULT 'live' NOT NULL,
	"snapshot_id" uuid,
	"status" "document_status" DEFAULT 'draft' NOT NULL,
	"base_version" integer,
	"data" jsonb NOT NULL,
	"meta" jsonb DEFAULT '{}'::jsonb,
	"collection_id" uuid,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "evidence_activities" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"type" text NOT NULL,
	"actor_type" text NOT NULL,
	"actor_id" text,
	"input_record_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"output_record_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"occurred_at" timestamp NOT NULL,
	"recorded_at" timestamp DEFAULT now() NOT NULL,
	"correlation_id" text,
	"causation_id" text,
	"idempotency_key" text
);
--> statement-breakpoint
CREATE TABLE "evidence_audit_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"sequence" integer,
	"prev_hash" text,
	"hash" text,
	"action" text NOT NULL,
	"actor_type" text NOT NULL,
	"actor_id" text,
	"subject_type" text NOT NULL,
	"subject_id" text NOT NULL,
	"reason" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"occurred_at" timestamp NOT NULL,
	"correlation_id" text,
	"idempotency_key" text,
	"recorded_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "evidence_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"from_id" uuid NOT NULL,
	"to_id" uuid NOT NULL,
	"relation" text NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "evidence_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"type" text NOT NULL,
	"schema_version" integer DEFAULT 1 NOT NULL,
	"subject_type" text NOT NULL,
	"subject_id" text NOT NULL,
	"data" jsonb NOT NULL,
	"source" text NOT NULL,
	"occurred_at" timestamp NOT NULL,
	"recorded_at" timestamp DEFAULT now() NOT NULL,
	"correlation_id" text,
	"causation_id" text,
	"idempotency_key" text,
	"integrity_hash" text
);
--> statement-breakpoint
CREATE TABLE "collab_automerge_chunks" (
	"org_id" text NOT NULL,
	"layout_document_id" uuid NOT NULL,
	"storage_key" text NOT NULL,
	"binary" text NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "collab_automerge_chunks_org_id_layout_document_id_storage_key_pk" PRIMARY KEY("org_id","layout_document_id","storage_key")
);
--> statement-breakpoint
CREATE TABLE "state_machine_instances" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"state_machine" text NOT NULL,
	"current_state" text NOT NULL,
	"context" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"type_version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "state_machine_transitions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"instance_id" uuid NOT NULL,
	"org_id" text,
	"revision" integer,
	"event" text NOT NULL,
	"from_state" text NOT NULL,
	"to_state" text NOT NULL,
	"params" jsonb DEFAULT '{}'::jsonb,
	"guard_result" jsonb DEFAULT '{}'::jsonb,
	"success" text DEFAULT 'true' NOT NULL,
	"error" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"published_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "state_machine_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"type" text NOT NULL,
	"version" integer NOT NULL,
	"definition" jsonb NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"created_by" text,
	"published_at" timestamp with time zone,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "state_machines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"type" text NOT NULL,
	"definition" jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "release_artifacts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"release_id" uuid NOT NULL,
	"kind" "release_artifact_kind" NOT NULL,
	"ref" text NOT NULL,
	"digest" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "release_channels" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"channel" text NOT NULL,
	"release_id" uuid NOT NULL,
	"previous_release_id" uuid,
	"updated_by" text NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "release_environments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"name" text NOT NULL,
	"active_release_id" uuid,
	"previous_release_id" uuid,
	"updated_by" text NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "releases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"platform_version" text NOT NULL,
	"checks_version" text NOT NULL,
	"state" "release_state" DEFAULT 'building' NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tenant_release_pointers" (
	"org_id" text PRIMARY KEY NOT NULL,
	"release_id" uuid NOT NULL,
	"release_org_id" text NOT NULL,
	"previous_release_id" uuid,
	"previous_release_org_id" text,
	"channel" text,
	"updated_by" text NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "release_attestations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"release_id" uuid NOT NULL,
	"kind" "release_attestation_kind" NOT NULL,
	"sequence" integer NOT NULL,
	"payload" jsonb NOT NULL,
	"payload_digest" text NOT NULL,
	"previous_digest" text,
	"subject_of_digest" text,
	"verdict_status" text,
	"verdict_run_id" text,
	"checks_version" text,
	"actor_id" text NOT NULL,
	"signature" text,
	"signing_key_id" text,
	"signing_public_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tenant_provisioning" (
	"org_id" text PRIMARY KEY NOT NULL,
	"slug" text DEFAULT '' NOT NULL,
	"idempotency_key" text NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"steps" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"requested_by" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "signup_rate_limits" (
	"key" text PRIMARY KEY NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tenant_signups" (
	"id" text PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"slug" text NOT NULL,
	"status" text DEFAULT 'pending_email' NOT NULL,
	"verification_token_hash" text,
	"verification_sent_at" timestamp with time zone,
	"verification_expires_at" timestamp with time zone,
	"verified_at" timestamp with time zone,
	"verification_consumed_at" timestamp with time zone,
	"status_token_hash" text,
	"org_id" text,
	"failure_code" text,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "schedule_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"schedule_id" uuid,
	"definition" text NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"status" text DEFAULT 'running' NOT NULL,
	"items" integer,
	"dry_run" text DEFAULT 'true' NOT NULL,
	"error" text
);
--> statement-breakpoint
CREATE TABLE "schedules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"definition" text NOT NULL,
	"label" text,
	"pattern" text NOT NULL,
	"paused" text DEFAULT 'false' NOT NULL,
	"dry_run" text DEFAULT 'true' NOT NULL,
	"is_default" text DEFAULT 'false' NOT NULL,
	"locked_until" timestamp with time zone,
	"locked_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text
);
--> statement-breakpoint
CREATE TABLE "tenant_directory" (
	"org_id" text PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"plan" text,
	"region" text,
	"excluded_reason" text,
	"provisioning_state" text DEFAULT 'pending' NOT NULL,
	"purge_state" jsonb,
	"is_platform" text DEFAULT 'false' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "flag_evaluations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"flag_id" uuid NOT NULL,
	"org_id" text NOT NULL,
	"context_hash" text,
	"subject_kind" text,
	"value" jsonb NOT NULL,
	"matched_rule" jsonb,
	"reason" text NOT NULL,
	"schema_id" uuid,
	"variant_id" uuid,
	"evaluated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "flags" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"key" text NOT NULL,
	"type" "flag_type" NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"default_value" jsonb NOT NULL,
	"targeting" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" "flag_status" DEFAULT 'active' NOT NULL,
	"schema_id" uuid,
	"variant_id" uuid,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_approvals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"task_id" uuid NOT NULL,
	"tool" text NOT NULL,
	"decision" "agent_approval_decision" NOT NULL,
	"reason" text,
	"actor_id" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_drafts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"task_id" uuid,
	"registered_agent_id" uuid,
	"agent_type" text,
	"kind" "agent_draft_kind" NOT NULL,
	"status" "agent_draft_status" DEFAULT 'draft' NOT NULL,
	"summary" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"base_hash" text,
	"applied_ref" text,
	"apply_claim_id" text,
	"apply_claimed_at" timestamp,
	"created_actor_type" text,
	"created_actor_id" text,
	"created_on_behalf_of" text,
	"approved_actor_type" text,
	"approved_actor_id" text,
	"approved_on_behalf_of" text,
	"approved_at" timestamp,
	"applied_actor_type" text,
	"applied_actor_id" text,
	"applied_on_behalf_of" text,
	"applied_at" timestamp,
	"rejected_actor_type" text,
	"rejected_actor_id" text,
	"rejected_on_behalf_of" text,
	"rejected_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_kill_switches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"scope" text NOT NULL,
	"agent_id" uuid,
	"enabled" boolean DEFAULT true NOT NULL,
	"reason" text,
	"actor_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "agent_kill_switches_scope_check" CHECK (("agent_kill_switches"."scope" = 'tenant' AND "agent_kill_switches"."agent_id" IS NULL) OR ("agent_kill_switches"."scope" = 'agent' AND "agent_kill_switches"."agent_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "agent_tasks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"type" "agent_task_type" NOT NULL,
	"status" "agent_task_status" DEFAULT 'pending' NOT NULL,
	"prompt" text NOT NULL,
	"input" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"output" jsonb,
	"error" text,
	"model" text,
	"heartbeat_at" timestamp,
	"usage_budget_state" text,
	"kill_switch" text,
	"tokens" integer,
	"created_actor_type" text,
	"created_actor_id" text,
	"created_on_behalf_of" text,
	"approved_actor_type" text,
	"approved_actor_id" text,
	"approved_on_behalf_of" text,
	"approved_at" timestamp,
	"rejected_actor_type" text,
	"rejected_actor_id" text,
	"rejected_on_behalf_of" text,
	"rejected_at" timestamp,
	"registered_agent_id" uuid,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "agent_tasks_kill_switch_check" CHECK ("agent_tasks"."kill_switch" IS NULL OR "agent_tasks"."kill_switch" IN ('tenant', 'agent'))
);
--> statement-breakpoint
CREATE TABLE "agent_token_grants" (
	"jti" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"agent_id" uuid NOT NULL,
	"subject_user_id" text NOT NULL,
	"permissions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "registered_agents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"slug" text NOT NULL,
	"label" text NOT NULL,
	"owner_user_id" text NOT NULL,
	"zitadel_agent_user_id" text,
	"agent_type" text,
	"allowed_tools" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai_generations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"prompt" text NOT NULL,
	"response" jsonb NOT NULL,
	"model" text NOT NULL,
	"tokens" integer NOT NULL,
	"target_type" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "audience_activity_receipts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"activity_id" text NOT NULL,
	"activity_type" text NOT NULL,
	"activity_version" integer NOT NULL,
	"subject_user_id" text,
	"occurred_at" timestamp NOT NULL,
	"facts" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"processed_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "audience_assignment_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"user_id" text NOT NULL,
	"audience_key" text NOT NULL,
	"activity_id" text NOT NULL,
	"type_version" integer NOT NULL,
	"action" text NOT NULL,
	"occurred_at" timestamp NOT NULL,
	"expires_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "audience_assignments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"user_id" text NOT NULL,
	"audience_key" text NOT NULL,
	"source_activity_id" text NOT NULL,
	"type_version" integer NOT NULL,
	"assigned_at" timestamp NOT NULL,
	"expires_at" timestamp,
	"revoked_at" timestamp,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "audience_audit_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"actor_user_id" text NOT NULL,
	"audience_key" text NOT NULL,
	"action" text NOT NULL,
	"version" integer,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "audience_type_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"audience_key" text NOT NULL,
	"version" integer NOT NULL,
	"activity_type" text NOT NULL,
	"activity_version" integer NOT NULL,
	"condition" jsonb NOT NULL,
	"action" text NOT NULL,
	"expiry" jsonb NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"activated_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "audience_definitions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"key" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"active_version" integer,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "audience_experience_bindings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"audience_key" text NOT NULL,
	"version" integer NOT NULL,
	"page_key" text NOT NULL,
	"locale" text,
	"schema_id" text NOT NULL,
	"variant_id" text NOT NULL,
	"goal_event" text NOT NULL,
	"attribution_window_days" numeric(14, 12) NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"activated_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "audience_experience_decisions" (
	"decision_id" uuid PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"verified_user_id" text NOT NULL,
	"session_id" uuid NOT NULL,
	"audience_key" text NOT NULL,
	"audience_type_version" integer NOT NULL,
	"binding_id" uuid NOT NULL,
	"binding_version" integer NOT NULL,
	"page_key" text NOT NULL,
	"locale" text,
	"schema_id" text NOT NULL,
	"variant_id" text NOT NULL,
	"goal_event" text NOT NULL,
	"attribution_window_days" numeric(14, 12) NOT NULL,
	"served_at" timestamp NOT NULL,
	"rendered_at" timestamp,
	"render_deadline_at" timestamp NOT NULL,
	"expires_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "audience_experience_outcomes" (
	"org_id" text NOT NULL,
	"activity_id" text NOT NULL,
	"decision_id" uuid NOT NULL,
	"activity_type" text NOT NULL,
	"occurred_at" timestamp NOT NULL,
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "comms_broadcasts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"audience_key" text NOT NULL,
	"trigger" text NOT NULL,
	"variables" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"recipients" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"cursor" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"total" integer DEFAULT 0 NOT NULL,
	"sent" integer DEFAULT 0 NOT NULL,
	"skipped" integer DEFAULT 0 NOT NULL,
	"failed" integer DEFAULT 0 NOT NULL,
	"error" text,
	"created_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"started_at" timestamp,
	"finished_at" timestamp
);
--> statement-breakpoint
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
CREATE TABLE "comms_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"user_id" text,
	"channel" text NOT NULL,
	"provider" text NOT NULL,
	"to_address" text NOT NULL,
	"subject" text,
	"status" text NOT NULL,
	"provider_message_id" text,
	"error" text,
	"trigger" text,
	"template_id" text,
	"idempotency_key" text,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"body_html" text,
	"body_text" text,
	"headers" jsonb,
	"contact_id" uuid,
	"purpose" text,
	"sandbox" boolean DEFAULT false NOT NULL,
	"sandbox_to" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"sent_at" timestamp,
	"queued_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "comms_delivery_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"delivery_id" uuid NOT NULL,
	"event_type" text NOT NULL,
	"occurred_at" timestamp NOT NULL,
	"provider_event_id" text,
	"raw_payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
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
CREATE TABLE "comms_inbox_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"user_id" text NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"trigger" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"read_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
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
CREATE TABLE "notification_preferences" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"user_id" text NOT NULL,
	"preferences" jsonb DEFAULT '{"channels":{"email":true,"sms":false,"push":true,"in_app":true},"categories":{"marketing":false,"operational":true}}'::jsonb NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "capability_idempotency" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"attempt_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"capability" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_hash" text NOT NULL,
	"status" text NOT NULL,
	"result" json,
	"error" jsonb,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"expires_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "preview_comments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"snapshot_id" uuid NOT NULL,
	"page_key" text NOT NULL,
	"element_id" text,
	"element_path" text,
	"locale" text,
	"body" text NOT NULL,
	"author_kind" text NOT NULL,
	"author_id" text NOT NULL,
	"share_id" text,
	"resolved_at" timestamp with time zone,
	"resolved_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "provider_event_receipts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"connection_id" text NOT NULL,
	"event_key" text NOT NULL,
	"provider_event_id" text,
	"delivery_id" text,
	"event_type" text NOT NULL,
	"payload" jsonb NOT NULL,
	"status" text NOT NULL,
	"error" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "webhook_outbound_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"subscription_id" uuid NOT NULL,
	"event_type" text NOT NULL,
	"event_id" text NOT NULL,
	"payload" jsonb NOT NULL,
	"status" text NOT NULL,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"last_status_code" integer,
	"error" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"delivered_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "webhook_subscriptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"url" text NOT NULL,
	"event_types" jsonb NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"description" text,
	"consecutive_failures" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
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
	"payment_provider" text,
	"payment_checkout_id" text,
	"payment_amount_minor" integer,
	"payment_currency" text,
	"payment_state" text,
	"payment_redirect_url" text,
	"paid_at" timestamp,
	"confirmed_at" timestamp,
	"confirmation_sent_at" timestamp,
	"submitted_at" timestamp,
	"tags" text[] DEFAULT '{}'::text[] NOT NULL,
	"search_text" text GENERATED ALWAYS AS (form_submissions_search_text(data)) STORED,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"deleted_at" timestamp
);
--> statement-breakpoint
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
	"declared_sha256" text DEFAULT '' NOT NULL,
	"allowed_mimes" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"expires_at" timestamp NOT NULL,
	"spent_at" timestamp,
	"size_bytes" integer,
	"content_hash" text,
	"final_object_key" text,
	"asset_id" uuid,
	"reject_reason" text,
	"client_key" text,
	"ip_hash" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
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
CREATE TABLE "workflow_documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"name" text NOT NULL,
	"version" integer NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"document" jsonb NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "workflow_run_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"step_id" text,
	"type" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "workflow_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"definition_id" uuid NOT NULL,
	"name" text NOT NULL,
	"version" integer NOT NULL,
	"driver" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"current_step" text,
	"facts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"input" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"next_step_at" timestamp with time zone,
	"awaited_event" jsonb,
	"attempt" integer DEFAULT 0 NOT NULL,
	"actor_permissions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"step_count" integer DEFAULT 0 NOT NULL,
	"parent_run_id" uuid,
	"parent_step_id" text,
	"lease_token" text,
	"lease_expires_at" timestamp with time zone,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"error" text
);
--> statement-breakpoint
CREATE TABLE "extension_installs" (
	"org_id" text NOT NULL,
	"name" text NOT NULL,
	"version" text DEFAULT '1' NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"installed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text,
	CONSTRAINT "extension_installs_org_id_name_pk" PRIMARY KEY("org_id","name")
);
--> statement-breakpoint
CREATE TABLE "seed_runs" (
	"id" text PRIMARY KEY NOT NULL,
	"profile" text NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"steps" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"ok" boolean
);
--> statement-breakpoint
ALTER TABLE "release_artifacts" ADD CONSTRAINT "release_artifacts_release_id_releases_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."releases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "release_channels" ADD CONSTRAINT "release_channels_release_id_releases_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."releases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "release_channels" ADD CONSTRAINT "release_channels_previous_release_id_releases_id_fk" FOREIGN KEY ("previous_release_id") REFERENCES "public"."releases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "release_environments" ADD CONSTRAINT "release_environments_active_release_id_releases_id_fk" FOREIGN KEY ("active_release_id") REFERENCES "public"."releases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "release_environments" ADD CONSTRAINT "release_environments_previous_release_id_releases_id_fk" FOREIGN KEY ("previous_release_id") REFERENCES "public"."releases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_release_pointers" ADD CONSTRAINT "tenant_release_pointers_release_id_releases_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."releases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_release_pointers" ADD CONSTRAINT "tenant_release_pointers_previous_release_id_releases_id_fk" FOREIGN KEY ("previous_release_id") REFERENCES "public"."releases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audience_experience_outcomes" ADD CONSTRAINT "audience_exp_outcome_decision_fk" FOREIGN KEY ("decision_id") REFERENCES "public"."audience_experience_decisions"("decision_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "outbox_events_unpublished_idx" ON "outbox_events" USING btree ("created_at") WHERE "outbox_events"."published_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "content_collections_org_slug" ON "content_collections" USING btree ("org_id","slug");--> statement-breakpoint
CREATE INDEX "content_snapshots_org_state" ON "content_snapshots" USING btree ("org_id","state");--> statement-breakpoint
CREATE UNIQUE INDEX "content_teams_org_slug" ON "content_teams" USING btree ("org_id","slug");--> statement-breakpoint
CREATE INDEX "document_ops_document" ON "document_ops" USING btree ("org_id","document_id");--> statement-breakpoint
CREATE UNIQUE INDEX "document_ops_client_dedup" ON "document_ops" USING btree ("client_id","client_seq");--> statement-breakpoint
CREATE UNIQUE INDEX "document_ops_server_version_unique" ON "document_ops" USING btree ("org_id","document_id","server_version");--> statement-breakpoint
CREATE UNIQUE INDEX "document_types_tenant_name" ON "document_types" USING btree ("org_id","name");--> statement-breakpoint
CREATE INDEX "document_versions_document_idx" ON "document_versions" USING btree ("document_id","published_at");--> statement-breakpoint
CREATE INDEX "document_versions_org_time_idx" ON "document_versions" USING btree ("org_id","published_at");--> statement-breakpoint
CREATE UNIQUE INDEX "documents_published_unique" ON "documents" USING btree ("org_id","type","key","segment","environment","status") WHERE "documents"."status" = 'published' AND "documents"."type" = 'layout';--> statement-breakpoint
CREATE UNIQUE INDEX "documents_tenant_type_key" ON "documents" USING btree ("org_id","type","key","segment","environment");--> statement-breakpoint
CREATE INDEX "documents_tenant_type" ON "documents" USING btree ("org_id","type");--> statement-breakpoint
CREATE INDEX "documents_snapshot_idx" ON "documents" USING btree ("snapshot_id");--> statement-breakpoint
CREATE INDEX "documents_org_collection_idx" ON "documents" USING btree ("org_id","collection_id");--> statement-breakpoint
CREATE INDEX "documents_org_status_idx" ON "documents" USING btree ("org_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "documents_store_slug_unique" ON "documents" USING btree (("data"->>'slug')) WHERE "documents"."type" = 'tenant_settings' AND "documents"."key" = 'default';--> statement-breakpoint
CREATE INDEX "evidence_activities_org_type_recorded_idx" ON "evidence_activities" USING btree ("org_id","type","recorded_at");--> statement-breakpoint
CREATE UNIQUE INDEX "evidence_activities_org_type_idempotency_idx" ON "evidence_activities" USING btree ("org_id","type","idempotency_key") WHERE "evidence_activities"."idempotency_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "evidence_audit_org_subject_idx" ON "evidence_audit_events" USING btree ("org_id","subject_type","subject_id");--> statement-breakpoint
CREATE INDEX "evidence_audit_org_recorded_idx" ON "evidence_audit_events" USING btree ("org_id","recorded_at");--> statement-breakpoint
CREATE INDEX "evidence_audit_org_sequence_idx" ON "evidence_audit_events" USING btree ("org_id","sequence");--> statement-breakpoint
CREATE UNIQUE INDEX "evidence_audit_org_action_idempotency_idx" ON "evidence_audit_events" USING btree ("org_id","action","idempotency_key") WHERE "evidence_audit_events"."idempotency_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "evidence_links_org_from_idx" ON "evidence_links" USING btree ("org_id","from_id");--> statement-breakpoint
CREATE INDEX "evidence_links_org_to_idx" ON "evidence_links" USING btree ("org_id","to_id");--> statement-breakpoint
CREATE UNIQUE INDEX "evidence_links_org_edge_idx" ON "evidence_links" USING btree ("org_id","from_id","to_id","relation");--> statement-breakpoint
CREATE INDEX "evidence_records_org_recorded_idx" ON "evidence_records" USING btree ("org_id","recorded_at");--> statement-breakpoint
CREATE INDEX "evidence_records_org_type_recorded_idx" ON "evidence_records" USING btree ("org_id","type","recorded_at");--> statement-breakpoint
CREATE INDEX "evidence_records_org_subject_idx" ON "evidence_records" USING btree ("org_id","subject_type","subject_id");--> statement-breakpoint
CREATE INDEX "evidence_records_org_correlation_idx" ON "evidence_records" USING btree ("org_id","correlation_id") WHERE "evidence_records"."correlation_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "evidence_records_org_type_idempotency_idx" ON "evidence_records" USING btree ("org_id","type","idempotency_key") WHERE "evidence_records"."idempotency_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "collab_automerge_chunks_layout" ON "collab_automerge_chunks" USING btree ("org_id","layout_document_id");--> statement-breakpoint
CREATE INDEX "state_machine_instances_org_type_idx" ON "state_machine_instances" USING btree ("org_id","state_machine");--> statement-breakpoint
CREATE INDEX "state_machine_instances_org_idx" ON "state_machine_instances" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "state_machine_instances_org_type_state_created_idx" ON "state_machine_instances" USING btree ("org_id","state_machine","current_state","created_at","id");--> statement-breakpoint
CREATE INDEX "state_machine_transitions_instance_idx" ON "state_machine_transitions" USING btree ("instance_id");--> statement-breakpoint
CREATE INDEX "state_machine_transitions_unpublished_idx" ON "state_machine_transitions" USING btree ("id") WHERE "state_machine_transitions"."published_at" is null and "state_machine_transitions"."success" = 'true';--> statement-breakpoint
CREATE UNIQUE INDEX "state_machine_versions_org_type_version" ON "state_machine_versions" USING btree ("org_id","type","version");--> statement-breakpoint
CREATE UNIQUE INDEX "state_machines_org_type" ON "state_machines" USING btree ("org_id","type");--> statement-breakpoint
CREATE UNIQUE INDEX "release_artifacts_release_kind" ON "release_artifacts" USING btree ("release_id","kind");--> statement-breakpoint
CREATE UNIQUE INDEX "release_channels_org_channel" ON "release_channels" USING btree ("org_id","channel");--> statement-breakpoint
CREATE UNIQUE INDEX "release_environments_org_name" ON "release_environments" USING btree ("org_id","name");--> statement-breakpoint
CREATE INDEX "releases_org_state" ON "releases" USING btree ("org_id","state");--> statement-breakpoint
CREATE INDEX "releases_org_created" ON "releases" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "release_attestations_org_sequence_uq" ON "release_attestations" USING btree ("org_id","sequence");--> statement-breakpoint
CREATE UNIQUE INDEX "release_attestations_one_build_uq" ON "release_attestations" USING btree ("org_id","release_id") WHERE "release_attestations"."kind" = 'build';--> statement-breakpoint
CREATE INDEX "release_attestations_org_release_idx" ON "release_attestations" USING btree ("org_id","release_id");--> statement-breakpoint
CREATE INDEX "release_attestations_org_created_idx" ON "release_attestations" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "tenant_provisioning_idempotency_uq" ON "tenant_provisioning" USING btree ("idempotency_key");--> statement-breakpoint
CREATE INDEX "signup_rate_limits_expires_idx" ON "signup_rate_limits" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "tenant_signups_email_live_uq" ON "tenant_signups" USING btree ("email") WHERE (status in ('pending_email', 'verified', 'provisioning', 'ready') or org_id is not null);--> statement-breakpoint
CREATE UNIQUE INDEX "tenant_signups_slug_live_uq" ON "tenant_signups" USING btree ("slug") WHERE (status in ('pending_email', 'verified', 'provisioning', 'ready') or org_id is not null);--> statement-breakpoint
CREATE UNIQUE INDEX "tenant_signups_verification_token_uq" ON "tenant_signups" USING btree ("verification_token_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "tenant_signups_status_token_uq" ON "tenant_signups" USING btree ("status_token_hash");--> statement-breakpoint
CREATE INDEX "tenant_signups_status_idx" ON "tenant_signups" USING btree ("status");--> statement-breakpoint
CREATE INDEX "tenant_signups_org_idx" ON "tenant_signups" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "schedule_runs_definition_started_idx" ON "schedule_runs" USING btree ("definition","started_at");--> statement-breakpoint
CREATE INDEX "schedule_runs_started_idx" ON "schedule_runs" USING btree ("started_at" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "schedule_runs_schedule_started_idx" ON "schedule_runs" USING btree ("schedule_id","started_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "schedules_definition_idx" ON "schedules" USING btree ("definition");--> statement-breakpoint
CREATE UNIQUE INDEX "tenant_directory_slug_uq" ON "tenant_directory" USING btree ("slug");--> statement-breakpoint
CREATE INDEX "tenant_directory_status_idx" ON "tenant_directory" USING btree ("status");--> statement-breakpoint
CREATE INDEX "flag_evals_flag_time" ON "flag_evaluations" USING btree ("flag_id","evaluated_at");--> statement-breakpoint
CREATE INDEX "flag_evals_subject_time" ON "flag_evaluations" USING btree ("org_id","subject_kind","evaluated_at");--> statement-breakpoint
CREATE INDEX "flag_evals_evaluated_at" ON "flag_evaluations" USING btree ("evaluated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "flags_tenant_key" ON "flags" USING btree ("org_id","key");--> statement-breakpoint
CREATE INDEX "flags_tenant_status" ON "flags" USING btree ("org_id","status");--> statement-breakpoint
CREATE INDEX "flags_tenant_schema" ON "flags" USING btree ("org_id","schema_id");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_approvals_task_tool" ON "agent_approvals" USING btree ("task_id","tool");--> statement-breakpoint
CREATE INDEX "agent_approvals_org_created" ON "agent_approvals" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE INDEX "agent_drafts_org_created" ON "agent_drafts" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE INDEX "agent_drafts_org_status" ON "agent_drafts" USING btree ("org_id","status");--> statement-breakpoint
CREATE INDEX "agent_drafts_task" ON "agent_drafts" USING btree ("org_id","task_id");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_kill_switches_tenant" ON "agent_kill_switches" USING btree ("org_id") WHERE "agent_kill_switches"."scope" = 'tenant';--> statement-breakpoint
CREATE UNIQUE INDEX "agent_kill_switches_agent" ON "agent_kill_switches" USING btree ("org_id","agent_id") WHERE "agent_kill_switches"."scope" = 'agent';--> statement-breakpoint
CREATE INDEX "agent_kill_switches_org" ON "agent_kill_switches" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "agent_tasks_tenant_status" ON "agent_tasks" USING btree ("org_id","status");--> statement-breakpoint
CREATE INDEX "agent_tasks_status_heartbeat" ON "agent_tasks" USING btree ("status","heartbeat_at");--> statement-breakpoint
CREATE INDEX "agent_tasks_tenant_type" ON "agent_tasks" USING btree ("org_id","type");--> statement-breakpoint
CREATE INDEX "agent_tasks_org_created" ON "agent_tasks" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE INDEX "agent_token_grants_org" ON "agent_token_grants" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "agent_token_grants_expires" ON "agent_token_grants" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "registered_agents_org_slug" ON "registered_agents" USING btree ("org_id","slug");--> statement-breakpoint
CREATE UNIQUE INDEX "registered_agents_org_zitadel_user" ON "registered_agents" USING btree ("org_id","zitadel_agent_user_id") WHERE "registered_agents"."zitadel_agent_user_id" is not null;--> statement-breakpoint
CREATE INDEX "ai_generations_org_created_idx" ON "ai_generations" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "audience_receipts_tenant_activity" ON "audience_activity_receipts" USING btree ("org_id","activity_id");--> statement-breakpoint
CREATE INDEX "audience_receipts_pending" ON "audience_activity_receipts" USING btree ("org_id","status","created_at");--> statement-breakpoint
CREATE INDEX "audience_assignment_history_subject" ON "audience_assignment_history" USING btree ("org_id","user_id","audience_key","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "audience_assignment_history_event" ON "audience_assignment_history" USING btree ("org_id","activity_id","audience_key");--> statement-breakpoint
CREATE UNIQUE INDEX "audience_assignments_tenant_member" ON "audience_assignments" USING btree ("org_id","user_id","audience_key");--> statement-breakpoint
CREATE INDEX "audience_assignments_active_lookup" ON "audience_assignments" USING btree ("org_id","user_id","revoked_at","expires_at");--> statement-breakpoint
CREATE INDEX "audience_audit_tenant_history" ON "audience_audit_log" USING btree ("org_id","audience_key","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "audience_type_versions_tenant_key_version" ON "audience_type_versions" USING btree ("org_id","audience_key","version");--> statement-breakpoint
CREATE INDEX "audience_type_versions_active" ON "audience_type_versions" USING btree ("org_id","activity_type","status");--> statement-breakpoint
CREATE UNIQUE INDEX "audience_definitions_tenant_key" ON "audience_definitions" USING btree ("org_id","key");--> statement-breakpoint
CREATE INDEX "audience_definitions_tenant_status" ON "audience_definitions" USING btree ("org_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "audience_bindings_tenant_key_version" ON "audience_experience_bindings" USING btree ("org_id","audience_key","version");--> statement-breakpoint
CREATE INDEX "audience_bindings_tenant_lookup" ON "audience_experience_bindings" USING btree ("org_id","audience_key","status");--> statement-breakpoint
CREATE UNIQUE INDEX "audience_decisions_tenant_id" ON "audience_experience_decisions" USING btree ("org_id","decision_id");--> statement-breakpoint
CREATE INDEX "audience_decisions_subject_window" ON "audience_experience_decisions" USING btree ("org_id","verified_user_id","goal_event","rendered_at","expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "audience_experience_outcomes_tenant_activity" ON "audience_experience_outcomes" USING btree ("org_id","activity_id");--> statement-breakpoint
CREATE INDEX "audience_experience_outcomes_decision" ON "audience_experience_outcomes" USING btree ("org_id","decision_id","expires_at");--> statement-breakpoint
CREATE INDEX "comms_broadcasts_org_created_idx" ON "comms_broadcasts" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE INDEX "comms_broadcasts_status_idx" ON "comms_broadcasts" USING btree ("status");--> statement-breakpoint
CREATE INDEX "comms_consents_contact_purpose_idx" ON "comms_consents" USING btree ("contact_id","purpose","recorded_at");--> statement-breakpoint
CREATE INDEX "comms_consents_org_purpose_state_idx" ON "comms_consents" USING btree ("org_id","purpose","state");--> statement-breakpoint
CREATE INDEX "comms_contact_events_contact_created_idx" ON "comms_contact_events" USING btree ("contact_id","created_at");--> statement-breakpoint
CREATE INDEX "comms_contact_events_org_created_idx" ON "comms_contact_events" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "comms_contacts_org_user_idx" ON "comms_contacts" USING btree ("org_id","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "comms_contacts_org_email_idx" ON "comms_contacts" USING btree ("org_id","email");--> statement-breakpoint
CREATE UNIQUE INDEX "comms_contacts_org_phone_idx" ON "comms_contacts" USING btree ("org_id","phone");--> statement-breakpoint
CREATE INDEX "comms_contacts_org_created_idx" ON "comms_contacts" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE INDEX "comms_deliveries_org_id_idx" ON "comms_deliveries" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "comms_deliveries_user_id_idx" ON "comms_deliveries" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "comms_deliveries_status_idx" ON "comms_deliveries" USING btree ("status");--> statement-breakpoint
CREATE INDEX "comms_deliveries_created_at_idx" ON "comms_deliveries" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "comms_deliveries_contact_id_idx" ON "comms_deliveries" USING btree ("contact_id");--> statement-breakpoint
CREATE UNIQUE INDEX "comms_deliveries_org_idempotency_idx" ON "comms_deliveries" USING btree ("org_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "comms_deliveries_unqueued_idx" ON "comms_deliveries" USING btree ("created_at") WHERE "comms_deliveries"."queued_at" is null;--> statement-breakpoint
CREATE INDEX "comms_delivery_events_delivery_id_idx" ON "comms_delivery_events" USING btree ("delivery_id");--> statement-breakpoint
CREATE INDEX "comms_delivery_events_org_id_idx" ON "comms_delivery_events" USING btree ("org_id");--> statement-breakpoint
CREATE UNIQUE INDEX "comms_delivery_events_provider_event_id_idx" ON "comms_delivery_events" USING btree ("provider_event_id");--> statement-breakpoint
CREATE UNIQUE INDEX "comms_device_tokens_org_token_idx" ON "comms_device_tokens" USING btree ("org_id","token");--> statement-breakpoint
CREATE INDEX "comms_device_tokens_org_user_idx" ON "comms_device_tokens" USING btree ("org_id","user_id");--> statement-breakpoint
CREATE INDEX "comms_digest_buffer_due_idx" ON "comms_digest_buffer" USING btree ("flushed_at","due_at");--> statement-breakpoint
CREATE INDEX "comms_digest_buffer_org_user_idx" ON "comms_digest_buffer" USING btree ("org_id","user_id");--> statement-breakpoint
CREATE INDEX "comms_inbox_org_user_idx" ON "comms_inbox_items" USING btree ("org_id","user_id");--> statement-breakpoint
CREATE INDEX "comms_inbox_read_at_idx" ON "comms_inbox_items" USING btree ("read_at");--> statement-breakpoint
CREATE INDEX "comms_inbox_created_at_idx" ON "comms_inbox_items" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "comms_scheduled_due_idx" ON "comms_scheduled" USING btree ("deliver_at");--> statement-breakpoint
CREATE INDEX "comms_scheduled_org_cancel_idx" ON "comms_scheduled" USING btree ("org_id","cancellation_key");--> statement-breakpoint
CREATE INDEX "comms_scheduled_org_created_idx" ON "comms_scheduled" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "comms_suppressions_org_channel_address_idx" ON "comms_suppressions" USING btree ("org_id","channel","address");--> statement-breakpoint
CREATE INDEX "comms_suppressions_org_channel_created_idx" ON "comms_suppressions" USING btree ("org_id","channel","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "comms_test_allowlist_org_channel_address_idx" ON "comms_test_allowlist" USING btree ("org_id","channel","address");--> statement-breakpoint
CREATE UNIQUE INDEX "notification_preferences_org_user_idx" ON "notification_preferences" USING btree ("org_id","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "capability_idempotency_org_capability_key_idx" ON "capability_idempotency" USING btree ("org_id","capability","idempotency_key");--> statement-breakpoint
CREATE INDEX "capability_idempotency_expires_at_idx" ON "capability_idempotency" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "preview_comments_org_page_idx" ON "preview_comments" USING btree ("org_id","page_key","created_at");--> statement-breakpoint
CREATE INDEX "preview_comments_org_snapshot_idx" ON "preview_comments" USING btree ("org_id","snapshot_id","created_at");--> statement-breakpoint
CREATE INDEX "preview_comments_org_element_idx" ON "preview_comments" USING btree ("org_id","snapshot_id","element_id");--> statement-breakpoint
CREATE UNIQUE INDEX "provider_event_receipts_connection_key_idx" ON "provider_event_receipts" USING btree ("connection_id","event_key");--> statement-breakpoint
CREATE INDEX "provider_event_receipts_org_status_idx" ON "provider_event_receipts" USING btree ("org_id","status");--> statement-breakpoint
CREATE INDEX "provider_event_receipts_created_at_idx" ON "provider_event_receipts" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "webhook_outbound_subscription_event_idx" ON "webhook_outbound_deliveries" USING btree ("subscription_id","event_id");--> statement-breakpoint
CREATE INDEX "webhook_outbound_org_id_idx" ON "webhook_outbound_deliveries" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "webhook_outbound_subscription_idx" ON "webhook_outbound_deliveries" USING btree ("subscription_id");--> statement-breakpoint
CREATE INDEX "webhook_outbound_status_idx" ON "webhook_outbound_deliveries" USING btree ("status");--> statement-breakpoint
CREATE INDEX "webhook_subscriptions_org_id_idx" ON "webhook_subscriptions" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "webhook_subscriptions_enabled_idx" ON "webhook_subscriptions" USING btree ("enabled");--> statement-breakpoint
CREATE UNIQUE INDEX "form_submissions_client_key" ON "form_submissions" USING btree ("org_id","form_id","client_key") WHERE "form_submissions"."client_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "form_submissions_form_time" ON "form_submissions" USING btree ("org_id","form_id","created_at");--> statement-breakpoint
CREATE INDEX "form_submissions_org_time" ON "form_submissions" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE INDEX "form_submissions_retention" ON "form_submissions" USING btree ("retention_until");--> statement-breakpoint
CREATE INDEX "form_submissions_checkout" ON "form_submissions" USING btree ("org_id","payment_checkout_id");--> statement-breakpoint
CREATE INDEX "form_submissions_form_status_time" ON "form_submissions" USING btree ("org_id","form_id","status","created_at");--> statement-breakpoint
CREATE INDEX "form_submissions_tags" ON "form_submissions" USING gin ("tags");--> statement-breakpoint
CREATE INDEX "form_submissions_search_text_trgm" ON "form_submissions" USING gin ("search_text" gin_trgm_ops);--> statement-breakpoint
CREATE UNIQUE INDEX "form_upload_tickets_object_key" ON "form_upload_tickets" USING btree ("object_key");--> statement-breakpoint
CREATE INDEX "form_upload_tickets_org_form" ON "form_upload_tickets" USING btree ("org_id","form_id","created_at");--> statement-breakpoint
CREATE INDEX "form_upload_tickets_expiry" ON "form_upload_tickets" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "form_upload_tickets_asset" ON "form_upload_tickets" USING btree ("org_id","asset_id");--> statement-breakpoint
CREATE INDEX "report_export_downloads_export" ON "report_export_downloads" USING btree ("export_id","created_at");--> statement-breakpoint
CREATE INDEX "report_exports_org_created" ON "report_exports" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "report_exports_org_idempotency" ON "report_exports" USING btree ("org_id","idempotency_key") WHERE "report_exports"."idempotency_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "workflow_documents_org_name_version" ON "workflow_documents" USING btree ("org_id","name","version");--> statement-breakpoint
CREATE INDEX "workflow_documents_org_name_status" ON "workflow_documents" USING btree ("org_id","name","status");--> statement-breakpoint
CREATE UNIQUE INDEX "workflow_run_events_run_seq" ON "workflow_run_events" USING btree ("run_id","seq");--> statement-breakpoint
CREATE INDEX "workflow_run_events_run" ON "workflow_run_events" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "workflow_runs_org_status" ON "workflow_runs" USING btree ("org_id","status");--> statement-breakpoint
CREATE INDEX "workflow_runs_due" ON "workflow_runs" USING btree ("status","next_step_at");--> statement-breakpoint
CREATE INDEX "workflow_runs_lease" ON "workflow_runs" USING btree ("status","lease_expires_at");--> statement-breakpoint
CREATE INDEX "workflow_runs_parent" ON "workflow_runs" USING btree ("parent_run_id");