CREATE INDEX "content_admin_entries_org_label_idx" ON "content_admin_entries" USING btree ("org_id","label","document_id");--> statement-breakpoint
CREATE INDEX "content_admin_entries_org_type_label_idx" ON "content_admin_entries" USING btree ("org_id","type","label","document_id");--> statement-breakpoint
CREATE INDEX "content_admin_entries_org_status_label_idx" ON "content_admin_entries" USING btree ("org_id","status","label","document_id");
