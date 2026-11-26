CREATE TABLE "workflow_definitions" (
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
	"step_count" integer DEFAULT 0 NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"error" text
);
--> statement-breakpoint
CREATE UNIQUE INDEX "workflow_definitions_org_name_version" ON "workflow_definitions" USING btree ("org_id","name","version");--> statement-breakpoint
CREATE INDEX "workflow_definitions_org_name_status" ON "workflow_definitions" USING btree ("org_id","name","status");--> statement-breakpoint
CREATE UNIQUE INDEX "workflow_run_events_run_seq" ON "workflow_run_events" USING btree ("run_id","seq");--> statement-breakpoint
CREATE INDEX "workflow_run_events_run" ON "workflow_run_events" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "workflow_runs_org_status" ON "workflow_runs" USING btree ("org_id","status");--> statement-breakpoint
CREATE INDEX "workflow_runs_due" ON "workflow_runs" USING btree ("status","next_step_at");