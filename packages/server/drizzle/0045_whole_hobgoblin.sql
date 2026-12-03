CREATE TYPE "public"."agent_approval_decision" AS ENUM('approved', 'rejected');--> statement-breakpoint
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
CREATE UNIQUE INDEX "agent_approvals_task_tool" ON "agent_approvals" USING btree ("task_id","tool");--> statement-breakpoint
CREATE INDEX "agent_approvals_org_created" ON "agent_approvals" USING btree ("org_id","created_at");