CREATE TABLE "content_admin_entries" (
	"document_id" uuid PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"type" text NOT NULL,
	"status" "document_status" NOT NULL,
	"collection_id" uuid,
	"label" text NOT NULL,
	"search_text" text NOT NULL,
	"search_vector" "tsvector" GENERATED ALWAYS AS (to_tsvector('simple', search_text)) STORED,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "content_admin_entries" ADD CONSTRAINT "content_admin_entries_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "content_admin_entries_org_updated_idx" ON "content_admin_entries" USING btree ("org_id","updated_at" DESC NULLS LAST,"document_id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "content_admin_entries_org_type_updated_idx" ON "content_admin_entries" USING btree ("org_id","type","updated_at" DESC NULLS LAST,"document_id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "content_admin_entries_org_status_updated_idx" ON "content_admin_entries" USING btree ("org_id","status","updated_at" DESC NULLS LAST,"document_id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "content_admin_entries_org_collection_updated_idx" ON "content_admin_entries" USING btree ("org_id","collection_id","updated_at" DESC NULLS LAST,"document_id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "content_admin_entries_org_created_idx" ON "content_admin_entries" USING btree ("org_id","created_at" DESC NULLS LAST,"document_id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "content_admin_entries_org_type_created_idx" ON "content_admin_entries" USING btree ("org_id","type","created_at" DESC NULLS LAST,"document_id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "content_admin_entries_org_status_created_idx" ON "content_admin_entries" USING btree ("org_id","status","created_at" DESC NULLS LAST,"document_id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "content_admin_entries_org_collection_created_idx" ON "content_admin_entries" USING btree ("org_id","collection_id","created_at" DESC NULLS LAST,"document_id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "content_admin_entries_org_type_sort_idx" ON "content_admin_entries" USING btree ("org_id","type","document_id");--> statement-breakpoint
CREATE INDEX "content_admin_entries_search_vector_gin" ON "content_admin_entries" USING gin ("search_vector");--> statement-breakpoint
CREATE INDEX "content_admin_entries_label_trgm" ON "content_admin_entries" USING gin ("label" gin_trgm_ops);