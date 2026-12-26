-- Lifecycle-attempt and event-time audit indexes are intentionally NOT built inside this Drizzle transaction.
-- `evidence_audit_events` is a hot table and a non-concurrent CREATE INDEX would hold a write lock for the full build.
-- The concurrent DDL lives in drizzle/concurrent/0028_lifecycle_attempts_audit_order.sql and is applied outside a
-- transaction by src/migrate.ts (the package's db:migrate script and the deploy migrate Job). This journal entry keeps
-- the schema snapshot/next db:generate in sync; the concurrent runner is idempotent.
CREATE TABLE "auth_lifecycle_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"action" text NOT NULL,
	"target_user_id" text NOT NULL,
	"actor_id" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"status" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"metadata" jsonb,
	"failure_reason" text,
	"provider_applied_at" timestamp with time zone,
	"finalized_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
