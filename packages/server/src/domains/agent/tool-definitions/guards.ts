/**
 * Compatibility re-exports for the guard table and registry-derived active tools.
 *
 * The predicates live in `tool-guards.ts` (contract reads) and the active-tool resolution in
 * `active-tools.ts`. Both the native executor and the eval harness import from here.
 */
export {
  type ApprovalContext,
  blockedApprovalTools,
  isToolDenied,
  requiresHumanApproval,
  TOOL_GUARDS,
  type ToolGuard,
} from "../tool-guards";
export {
  isRegisteredOrchestrateTool,
  ORCHESTRATE_TOOL_IDS,
  type OrchestrateToolId,
  resolveActiveTools,
} from "./active-tools";
