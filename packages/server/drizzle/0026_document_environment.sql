DROP INDEX "documents_published_unique";--> statement-breakpoint
DROP INDEX "documents_tenant_type_key";--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "environment" text DEFAULT 'live' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "documents_published_unique" ON "documents" USING btree ("org_id","type","key","segment","environment","status") WHERE "documents"."status" = 'published' AND "documents"."type" = 'layout';--> statement-breakpoint
CREATE UNIQUE INDEX "documents_tenant_type_key" ON "documents" USING btree ("org_id","type","key","segment","environment");