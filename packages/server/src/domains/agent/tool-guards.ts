import { AGENT_TOOL_GUARDS, type AgentToolGuard } from "@noname/contracts";

/**
 * AR-C1 layering: the tool guard predicates shared by every executor path. They are pure
 * contract reads; the active-tool resolution lives in `tool-definitions/active-tools.ts`.
 */
export type ToolGuard = AgentToolGuard;

export const TOOL_GUARDS: Record<string, ToolGuard> = AGENT_TOOL_GUARDS;

export function isToolDenied(name: string): boolean {
  return TOOL_GUARDS[name] === "denied";
}

export function requiresHumanApproval(name: string): boolean {
  return TOOL_GUARDS[name] === "human_approval";
}

export interface ApprovalContext {
  /** Tools a person has approved for this run. Empty means none, which is the safe default. */
  approved?: readonly string[];
}

/** Requested tools that still need a human decision before the run may start. */
export function blockedApprovalTools(
  requested: readonly string[],
  approved: readonly string[],
): string[] {
  const approvedSet = new Set(approved);
  return requested.filter((tool) => requiresHumanApproval(tool) && !approvedSet.has(tool));
}
