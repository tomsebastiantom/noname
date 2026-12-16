CREATE INDEX "evidence_audit_org_recorded_id_idx" ON "evidence_audit_events" USING btree ("org_id","recorded_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "evidence_audit_org_subject_recorded_id_idx" ON "evidence_audit_events" USING btree ("org_id","subject_type","subject_id","recorded_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "evidence_audit_recorded_id_idx" ON "evidence_audit_events" USING btree ("recorded_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "evidence_audit_action_recorded_id_idx" ON "evidence_audit_events" USING btree ("action","recorded_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "evidence_audit_actor_recorded_id_idx" ON "evidence_audit_events" USING btree ("actor_type","actor_id","recorded_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "evidence_links_org_from_created_id_idx" ON "evidence_links" USING btree ("org_id","from_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "evidence_links_org_to_created_id_idx" ON "evidence_links" USING btree ("org_id","to_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "evidence_records_org_recorded_id_idx" ON "evidence_records" USING btree ("org_id","recorded_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "evidence_records_org_type_recorded_id_idx" ON "evidence_records" USING btree ("org_id","type","recorded_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "evidence_records_org_subject_recorded_id_idx" ON "evidence_records" USING btree ("org_id","subject_type","subject_id","recorded_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "evidence_records_org_correlation_recorded_id_idx" ON "evidence_records" USING btree ("org_id","correlation_id","recorded_at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "evidence_records"."correlation_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "releases_org_created_id_idx" ON "releases" USING btree ("org_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "flag_evals_flag_time_id_idx" ON "flag_evaluations" USING btree ("flag_id","evaluated_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "flags_org_status_key_id_idx" ON "flags" USING btree ("org_id","status","key","id");--> statement-breakpoint
CREATE INDEX "agent_approvals_org_task_created_id_idx" ON "agent_approvals" USING btree ("org_id","task_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "agent_drafts_org_created_id_idx" ON "agent_drafts" USING btree ("org_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "agent_drafts_org_status_created_id_idx" ON "agent_drafts" USING btree ("org_id","status","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "agent_drafts_org_task_created_id_idx" ON "agent_drafts" USING btree ("org_id","task_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "agent_kill_switches_org_scope_created_id_idx" ON "agent_kill_switches" USING btree ("org_id","scope" DESC NULLS LAST,"created_at","id");--> statement-breakpoint
CREATE INDEX "agent_tasks_org_created_id_idx" ON "agent_tasks" USING btree ("org_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "agent_tasks_org_status_created_id_idx" ON "agent_tasks" USING btree ("org_id","status","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "agent_tasks_org_type_created_id_idx" ON "agent_tasks" USING btree ("org_id","type","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "agent_tasks_org_registered_created_id_idx" ON "agent_tasks" USING btree ("org_id","registered_agent_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "registered_agents_org_slug_id_idx" ON "registered_agents" USING btree ("org_id","slug","id");--> statement-breakpoint
CREATE INDEX "registered_agents_org_owner_idx" ON "registered_agents" USING btree ("org_id","owner_user_id");--> statement-breakpoint
CREATE INDEX "webhook_outbound_org_created_id_idx" ON "webhook_outbound_deliveries" USING btree ("org_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "webhook_subscriptions_org_created_id_idx" ON "webhook_subscriptions" USING btree ("org_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);