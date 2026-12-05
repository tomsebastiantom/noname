CREATE TABLE "preview_comments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"snapshot_id" uuid NOT NULL,
	"page_key" text NOT NULL,
	"element_id" text,
	"element_path" text,
	"locale" text,
	"body" text NOT NULL,
	"author_kind" text NOT NULL,
	"author_id" text NOT NULL,
	"share_id" text,
	"resolved_at" timestamp with time zone,
	"resolved_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "preview_comments_org_page_idx" ON "preview_comments" USING btree ("org_id","page_key","created_at");--> statement-breakpoint
CREATE INDEX "preview_comments_org_snapshot_idx" ON "preview_comments" USING btree ("org_id","snapshot_id","created_at");--> statement-breakpoint
CREATE INDEX "preview_comments_org_element_idx" ON "preview_comments" USING btree ("org_id","snapshot_id","element_id");