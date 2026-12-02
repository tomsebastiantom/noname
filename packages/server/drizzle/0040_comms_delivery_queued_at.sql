-- SRV-CM-03: the delivery row is durable, the queue add was not.
-- Recording when the add succeeded makes the gap observable so a relay can re-enqueue a delivery whose add was lost.
ALTER TABLE "comms_deliveries" ADD COLUMN IF NOT EXISTS "queued_at" timestamp;

-- The relay reads unmarked deliveries older than a settle window, oldest first; a partial index keeps that scan off the whole table.
CREATE INDEX IF NOT EXISTS "comms_deliveries_unqueued_idx" ON "comms_deliveries" ("created_at") WHERE "queued_at" IS NULL;
