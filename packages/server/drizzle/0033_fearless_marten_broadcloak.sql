ALTER TABLE "schedules" ADD COLUMN "locked_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "schedules" ADD COLUMN "locked_by" text;