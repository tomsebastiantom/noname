ALTER TABLE "agent_tasks" ADD COLUMN "heartbeat_at" timestamp;--> statement-breakpoint
CREATE INDEX "agent_tasks_status_heartbeat" ON "agent_tasks" USING btree ("status","heartbeat_at");--> statement-breakpoint
-- Backfill: rows that predate the column get a heartbeat from their last update, so a task abandoned before this migration is reclaimable rather than immortal.
UPDATE "agent_tasks" SET "heartbeat_at" = "updated_at" WHERE "status" = 'running';
