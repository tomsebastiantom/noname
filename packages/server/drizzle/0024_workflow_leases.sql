ALTER TABLE "workflow_runs" ADD COLUMN "lease_token" text;--> statement-breakpoint
ALTER TABLE "workflow_runs" ADD COLUMN "lease_expires_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "workflow_runs_lease" ON "workflow_runs" USING btree ("status","lease_expires_at");