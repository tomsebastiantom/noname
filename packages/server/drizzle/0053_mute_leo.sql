DROP INDEX "agent_drafts_task";--> statement-breakpoint
ALTER TABLE "agent_drafts" ADD COLUMN "apply_claim_id" text;--> statement-breakpoint
ALTER TABLE "agent_drafts" ADD COLUMN "apply_claimed_at" timestamp;--> statement-breakpoint
ALTER TABLE "registered_agents" ADD COLUMN "agent_type" text;--> statement-breakpoint
CREATE INDEX "agent_drafts_task" ON "agent_drafts" USING btree ("org_id","task_id");--> statement-breakpoint
ALTER TABLE "agent_kill_switches" ADD CONSTRAINT "agent_kill_switches_scope_check" CHECK (("agent_kill_switches"."scope" = 'tenant' AND "agent_kill_switches"."agent_id" IS NULL) OR ("agent_kill_switches"."scope" = 'agent' AND "agent_kill_switches"."agent_id" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "agent_tasks" ADD CONSTRAINT "agent_tasks_kill_switch_check" CHECK ("agent_tasks"."kill_switch" IS NULL OR "agent_tasks"."kill_switch" IN ('tenant', 'agent'));