import { type ApprovalContext, isToolDenied, requiresHumanApproval } from "../tool-guards";
import { REGISTERED_AGENT_TOOL_IDS } from "./registry";

/**
 * AR-C2a: framework-neutral active-tool resolution (moved from `mastra/guards.ts`).
 *
 * Both executors and the eval harness call this; keeping it here lets the native loop narrow a
 * run's allowlist without importing the Mastra adapter folder.
 */
export const ORCHESTRATE_TOOL_IDS: readonly string[] = REGISTERED_AGENT_TOOL_IDS;

export type OrchestrateToolId = string;

export function isRegisteredOrchestrateTool(name: string): name is OrchestrateToolId {
  return ORCHESTRATE_TOOL_IDS.includes(name);
}

/**
 * Effective tools for an orchestrate run.
 *
 * Denied tools are never included. An approval-guarded tool is included only when `approved`
 * names it. `null` means "no allowlist was supplied" and falls back to every orchestrate tool;
 * an empty array means no tools.
 */
export function resolveActiveTools(
  allowedTools: string[] | null,
  approval: ApprovalContext = {},
): OrchestrateToolId[] {
  const approved = new Set(approval.approved ?? []);
  const requested = allowedTools === null ? [...ORCHESTRATE_TOOL_IDS] : allowedTools;
  return requested.filter(
    (name): name is OrchestrateToolId =>
      isRegisteredOrchestrateTool(name) &&
      !isToolDenied(name) &&
      (!requiresHumanApproval(name) || approved.has(name)),
  );
}
