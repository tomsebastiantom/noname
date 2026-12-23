CREATE TABLE "llm_credentials" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider_id" uuid NOT NULL,
	"scope" text NOT NULL,
	"org_id" text,
	"label" text NOT NULL,
	"vault_path" text NOT NULL,
	"vault_key" text DEFAULT 'apiKey' NOT NULL,
	"funding" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"trial" boolean DEFAULT false NOT NULL,
	"expires_at" timestamp with time zone,
	"model_allowlist" jsonb,
	"default_model" jsonb,
	"limits" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"governance" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"last4" text,
	"created_by" text,
	"updated_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "llm_credentials_scope_check" CHECK (("llm_credentials"."scope" = 'platform' AND "llm_credentials"."org_id" IS NULL) OR ("llm_credentials"."scope" = 'org' AND "llm_credentials"."org_id" IS NOT NULL)),
	CONSTRAINT "llm_credentials_funding_check" CHECK ("llm_credentials"."funding" IN ('platform', 'tenant')),
	CONSTRAINT "llm_credentials_status_check" CHECK ("llm_credentials"."status" IN ('active', 'disabled', 'revoked'))
);
--> statement-breakpoint
CREATE TABLE "llm_models" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider_id" uuid NOT NULL,
	"model_id" text NOT NULL,
	"display_name" text,
	"source" text DEFAULT 'fetched' NOT NULL,
	"available" boolean DEFAULT true NOT NULL,
	"last_seen_at" timestamp with time zone,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "llm_models_source_check" CHECK ("llm_models"."source" IN ('fetched', 'manual'))
);
--> statement-breakpoint
CREATE TABLE "llm_providers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scope" text NOT NULL,
	"org_id" text,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"base_url" text,
	"status" text DEFAULT 'active' NOT NULL,
	"capabilities" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "llm_providers_scope_check" CHECK (("llm_providers"."scope" = 'platform' AND "llm_providers"."org_id" IS NULL) OR ("llm_providers"."scope" = 'org' AND "llm_providers"."org_id" IS NOT NULL)),
	CONSTRAINT "llm_providers_kind_check" CHECK ("llm_providers"."kind" IN ('openai_compatible', 'anthropic')),
	CONSTRAINT "llm_providers_status_check" CHECK ("llm_providers"."status" IN ('active', 'disabled'))
);
--> statement-breakpoint
CREATE TABLE "llm_usage" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"user_id" text,
	"agent_type" text,
	"run_id" text,
	"task_id" text,
	"credential_id" uuid,
	"provider_id" uuid,
	"funding" text NOT NULL,
	"model" text NOT NULL,
	"tokens_in" integer DEFAULT 0 NOT NULL,
	"tokens_out" integer DEFAULT 0 NOT NULL,
	"tokens_total" integer DEFAULT 0 NOT NULL,
	"period" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "llm_usage_funding_check" CHECK ("llm_usage"."funding" IN ('platform', 'tenant')),
	CONSTRAINT "llm_usage_tokens_check" CHECK ("llm_usage"."tokens_in" >= 0 AND "llm_usage"."tokens_out" >= 0 AND "llm_usage"."tokens_total" >= 0),
	CONSTRAINT "llm_usage_period_check" CHECK ("llm_usage"."period" ~ '^[0-9]{4}-[0-9]{2}$')
);
--> statement-breakpoint
CREATE TABLE "org_member_policy" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"user_id" text NOT NULL,
	"limits" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"allowed_models" jsonb,
	"default_model" jsonb,
	"default_credential_id" uuid,
	"updated_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "org_policy" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"default_model" jsonb,
	"allowed_models" jsonb,
	"limits" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"default_credential_id" uuid,
	"default_credential_per_provider" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"user_defaults" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"agent_type_overrides" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"channel_overrides" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"allow_platform_fallback" boolean DEFAULT false NOT NULL,
	"alert_thresholds" jsonb,
	"updated_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "platform_org_policy" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"funding_override" text,
	"default_model" jsonb,
	"allowed_models" jsonb,
	"allowed_providers" jsonb,
	"limits" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"user_limits" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"credential_ids" jsonb,
	"trial_end" timestamp with time zone,
	"reason" text,
	"expires_at" timestamp with time zone,
	"alert_thresholds" jsonb,
	"updated_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "platform_org_policy_funding_check" CHECK ("platform_org_policy"."funding_override" IS NULL OR "platform_org_policy"."funding_override" IN ('platform', 'tenant'))
);
--> statement-breakpoint
CREATE TABLE "platform_policy" (
	"id" text PRIMARY KEY DEFAULT 'default' NOT NULL,
	"default_model" jsonb,
	"default_credential_id" uuid,
	"allowed_models" jsonb,
	"allowed_providers" jsonb,
	"limit_defaults" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"hard_caps" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"user_defaults" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"alert_thresholds" jsonb,
	"updated_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "platform_policy_singleton_check" CHECK ("platform_policy"."id" = 'default')
);
--> statement-breakpoint
ALTER TABLE "agent_tasks" ADD COLUMN "provider_id" uuid;--> statement-breakpoint
ALTER TABLE "agent_tasks" ADD COLUMN "credential_id" uuid;--> statement-breakpoint
ALTER TABLE "agent_tasks" ADD COLUMN "funding" text;--> statement-breakpoint
ALTER TABLE "llm_credentials" ADD CONSTRAINT "llm_credentials_provider_id_llm_providers_id_fk" FOREIGN KEY ("provider_id") REFERENCES "public"."llm_providers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "llm_models" ADD CONSTRAINT "llm_models_provider_id_llm_providers_id_fk" FOREIGN KEY ("provider_id") REFERENCES "public"."llm_providers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "llm_credentials_vault_path_unique" ON "llm_credentials" USING btree ("vault_path");--> statement-breakpoint
CREATE INDEX "llm_credentials_scope_org_idx" ON "llm_credentials" USING btree ("scope","org_id");--> statement-breakpoint
CREATE INDEX "llm_credentials_provider_idx" ON "llm_credentials" USING btree ("provider_id");--> statement-breakpoint
CREATE INDEX "llm_credentials_org_funding_status_idx" ON "llm_credentials" USING btree ("org_id","funding","status");--> statement-breakpoint
CREATE UNIQUE INDEX "llm_models_provider_model_unique" ON "llm_models" USING btree ("provider_id","model_id");--> statement-breakpoint
CREATE INDEX "llm_models_provider_available_idx" ON "llm_models" USING btree ("provider_id","available");--> statement-breakpoint
CREATE INDEX "llm_providers_scope_org_idx" ON "llm_providers" USING btree ("scope","org_id");--> statement-breakpoint
CREATE UNIQUE INDEX "llm_providers_platform_name_unique" ON "llm_providers" USING btree ("name") WHERE "llm_providers"."org_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "llm_providers_org_name_unique" ON "llm_providers" USING btree ("org_id","name") WHERE "llm_providers"."org_id" is not null;--> statement-breakpoint
CREATE INDEX "llm_usage_org_period_idx" ON "llm_usage" USING btree ("org_id","period");--> statement-breakpoint
CREATE INDEX "llm_usage_org_credential_period_idx" ON "llm_usage" USING btree ("org_id","credential_id","period");--> statement-breakpoint
CREATE INDEX "llm_usage_credential_period_idx" ON "llm_usage" USING btree ("credential_id","period");--> statement-breakpoint
CREATE INDEX "llm_usage_org_user_period_idx" ON "llm_usage" USING btree ("org_id","user_id","period");--> statement-breakpoint
CREATE INDEX "llm_usage_org_funding_period_idx" ON "llm_usage" USING btree ("org_id","funding","period");--> statement-breakpoint
CREATE INDEX "llm_usage_org_model_period_idx" ON "llm_usage" USING btree ("org_id","model","period");--> statement-breakpoint
CREATE INDEX "llm_usage_org_provider_period_idx" ON "llm_usage" USING btree ("org_id","provider_id","period");--> statement-breakpoint
CREATE INDEX "llm_usage_run_idx" ON "llm_usage" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "llm_usage_task_idx" ON "llm_usage" USING btree ("task_id");--> statement-breakpoint
CREATE INDEX "llm_usage_org_created_idx" ON "llm_usage" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "org_member_policy_org_user_unique" ON "org_member_policy" USING btree ("org_id","user_id");--> statement-breakpoint
CREATE INDEX "org_member_policy_org_idx" ON "org_member_policy" USING btree ("org_id");--> statement-breakpoint
CREATE UNIQUE INDEX "org_policy_org_unique" ON "org_policy" USING btree ("org_id");--> statement-breakpoint
CREATE UNIQUE INDEX "platform_org_policy_org_unique" ON "platform_org_policy" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "platform_org_policy_expires_idx" ON "platform_org_policy" USING btree ("expires_at");--> statement-breakpoint
ALTER TABLE "agent_tasks" ADD CONSTRAINT "agent_tasks_funding_check" CHECK ("agent_tasks"."funding" IS NULL OR "agent_tasks"."funding" IN ('platform', 'tenant'));