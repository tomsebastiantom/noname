CREATE TABLE "external_connection_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"connection_id" uuid NOT NULL,
	"capability" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "external_connection_grants_capability_check" CHECK ("external_connection_grants"."capability" <> '' AND "external_connection_grants"."capability" NOT LIKE '%*%')
);
--> statement-breakpoint
CREATE TABLE "external_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"user_id" text NOT NULL,
	"label" text NOT NULL,
	"token_hash" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "external_connections_status_check" CHECK ("external_connections"."status" IN ('active', 'revoked')),
	CONSTRAINT "external_connections_label_check" CHECK (length(btrim("external_connections"."label")) > 0),
	CONSTRAINT "external_connections_revoked_status_check" CHECK (("external_connections"."status" = 'revoked') = ("external_connections"."revoked_at" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "external_connection_grants" ADD CONSTRAINT "external_connection_grants_connection_id_external_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."external_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "external_connection_grants_connection_capability_unique" ON "external_connection_grants" USING btree ("connection_id","capability");--> statement-breakpoint
CREATE INDEX "external_connection_grants_org_connection_idx" ON "external_connection_grants" USING btree ("org_id","connection_id");--> statement-breakpoint
CREATE UNIQUE INDEX "external_connections_token_hash_unique" ON "external_connections" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "external_connections_org_user_idx" ON "external_connections" USING btree ("org_id","user_id");