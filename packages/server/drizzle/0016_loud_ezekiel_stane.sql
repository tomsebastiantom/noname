ALTER TABLE "evidence_audit_events" ADD COLUMN "sequence" integer;--> statement-breakpoint
ALTER TABLE "evidence_audit_events" ADD COLUMN "prev_hash" text;--> statement-breakpoint
ALTER TABLE "evidence_audit_events" ADD COLUMN "hash" text;--> statement-breakpoint
CREATE INDEX "evidence_audit_org_sequence_idx" ON "evidence_audit_events" USING btree ("org_id","sequence");