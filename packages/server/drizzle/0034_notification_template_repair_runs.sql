CREATE TABLE "notification_template_repair_results" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"org_id" text NOT NULL,
	"slug" text NOT NULL,
	"ok" boolean NOT NULL,
	"step_recorded" boolean DEFAULT false NOT NULL,
	"report" jsonb,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notification_template_repair_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"state" text DEFAULT 'queued' NOT NULL,
	"actor_id" text NOT NULL,
	"cursor" text,
	"processed" integer DEFAULT 0 NOT NULL,
	"examined" integer DEFAULT 0 NOT NULL,
	"ensured" integer DEFAULT 0 NOT NULL,
	"failed" integer DEFAULT 0 NOT NULL,
	"no_record" integer DEFAULT 0 NOT NULL,
	"skipped" integer DEFAULT 0 NOT NULL,
	"active_slot" text DEFAULT 'notification-template-repair' NOT NULL,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "notification_template_repair_results" ADD CONSTRAINT "notification_template_repair_results_run_id_notification_template_repair_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."notification_template_repair_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "notification_template_repair_results_run_org_uq" ON "notification_template_repair_results" USING btree ("run_id","org_id");--> statement-breakpoint
CREATE INDEX "notification_template_repair_results_run_failed_idx" ON "notification_template_repair_results" USING btree ("run_id","ok","id");--> statement-breakpoint
CREATE UNIQUE INDEX "notification_template_repair_runs_active_uq" ON "notification_template_repair_runs" USING btree ("active_slot") WHERE "notification_template_repair_runs"."state" IN ('queued', 'running');--> statement-breakpoint
CREATE INDEX "notification_template_repair_runs_created_idx" ON "notification_template_repair_runs" USING btree ("created_at","id");