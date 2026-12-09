import { agentModule } from "../registry";

/**
 * The **analyst** agent's tools (F4 §11, lane L38) — the smallest lane, and the read half every other agent uses.
 *
 * The analyst answers business questions ("why did orders drop last week?") from reads only: its catalogue entry has
 * `draftKinds: []`, so it has no propose tool, and this module holds no live write. Read-only is therefore structural —
 * three independent gates — not a promise in a prompt:
 *
 * 1. this module names the six reads and nothing else;
 * 2. `resolveRunAllowedTools` intersects the registration with the catalogue line, so a registration naming
 *    `generateContentDraft` reaches the run with that tool dropped;
 * 3. `draft/service.ts` refuses a draft whose kind is not in the entry, and an empty allowlist refuses every kind.
 *
 * **The ids are declared literally, as `migration.ts` declares its own** (P2 S5). Deriving them from
 * `expectedToolIdsFor("analyst")` made the lane's equality test compare the catalogue with itself: a catalogue edit
 * that widened the analyst would have moved both sides and stayed green. The list below is the declaration;
 * `analyst.test.ts` asserts it equals the contract's line, so an edit to either side is a failing test in this lane.
 *
 * Note the brief's "seven read tools": L36 builds seven, but the analyst entry names six — `readDeliveries`,
 * `readContentInventory` and `readActivityTypes` are not part of this agent's job. The module must not declare them, or
 * `module.ids === expectedToolIdsFor("analyst")` would be false.
 *
 * **Where this file is registered:** `tools/modules.ts` imports it and calls `registerAgentModule(analystModule)` — the
 * entry point imports that aggregator for the side effect. This file must never be imported by `registry.ts`: that
 * closes the cycle `registry → analyst → registry` and `agentModule()` then throws `ReferenceError: Cannot access
 * 'AGENT_TOOL_IMPLEMENTATIONS' before initialization`, the TDZ L38 found on the first typed agent (fixed on `main` in
 * `90709b04`). `analyst.test.ts` guards the registration, and the aggregator's import order, from coming back.
 */

/** The analyst's catalogue tools, sorted. The catalogue line in `contracts/src/agent.ts`, verbatim. */
export const ANALYST_TOOL_IDS = [
  "readAnalytics",
  "readDocument",
  "readFeatureFlags",
  "readOrders",
  "readReplaySessions",
  "readReportDataset",
] as const;

export const analystModule = agentModule(["analyst"], ANALYST_TOOL_IDS);
