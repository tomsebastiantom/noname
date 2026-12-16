ALTER TABLE "workflow_documents" ADD COLUMN "source_state_machine" text;--> statement-breakpoint
ALTER TABLE "workflow_documents" ADD COLUMN "source_state_machine_version" integer;--> statement-breakpoint
ALTER TABLE "workflow_documents" ADD COLUMN "source_event" text;--> statement-breakpoint
CREATE INDEX "workflow_documents_org_source" ON "workflow_documents" USING btree ("org_id","source_state_machine","source_state_machine_version");