import { isToolDenied } from "../tool-guards";
import { REGISTERED_AGENT_TOOL_IDS } from "./registry";

/**
 * AR-C2a / AR-AA1: framework-neutral active-tool resolution.
 *
 * Both executors and the eval harness call this; keeping it here lets the native loop narrow a
 * run's allowlist without importing a framework adapter module. It applies the **static**
 * ceiling only (registered id, not denied). A guarded effect is included: it is offered within
 * the actor ceiling and only pauses when the model actually calls it with arguments (RFC §5).
 * The actor-permission/catalogue/channel/snapshot intersection is `resolveRunAuthority`.
 */
export const ORCHESTRATE_TOOL_IDS: readonly string[] = REGISTERED_AGENT_TOOL_IDS;

export type OrchestrateToolId = string;

export function isRegisteredOrchestrateTool(name: string): name is OrchestrateToolId {
  return ORCHESTRATE_TOOL_IDS.includes(name);
}

/**
 * Tools a run may request.
 *
 * Denied tools are never included. `null` means "no allowlist was supplied" and falls back to
 * every orchestrate tool; an empty array means no tools.
 */
export function resolveActiveTools(allowedTools: string[] | null): OrchestrateToolId[] {
  const requested = allowedTools === null ? [...ORCHESTRATE_TOOL_IDS] : allowedTools;
  return requested.filter(
    (name): name is OrchestrateToolId => isRegisteredOrchestrateTool(name) && !isToolDenied(name),
  );
}
