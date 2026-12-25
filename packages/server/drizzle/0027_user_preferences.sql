CREATE TABLE "user_preferences" (
	"user_id" text PRIMARY KEY NOT NULL,
	"display_locale" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_preferences_display_locale_check" CHECK ("user_preferences"."display_locale" IS NULL OR length(trim("user_preferences"."display_locale")) > 0)
);
--> statement-breakpoint
DROP TABLE "admin_user_preferences" CASCADE;