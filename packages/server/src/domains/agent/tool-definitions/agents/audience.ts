import { agentModule } from "../registry";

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
 *   one `audience` draft or proposes nothing at all. It is auto within the actor ceiling (inert draft) and can write no live state.
 *
 * **The ids are declared literally** (P2 S5), not derived from `AGENT_CATALOGUE` through the fixture: a derived list
 * made `audience.test.ts`'s equality check compare the contract with itself, so a catalogue edit that widened this
 * agent would have moved both sides and stayed green. The list below is this file's declaration; the test asserts it
 * equals the contract's line, and `agentModule` refuses at import if the declaration ever names a tool nothing
 * implements.
 *
 * Apply is **not** a tool: `audienceApplier` runs from `POST /api/agents/drafts/:id/apply` behind `tenant:manage`, and
 * activation is the audiences domain's own human transition. Nothing in this module can perform either.
 *
 * **Registration:** `tool-definitions/modules.ts` imports this file and calls
 * `registerAgentModule(audienceModule)`; the aggregator imports `./registry` first, so
 * `agentModule(…)` here evaluates against an initialised implementation table (the cycle and its
 * TDZ `ReferenceError` are the reason that file exists — see its header).
 */

/** The audience agent's catalogue tools, sorted: the `audience` entry's `tools`, verbatim. */
export const AUDIENCE_TOOL_IDS = [
  "generateAudienceDraft",
  "readActivityTypes",
  "readReportDataset",
] as const;

export const audienceModule = agentModule(["audience"], AUDIENCE_TOOL_IDS);
