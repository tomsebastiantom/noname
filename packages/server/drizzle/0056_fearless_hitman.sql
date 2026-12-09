-- G3 self-serve signup (lane L32). Generated from `domains/tenant-registry/signup/schema.ts` by
-- `pnpm --filter @noname/server db:generate`; the plan reserved 0066-0069 but the journal ended at 0055.
--
-- `tenant_signups` is the claim: an email, a slug, a hashed single-use verification token, a hashed status token
-- for anonymous polling, and the tenant the claim became. The two PARTIAL unique indexes are the reservation —
-- `status in (...) or org_id is not null` — so a live claim cannot be duplicated, an abandoned one (expired by the
-- request path) releases both values, and a signup that failed after its org existed keeps them.
--
-- `signup_rate_limits` is a fixed-window counter keyed by `<scope>:<sha256(subject)>:<window>`: one atomic upsert,
-- no read-modify-write, and no raw IP or email ever stored.
CREATE TABLE "signup_rate_limits" (
	"key" text PRIMARY KEY NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tenant_signups" (
	"id" text PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"slug" text NOT NULL,
	"status" text DEFAULT 'pending_email' NOT NULL,
	"verification_token_hash" text,
	"verification_sent_at" timestamp with time zone,
	"verification_expires_at" timestamp with time zone,
	"verified_at" timestamp with time zone,
	"verification_consumed_at" timestamp with time zone,
	"status_token_hash" text,
	"org_id" text,
	"failure_code" text,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "signup_rate_limits_expires_idx" ON "signup_rate_limits" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "tenant_signups_email_live_uq" ON "tenant_signups" USING btree ("email") WHERE (status in ('pending_email', 'verified', 'provisioning', 'ready') or org_id is not null);--> statement-breakpoint
CREATE UNIQUE INDEX "tenant_signups_slug_live_uq" ON "tenant_signups" USING btree ("slug") WHERE (status in ('pending_email', 'verified', 'provisioning', 'ready') or org_id is not null);--> statement-breakpoint
CREATE UNIQUE INDEX "tenant_signups_verification_token_uq" ON "tenant_signups" USING btree ("verification_token_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "tenant_signups_status_token_uq" ON "tenant_signups" USING btree ("status_token_hash");--> statement-breakpoint
CREATE INDEX "tenant_signups_status_idx" ON "tenant_signups" USING btree ("status");--> statement-breakpoint
CREATE INDEX "tenant_signups_org_idx" ON "tenant_signups" USING btree ("org_id");
