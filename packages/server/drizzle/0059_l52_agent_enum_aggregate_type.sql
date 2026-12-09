-- L52 / DEF-WF-2: the L34 rename to the aggregate vocabulary (0057, ADR-RUNTIME-NAMING-AND-AGGREGATE-PORT)
-- renamed the runtime tables and columns but missed the two agent enums, so the database still named the old
-- `machine` vocabulary while `packages/contracts/src/agent.ts` and `domains/agent/schema.ts` had already renamed it.
-- Consequence for `agent_draft_kind` (walk-f W-F4-5): every aggregate-type draft — the ops agent's workflow proposal,
-- the automation agent's — died on `insert into agent_drafts ... kind aggregate_type`, so the workflow half of those
-- surfaces was unreachable. Consequence for `agent_task_type`: a task created with the contract's
-- `generate_aggregate_type` cannot be inserted either.
--
-- Additive only: one new label in each enum, inserted where the contract lists it, so the order the code sees matches
-- the contract's list. `machine` / `generate_machine` are left in place: ADD VALUE cannot remove a label, existing
-- installs may still hold rows written before the rename, and dropping/recreating a type is a breaking migration this
-- defect does not need. The leftover legacy labels are recorded in docs/progress/L52.md as known dead vocabulary.
-- Rollback: Postgres cannot remove an enum label; the reverse step is a new type without the added label, a column
-- retype, and a rename — the same shape as any enum contraction.
ALTER TYPE "public"."agent_draft_kind" ADD VALUE 'aggregate_type' BEFORE 'audience';--> statement-breakpoint
ALTER TYPE "public"."agent_task_type" ADD VALUE 'generate_aggregate_type' BEFORE 'analyze_analytics';
