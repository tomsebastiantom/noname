-- Non-transactional concurrent indexes for lifecycle attempts and event-time audit reads (0028).
-- Applied statement-by-statement, each in autocommit, by packages/server/src/migrate.ts after the
-- journaled Drizzle migrations. IF NOT EXISTS makes the runner safe to retry after an interrupted build.
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "auth_lifecycle_attempts_org_idempotency_idx" ON "auth_lifecycle_attempts" USING btree ("org_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "auth_lifecycle_attempts_open_target_idx" ON "auth_lifecycle_attempts" USING btree ("org_id","target_user_id","action") WHERE "auth_lifecycle_attempts"."status" IN ('pending', 'provider_applied');--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "auth_lifecycle_attempts_org_target_idx" ON "auth_lifecycle_attempts" USING btree ("org_id","target_user_id","status");--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "evidence_audit_org_occurred_id_idx" ON "evidence_audit_events" USING btree ("org_id","occurred_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "evidence_audit_org_subject_occurred_id_idx" ON "evidence_audit_events" USING btree ("org_id","subject_type","subject_id","occurred_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "evidence_audit_occurred_id_idx" ON "evidence_audit_events" USING btree ("occurred_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "evidence_audit_action_occurred_id_idx" ON "evidence_audit_events" USING btree ("action","occurred_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "evidence_audit_actor_occurred_id_idx" ON "evidence_audit_events" USING btree ("actor_type","actor_id","occurred_at" DESC NULLS LAST,"id" DESC NULLS LAST);
