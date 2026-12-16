CREATE INDEX "documents_routes_admin_list_idx" ON "documents" USING btree ("org_id","updated_at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "documents"."type" = 'route';--> statement-breakpoint
CREATE INDEX "documents_routes_admin_status_list_idx" ON "documents" USING btree ("org_id","status","updated_at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "documents"."type" = 'route';--> statement-breakpoint
CREATE INDEX "documents_routes_admin_layout_list_idx" ON "documents" USING btree ("org_id",("data"->>'layoutRef'),"updated_at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "documents"."type" = 'route';--> statement-breakpoint
CREATE INDEX "documents_layouts_admin_list_idx" ON "documents" USING btree ("org_id","key","id") WHERE "documents"."type" = 'layout';--> statement-breakpoint
CREATE INDEX "documents_layouts_admin_status_list_idx" ON "documents" USING btree ("org_id","status","key","id") WHERE "documents"."type" = 'layout';--> statement-breakpoint
CREATE INDEX "documents_layouts_admin_segment_list_idx" ON "documents" USING btree ("org_id","segment","key","id") WHERE "documents"."type" = 'layout';
