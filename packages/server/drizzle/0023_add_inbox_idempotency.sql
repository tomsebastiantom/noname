ALTER TABLE "comms_inbox_items" ADD COLUMN "idempotency_key" text;--> statement-breakpoint
-- The unique index is built CONCURRENTLY by
-- drizzle/concurrent/0023_comms_inbox_idempotency.sql after the journaled migrations commit;
-- a plain CREATE UNIQUE INDEX here would hold a SHARE lock on the inbox table.
