CREATE TABLE "error_issues" (
	"org_id" text NOT NULL,
	"issue_id" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"snoozed_until" timestamp with time zone,
	"first_seen" timestamp with time zone NOT NULL,
	"last_seen" timestamp with time zone NOT NULL,
	"first_release" text NOT NULL,
	"last_release" text NOT NULL,
	"title" text NOT NULL,
	"type" text NOT NULL,
	"route" text,
	"service" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "error_issues_org_id_issue_id_pk" PRIMARY KEY("org_id","issue_id")
);
--> statement-breakpoint
CREATE INDEX "error_issues_org_last_seen_idx" ON "error_issues" USING btree ("org_id","last_seen" DESC NULLS LAST,"issue_id");