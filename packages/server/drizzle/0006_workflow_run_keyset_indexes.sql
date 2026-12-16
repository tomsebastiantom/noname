-- Keyset run history (`GET /api/workflows/runs`): one total order `started_at DESC, id DESC`
-- with optional workflow_id/status filters. Each composite index serves its equality filters and
-- the order; the old two-column indexes are their prefixes and are replaced.
DROP INDEX "workflow_runs_org_status";--> statement-breakpoint
DROP INDEX "workflow_runs_org_workflow";--> statement-breakpoint
CREATE INDEX "workflow_runs_org_started" ON "workflow_runs" USING btree ("org_id","started_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "workflow_runs_org_workflow_started" ON "workflow_runs" USING btree ("org_id","workflow_id","started_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "workflow_runs_org_status_started" ON "workflow_runs" USING btree ("org_id","status","started_at" DESC NULLS LAST,"id" DESC NULLS LAST);
