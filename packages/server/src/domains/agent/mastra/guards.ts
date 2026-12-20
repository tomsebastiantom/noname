// The table lives in @noname/contracts so the admin can render a decision surface from the same facts the executor gates on (SRV-EX-08).
import { AGENT_TOOL_GUARDS, type AgentToolGuard } from "@noname/contracts";
import { REGISTERED_AGENT_TOOL_IDS } from "./tools/registry";

export type ToolGuard = AgentToolGuard;

export const TOOL_GUARDS: Record<string, ToolGuard> = AGENT_TOOL_GUARDS;

/**
 * Every tool the seam registers — **derived**, not maintained.
 *
 * F4 (D3): this was a hand-written nine-entry array beside the tool object in `executor.ts`, so "the tools" existed in
 * two places and a new tool could be registered and still be rejected by `resolveActiveTools` (or the reverse: listed
 * here and not built). The registry is now the one list; this constant is its name in the guard vocabulary.
 */
export const ORCHESTRATE_TOOL_IDS: readonly string[] = REGISTERED_AGENT_TOOL_IDS;

export type OrchestrateToolId = string;

export function isRegisteredOrchestrateTool(name: string): name is OrchestrateToolId {
  return ORCHESTRATE_TOOL_IDS.includes(name);
}

export function isToolDenied(name: string): boolean {
  return TOOL_GUARDS[name] === "denied";
}

/**
 * Whether a tool may only run with a human decision behind it (SRV-EX-08).
 *
 * The label existed and nothing read it: `resolveActiveTools` filtered `denied` only, so the five `human_approval` tools ran like any other — a gate that gates nothing.
 */
export function requiresHumanApproval(name: string): boolean {
  return TOOL_GUARDS[name] === "human_approval";
}

export interface ApprovalContext {
  /** Tools a person has approved for this run. Empty means none, which is the safe default. */
  approved?: readonly string[];
}

/**
 * Requested tools that still need a human decision before the run may start.
 *
 * One implementation for the executor's pre-model gate and the agent-eval harness's
 * park decision: an approval-guarded tool is blocked until `agent_approvals` names
 * it approved. An empty result means the run may proceed.
 */
export function blockedApprovalTools(
  requested: readonly string[],
  approved: readonly string[],
): string[] {
  const approvedSet = new Set(approved);
  return requested.filter((tool) => requiresHumanApproval(tool) && !approvedSet.has(tool));
}

/**
 * Effective Mastra tools for an orchestrate run.
 *
 * Denied tools are never included. An approval-guarded tool is included only when `approved` names it, so the run cannot use it merely because it was registered —
 * the guard is a real gate now, and a run without an approval simply does not have those tools.
 *
 * `null` means "no allowlist was supplied" and falls back to every orchestrate tool; an **empty array means no
 * tools**. Those used to be the same case (`allowedTools?.length ? … : all`), which turned a catalogue ceiling of
 * "nothing allowed" into the full default toolset (round-2 review P1-2).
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
