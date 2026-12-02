-- SRV-CM-03: the delivery row is durable, the queue add was not.
-- Recording when the add succeeded makes the gap observable, so a relay can re-enqueue a delivery whose add was lost.
ALTER TABLE "comms_deliveries" ADD COLUMN IF NOT EXISTS "queued_at" timestamp;

-- Backfill: every row that exists before this migration had its add performed by the code that inserted it (deliveries are only created immediately before the
-- enqueue). Leaving them null would make the relay treat 10 historical deliveries as "add may be lost" and send them again.
UPDATE "comms_deliveries" SET "queued_at" = "created_at" WHERE "queued_at" IS NULL;

-- The relay reads unmarked deliveries older than a settle window, oldest first; a partial index keeps that scan off the whole table.
CREATE INDEX IF NOT EXISTS "comms_deliveries_unqueued_idx" ON "comms_deliveries" ("created_at") WHERE "queued_at" IS NULL;
