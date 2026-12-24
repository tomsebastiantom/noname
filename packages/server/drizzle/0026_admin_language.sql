CREATE TABLE "admin_language_packs" (
	"locale" text PRIMARY KEY NOT NULL,
	"pack" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text
);
--> statement-breakpoint
CREATE TABLE "admin_user_preferences" (
	"user_id" text PRIMARY KEY NOT NULL,
	"preferred_admin_locale" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "admin_user_preferences_locale_check" CHECK ("admin_user_preferences"."preferred_admin_locale" IS NULL OR length(trim("admin_user_preferences"."preferred_admin_locale")) > 0)
);
--> statement-breakpoint
CREATE TABLE "platform_admin_settings" (
	"id" text PRIMARY KEY DEFAULT 'default' NOT NULL,
	"fallback_locale" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text,
	CONSTRAINT "platform_admin_settings_singleton_check" CHECK ("platform_admin_settings"."id" = 'default'),
	CONSTRAINT "platform_admin_settings_fallback_check" CHECK ("platform_admin_settings"."fallback_locale" IS NULL OR length(trim("platform_admin_settings"."fallback_locale")) > 0)
);
