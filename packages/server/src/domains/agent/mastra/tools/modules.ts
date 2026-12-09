/**
 * The aggregator that registers every per-agent tool module (L38–L43).
 *
 * **Evaluation order is the point.** A per-agent module imports `agentModule` from `./registry`, so the reverse
 * dependency (registry importing the modules) is the ESM cycle that threw
 * `ReferenceError: Cannot access 'AGENT_TOOL_IMPLEMENTATIONS' before initialization` at import — the defect L38 found
 * while building the first typed agent. Here the direction is one-way: the registry never imports a per-agent module,
 * and every module's own `import "./registry"` makes ESM evaluate the registry body (implementation table initialised)
 * before the module body calls `agentModule([...])`.
 *
 * The entry point imports this file for its registration side effect (`import "./tools/modules"`); adding a lane is one
 * import + one `registerAgentModule(...)` call here.
 */
import { audienceModule } from "./agents/audience";
import { registerAgentModule } from "./registry";

// L38: analyst (reads only).
// L39: audience — read the activity-type registry and the membership dataset, propose one validated audience rule.
registerAgentModule(audienceModule);
// L40–L43 register here as they land.
export const REGISTERED_AGENT_MODULES = true;
