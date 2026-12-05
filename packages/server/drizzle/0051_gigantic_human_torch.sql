CREATE TYPE "public"."agent_draft_kind" AS ENUM('layout', 'content', 'machine', 'audience', 'template');--> statement-breakpoint
CREATE TYPE "public"."agent_draft_status" AS ENUM('draft', 'approved', 'applied', 'rejected');--> statement-breakpoint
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
CREATE INDEX "agent_drafts_org_created" ON "agent_drafts" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE INDEX "agent_drafts_org_status" ON "agent_drafts" USING btree ("org_id","status");--> statement-breakpoint
CREATE INDEX "agent_drafts_task" ON "agent_drafts" USING btree ("task_id");