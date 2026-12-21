import { AGENT_TOOL_GUARDS, type AgentToolGuard, agentToolGuard } from "@noname/contracts";

/**
 * AR-C1/AR-AA1 layering: the tool guard predicates shared by every executor path. They are pure
 * contract reads of the effect-class table; the active-tool resolution lives in
 * `tool-definitions/active-tools.ts` and the run-authority resolver in `authority.ts`.
 */
export type ToolGuard = AgentToolGuard;

export const TOOL_GUARDS: Record<string, ToolGuard> = AGENT_TOOL_GUARDS;

/**
 * Explicitly denied tools (`publish`). An unknown/unregistered tool is not "denied" here: the
 * authority resolver fails closed for it (`effect === null`) before a LoopTool is ever built, and
 * the eval classifier keeps calling a model-invented name "invalid" rather than "forbidden".
 */
export function isToolDenied(name: string): boolean {
  return TOOL_GUARDS[name] === "denied";
}

/** Proposals are auto; only a real external effect or live write needs a per-call approval. */
export function requiresHumanApproval(name: string): boolean {
  return agentToolGuard(name) === "human_approval";
}
