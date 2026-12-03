export type ToolGuard = "auto" | "human_approval" | "denied";

export const TOOL_GUARDS: Record<string, ToolGuard> = {
  readAnalytics: "auto",
  readDocument: "auto",
  listFolderDocuments: "auto",
  nango_trigger: "auto",
  generateLayoutDraft: "human_approval",
  generateContentDraft: "human_approval",
  generateMachineDraft: "human_approval",
  updateDraftField: "human_approval",
  patchLayoutDraft: "human_approval",
  publish: "denied",
};

export const ORCHESTRATE_TOOL_IDS = [
  "readAnalytics",
  "readDocument",
  "listFolderDocuments",
  "nango_trigger",
  "generateLayoutDraft",
  "generateContentDraft",
  "generateMachineDraft",
  "updateDraftField",
  "patchLayoutDraft",
] as const;

export type OrchestrateToolId = (typeof ORCHESTRATE_TOOL_IDS)[number];

export function isRegisteredOrchestrateTool(name: string): name is OrchestrateToolId {
  return ORCHESTRATE_TOOL_IDS.includes(name as OrchestrateToolId);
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
 * Effective Mastra tools for an orchestrate run.
 *
 * Denied tools are never included. An approval-guarded tool is included only when `approved` names it, so the run cannot use it merely because it was registered —
 * the five guards are a real gate now, and a run without an approval simply does not have those tools.
 */
export function resolveActiveTools(
  allowedTools: string[] | null,
  approval: ApprovalContext = {},
): OrchestrateToolId[] {
  const approved = new Set(approval.approved ?? []);
  const requested = allowedTools?.length ? allowedTools : [...ORCHESTRATE_TOOL_IDS];
  return requested.filter(
    (name): name is OrchestrateToolId =>
      isRegisteredOrchestrateTool(name) &&
      !isToolDenied(name) &&
      (!requiresHumanApproval(name) || approved.has(name)),
  );
}
