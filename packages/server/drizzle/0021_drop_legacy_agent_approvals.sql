-- Removes the legacy per-(task, tool) approval table and its decision enum. Migration 0020 copied
-- every row into agent_approval_requests/agent_approval_items before this runs, so the history survives
-- in the request/item model (effect legacy/external_effect/live_write) with no runtime reader left.
DROP TABLE "agent_approvals" CASCADE;--> statement-breakpoint
DROP TYPE "public"."agent_approval_decision";
