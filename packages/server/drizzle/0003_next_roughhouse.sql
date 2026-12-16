CREATE TABLE "workflows" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"name" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"source_state_machine" text,
	"source_event" text,
	CONSTRAINT "workflows_source_pair_check" CHECK (("workflows"."source_state_machine" IS NULL AND "workflows"."source_event" IS NULL) OR ("workflows"."source_state_machine" IS NOT NULL AND "workflows"."source_event" IS NOT NULL))
);
--> statement-breakpoint
DROP INDEX "workflow_documents_org_name_version";--> statement-breakpoint
DROP INDEX "workflow_documents_org_name_status";--> statement-breakpoint
ALTER TABLE "workflow_documents" ADD COLUMN "workflow_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "workflow_documents" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "workflow_runs" ADD COLUMN "workflow_id" uuid NOT NULL;--> statement-breakpoint
CREATE INDEX "workflows_org" ON "workflows" USING btree ("org_id");--> statement-breakpoint
CREATE UNIQUE INDEX "workflows_org_source" ON "workflows" USING btree ("org_id","source_state_machine","source_event");--> statement-breakpoint
CREATE UNIQUE INDEX "workflow_documents_workflow_version" ON "workflow_documents" USING btree ("workflow_id","version");--> statement-breakpoint
CREATE INDEX "workflow_documents_org_workflow_status" ON "workflow_documents" USING btree ("org_id","workflow_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "workflow_documents_one_draft" ON "workflow_documents" USING btree ("workflow_id") WHERE "workflow_documents"."status" = 'draft';--> statement-breakpoint
CREATE INDEX "workflow_runs_org_workflow" ON "workflow_runs" USING btree ("org_id","workflow_id");