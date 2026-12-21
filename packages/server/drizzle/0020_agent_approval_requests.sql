-- AR-AA1. Edited in place on the unmerged lane/L79 branch during review (durable resume
-- args/transcript/consumed_at + open-review uniqueness); the coordinator applies this fresh.
CREATE TYPE "public"."agent_approval_effect" AS ENUM('external_effect', 'live_write', 'legacy');--> statement-breakpoint
CREATE TYPE "public"."agent_approval_item_decision" AS ENUM('pending', 'approved', 'rejected', 'expired');--> statement-breakpoint
CREATE TYPE "public"."agent_approval_request_status" AS ENUM('pending', 'partially_decided', 'resolved', 'cancelled', 'expired');--> statement-breakpoint
CREATE TABLE "agent_approval_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"request_id" uuid NOT NULL,
	"org_id" text NOT NULL,
	"task_id" uuid NOT NULL,
	"tool" text NOT NULL,
	"tool_call_id" text NOT NULL,
	"args_hash" text NOT NULL,
	"args" jsonb,
	"args_preview" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"effect" "agent_approval_effect" NOT NULL,
	"decision" "agent_approval_item_decision" DEFAULT 'pending' NOT NULL,
	"decided_by" text,
	"decided_at" timestamp with time zone,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_approval_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"task_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"status" "agent_approval_request_status" DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"trace_id" text,
	"span_id" text,
	"trace_root_run_id" text,
	"trace_parent_run_id" text,
	"created_by" text,
	"transcript" jsonb,
	"consumed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "agent_review_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"run_id" uuid NOT NULL,
	"draft_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"requested_by" text NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"note" text,
	CONSTRAINT "agent_review_requests_status_check" CHECK ("agent_review_requests"."status" IN ('open', 'resolved'))
);
--> statement-breakpoint
ALTER TABLE "agent_approval_items" ADD CONSTRAINT "agent_approval_items_request_id_agent_approval_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."agent_approval_requests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_approval_items_request_tool_call_unique" ON "agent_approval_items" USING btree ("request_id","tool_call_id");--> statement-breakpoint
CREATE INDEX "agent_approval_items_org_task_request_idx" ON "agent_approval_items" USING btree ("org_id","task_id","request_id");--> statement-breakpoint
CREATE INDEX "agent_approval_requests_org_task_created_idx" ON "agent_approval_requests" USING btree ("org_id","task_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "agent_approval_requests_org_status_idx" ON "agent_approval_requests" USING btree ("org_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_review_requests_open_run_unique" ON "agent_review_requests" USING btree ("org_id","run_id") WHERE "agent_review_requests"."status" = 'open';--> statement-breakpoint
CREATE INDEX "agent_review_requests_org_status_requested_idx" ON "agent_review_requests" USING btree ("org_id","status","requested_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "agent_review_requests_org_run_idx" ON "agent_review_requests" USING btree ("org_id","run_id");
-- Historical `agent_approvals` rows become legacy one-item requests. The old table stays
-- read-only history: no new write goes to it (no dual write, no second grant model).
INSERT INTO "agent_approval_requests" ("id", "org_id", "task_id", "run_id", "status", "created_at", "resolved_at", "created_by")
SELECT a."id", a."org_id", a."task_id", a."task_id", 'resolved'::"agent_approval_request_status", a."created_at", a."created_at", a."actor_id"
FROM "agent_approvals" a;--> statement-breakpoint
INSERT INTO "agent_approval_items" ("request_id", "org_id", "task_id", "tool", "tool_call_id", "args_hash", "args_preview", "effect", "decision", "decided_by", "decided_at", "reason", "created_at")
SELECT a."id", a."org_id", a."task_id", a."tool", 'legacy:' || a."id"::text, 'legacy:unbound', '{}'::jsonb,
	CASE WHEN a."tool" = 'nango_trigger' THEN 'external_effect'::"agent_approval_effect"
		WHEN a."tool" IN ('patchLayoutDraft', 'updateDraftField') THEN 'live_write'::"agent_approval_effect"
		ELSE 'legacy'::"agent_approval_effect" END,
	a."decision"::text::"agent_approval_item_decision", a."actor_id", a."created_at", a."reason", a."created_at"
FROM "agent_approvals" a;
