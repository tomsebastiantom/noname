import type { AgentToolModule } from "../registry";
import { agentModule } from "../registry";
import { expectedToolIdsFor } from "./fixtures";

/**
 * The **audience** agent (F4 §7, lane L39).
 *
 * The concrete job, in the plan's words: *"people who bought twice but nothing in the last 60 days"* → a validated
 * `audience` rule **version**, with a preview of how many people it matches, applied as a *draft* version. Activation
 * stays a human action in the existing audiences admin (§7.3).
 *
 * Three tools, and this declaration is the whole wiring:
 *
 * - `readActivityTypes` — the tenant's activity-type registry is the rule's vocabulary. A rule is a predicate over
 *   *registered* fields with the operators those fields declare, so the agent reads the registry instead of inventing
 *   field names; `generateAudienceDraft` validates the proposal against that same registry (§7.2, D4).
 * - `readReportDataset` — `audiences.members` is the membership count, read through the dataset registry so the
 *   agent's "how many match" is the number the reports console exports: same declaration, same permission
 *   (`tenant:manage`), same row cap (§7.2). No input schema here carries an `orgId`: every read is scoped to the run's
 *   organization by construction (D9).
 * - `generateAudienceDraft` — L36's propose tool. It generates a candidate, validates it with the **applier's own**
 *   `validateDefinitionVersion` before proposing (bounded retry inside `AIPipeline.generateDraft`), and either records
 *   one `audience` draft or proposes nothing at all. It is `human_approval`-guarded and can write no live state.
 *
 * The ids are derived from `AGENT_CATALOGUE` (`expectedToolIdsFor`) instead of a hand-kept list: the contract is the
 * single declaration of what an audience run may touch, so this module and the catalogue line cannot drift, and
 * `agentModule` refuses at import if the catalogue ever names a tool nothing implements. `audience.test.ts` asserts the
 * equality anyway — the fixture is what L38–L43 compare against.
 *
 * Apply is **not** a tool: `audienceApplier` runs from `POST /api/agents/drafts/:id/apply` behind `tenant:manage`, and
 * activation is the audiences domain's own human transition. Nothing in this module can perform either.
 *
 * **Why a factory and not `export const audienceModule = agentModule(…)`** (L36's handoff sketched the const form): the
 * module file must import `agentModule` from `./registry`, and `./registry` imports this file. ESM evaluates this file's
 * body **before** the registry body, so a top-level `agentModule(…)` call reads `AGENT_TOOL_IMPLEMENTATIONS` while it is
 * still in its temporal dead zone and the whole domain fails at import with
 * `ReferenceError: Cannot access 'AGENT_TOOL_IMPLEMENTATIONS' before initialization` (reproduced, exit 1, L39). Building
 * the module inside a function moves the call to the registry's array literal, after the map exists, and keeps the
 * declaration — the exact `agentModule(["audience"], expectedToolIdsFor("audience"))` — in this file. The structural fix
 * (the implementation map in a leaf module imported before the per-agent modules) is recorded in `docs/progress/L39.md`
 * as a seam defect for the coordinator: every L38–L43 lane hits this, and none of them may edit the seam.
 */
export function createAudienceModule(): AgentToolModule {
  return agentModule(["audience"], expectedToolIdsFor("audience"));
}
