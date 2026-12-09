/**
 * The aggregator that registers every per-agent tool module (L38–L43).
 *
 * The rule it exists for: **`registry.ts` must never import a per-agent module.** Each module's
 * `export const xModule = agentModule([...])` imports `agentModule` from `./registry`, so the reverse edge is an ESM
 * cycle in which the module body executes before `AGENT_TOOL_IMPLEMENTATIONS` initialises — the
 * `ReferenceError: Cannot access 'AGENT_TOOL_IMPLEMENTATIONS' before initialization` L38 hit while building the first
 * typed agent (fixed at `90709b04`). The entry point imports this file for its registration side effect
 * (`import "./tools/modules"`); adding a lane is one import + one `registerAgentModule(...)` call here, and
 * `modules.test.ts` imports the registry before anything else so a regression fails at import, not in a live run.
 */
import { opsModule } from "./agents/ops";
import { registerAgentModule } from "./registry";

// L38: analyst (reads only).
// L39–L43 register here as they land.
// L42: ops — the follow-up loop (template + aggregate_type + audience drafts, two reads, no live write).
registerAgentModule(opsModule);

export const REGISTERED_AGENT_MODULES = true;
