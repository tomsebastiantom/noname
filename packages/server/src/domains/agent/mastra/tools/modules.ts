/**
 * The aggregator that registers every per-agent tool module (L38–L43).
 *
 * **Import order is the point.** Each per-agent module imports `agentModule` from `./registry`, so a registry that
 * imported the modules would be the ESM cycle that threw `ReferenceError: Cannot access 'AGENT_TOOL_IMPLEMENTATIONS'
 * before initialization` at import — the defect L38 found while building the first typed agent. Here the registry is a
 * dependency of every module, so it is always evaluated before a module's `export const xModule = agentModule([...])`
 * runs, against an initialised implementation table.
 *
 * The entry point imports this file for its registration side effect (`import "./tools/modules"`); adding a lane is one
 * import + one `registerAgentModule(...)` call here.
 */
import { localizationModule } from "./agents/localization";
import { registerAgentModule } from "./registry";

// L41: localization — translated-content drafts, plus the content inventory/catalogue reads.
registerAgentModule(localizationModule);

// L38–L40 and L42/L43 register here as they land.
export const REGISTERED_AGENT_MODULES = true;
