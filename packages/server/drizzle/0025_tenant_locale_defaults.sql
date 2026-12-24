-- Explicit site defaults carried through signup and provisioning.
-- Nullable for in-flight / pre-existing rows: no backfill (pre-production recreate + seed), and the
-- signup/provisioning flows fail closed rather than inventing `en-US` when a legacy row has none.
ALTER TABLE "tenant_provisioning" ADD COLUMN "default_locale" text;--> statement-breakpoint
ALTER TABLE "tenant_signups" ADD COLUMN "default_locale" text;
