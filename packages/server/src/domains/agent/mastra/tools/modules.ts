/**
 * The aggregator that registers every per-agent tool module (L38–L43).
 *
 * **The one-way edge is the point.** `registry.ts` never imports a per-agent module: this file imports them and calls
 * `registerAgentModule`, and the entry point imports this file for the registration side effect (`import
 * "./tools/modules"`). A per-agent module imports `agentModule` from `./registry`, so the registry is fully evaluated
 * before any module body runs. The reverse edge is the ESM cycle that threw `ReferenceError: Cannot access
 * 'AGENT_TOOL_IMPLEMENTATIONS' before initialization` at import — the defect L38 found while building the first typed
 * agent, fixed on `main` in `90709b04`. Import sorting may reorder the lines below; it cannot restore the cycle,
 * because the cycle was the registry importing a module, not the order of these imports.
 *
 * Adding a lane is one import + one `registerAgentModule(...)` call here.
 */
import { siteBuilderModule } from "./agents/site-builder";
import { registerAgentModule } from "./registry";

// L38: analyst (reads only).
// L40: site_builder (reads + layout/content proposals; no live write, D10).
// L39/L41/L42/L43 register here as they land.
registerAgentModule(siteBuilderModule);
export const REGISTERED_AGENT_MODULES = true;
