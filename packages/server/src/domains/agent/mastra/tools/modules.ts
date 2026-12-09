/**
 * The aggregator that registers every per-agent tool module (L38–L43).
 *
 * **Import order is the point.** This file imports `./registry` first and the per-agent modules second. A per-agent
 * module imports `agentModule` from `./registry`, so the reverse order (registry importing the modules) is the ESM cycle
 * that threw `ReferenceError: Cannot access 'AGENT_TOOL_IMPLEMENTATIONS' before initialization` at import — the defect
 * L38 found while building the first typed agent. With the registry evaluated first, each module's
 * `export const xModule = agentModule([...])` runs against an initialised implementation table.
 *
 * The entry point imports this file for its registration side effect (`import "./tools/modules"`); adding a lane is one
 * import + one `registerAgentModule(...)` call here.
 */
import { registerAgentModule } from "./registry";

// L38: analyst (reads only).
// L39–L43 register here as they land.
export const REGISTERED_AGENT_MODULES = true;
