ALTER TABLE "flags" ADD COLUMN "off_value" jsonb;
--> statement-breakpoint
UPDATE "flags" SET "off_value" = CASE WHEN "type" IN ('boolean', 'percentage') THEN 'false'::jsonb ELSE "default_value" END;
--> statement-breakpoint
ALTER TABLE "flags" ALTER COLUMN "off_value" SET NOT NULL;
