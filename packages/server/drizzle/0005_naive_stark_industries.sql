CREATE UNIQUE INDEX "documents_route_path_unique" ON "documents" USING btree ("org_id","environment",("data"->>'path'),("data"->>'locale')) WHERE "documents"."type" = 'route' AND "documents"."status" <> 'archived';--> statement-breakpoint
-- Enforce the namespace split: tenant content types can never take a platform document kind. Any pre-release
-- registration that used one of these names is removed (authored `page` stays a tenant content type).
DELETE FROM "document_types" WHERE "name" IN ('content','content_type','route','page_tree','tenant_settings','asset','layout','backend-logic','auth_provider','form','form_version','notification_email','redirect');--> statement-breakpoint
-- Clean replacement of the overloaded routing storage (pre-release, no backfill): routes are re-seeded as
-- reserved `route` documents. Remove the old routing-shaped `page` rows and the single `page_tree/main` array,
-- with their document history/ops. Authored `page` content entries (title/body) are untouched.
DELETE FROM "document_ops" WHERE "document_id" IN (SELECT "id" FROM "documents" WHERE "type" = 'page_tree' OR ("type" = 'page' AND jsonb_typeof("data"->'layoutRef') = 'string'));--> statement-breakpoint
DELETE FROM "document_versions" WHERE "document_id" IN (SELECT "id" FROM "documents" WHERE "type" = 'page_tree' OR ("type" = 'page' AND jsonb_typeof("data"->'layoutRef') = 'string'));--> statement-breakpoint
DELETE FROM "documents" WHERE "type" = 'page_tree' OR ("type" = 'page' AND jsonb_typeof("data"->'layoutRef') = 'string');