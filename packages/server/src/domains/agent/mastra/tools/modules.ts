/**
 * The aggregator that registers every per-agent tool module (L38–L43).
 *
 * **Evaluation order is the point.** A per-agent module imports `agentModule` from `./registry`, so the reverse direction
 * (registry importing the modules) is the ESM cycle that threw
 * `ReferenceError: Cannot access 'AGENT_TOOL_IMPLEMENTATIONS' before initialization` at import — the defect L38 found
 * while building the first typed agent. Here the registry is evaluated first (every per-agent module depends on it
 * directly, whatever order biome sorts these declarations into), so each module's
 * `export const xModule = agentModule([...])` runs against an initialised implementation table.
 *
 * The entry point imports this file for its registration side effect (`import "./tools/modules"`); adding a lane is one
 * import + one `registerAgentModule(...)` call here.
 */
import { migrationModule } from "./agents/migration";
import { registerAgentModule } from "./registry";

// L38: analyst (reads only).
// L39–L43 register here as they land.
// L43: migration — the only module that provides `readExternalSite`.
registerAgentModule(migrationModule);

export const REGISTERED_AGENT_MODULES = true;
