CREATE TABLE "agent_kill_switches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"scope" text NOT NULL,
	"agent_id" uuid,
	"enabled" boolean DEFAULT true NOT NULL,
	"reason" text,
	"actor_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent_tasks" ADD COLUMN "kill_switch" text;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_kill_switches_tenant" ON "agent_kill_switches" USING btree ("org_id") WHERE "agent_kill_switches"."scope" = 'tenant';--> statement-breakpoint
CREATE UNIQUE INDEX "agent_kill_switches_agent" ON "agent_kill_switches" USING btree ("org_id","agent_id") WHERE "agent_kill_switches"."scope" = 'agent';--> statement-breakpoint
CREATE INDEX "agent_kill_switches_org" ON "agent_kill_switches" USING btree ("org_id");