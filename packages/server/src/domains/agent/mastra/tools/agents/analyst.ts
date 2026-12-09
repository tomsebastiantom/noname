import { type AgentToolModule, agentModule } from "../registry";
import { expectedToolIdsFor } from "./fixtures";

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
 * The ids come from the fixture (`expectedToolIdsFor`) because **this file is its catalogue line**: the contract is the
 * declaration, and `analyst.test.ts` pins both that equality and an independent copy of the six names, so a catalogue
 * edit that widens a read-only agent fails here instead of silently reaching a run.
 *
 * Note the brief's "seven read tools": L36 builds seven, but the analyst entry names six — `readDeliveries`,
 * `readContentInventory` and `readActivityTypes` are not part of this agent's job. The module must not declare them, or
 * `module.ids === expectedToolIdsFor("analyst")` would be false.
 */

/** The catalogue type this module serves. One type per module file; the seam gives the module to no other run. */
const ANALYST_AGENT_TYPES = ["analyst"] as const;

/** The catalogue line, read from the contract through L36's fixture — the declaration. */
const ANALYST_TOOL_IDS = expectedToolIdsFor("analyst");

/**
 * Why `tools()` builds through `agentModule` instead of snapshotting it here — a seam limitation, worked around in this
 * file rather than in the seam (L38 does not own `registry.ts`).
 *
 * `agentModule` validates its ids against `AGENT_TOOL_IMPLEMENTATIONS`, a `const` in `registry.ts`. A per-agent module is
 * imported **by** `registry.ts` (its one array entry), so this file's body runs before that const is initialised: calling
 * `agentModule(...)` at module scope throws `ReferenceError: Cannot access 'AGENT_TOOL_IMPLEMENTATIONS' before
 * initialization`. Deferring the call to `tools()` keeps the declaration (`forAgentTypes`, `ids`) literal and keeps one
 * construction path — the built tools are still derived from the declared ids by `agentModule`, never hand-assembled.
 * Recorded in `docs/progress/L38.md` as the seam problem every other agent lane hits; the integrator's fix is to make
 * `agentModule`'s backing catalogue initialise before the modules it imports (or to build the per-agent modules inside
 * `registry.ts` from imported id lists).
 */
export const analystModule: AgentToolModule = {
  forAgentTypes: ANALYST_AGENT_TYPES,
  ids: ANALYST_TOOL_IDS,
  tools(deps, scope) {
    return agentModule(ANALYST_AGENT_TYPES, ANALYST_TOOL_IDS).tools(deps, scope);
  },
};
