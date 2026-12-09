import { APPROVAL_GUARDED_TOOLS } from "@noname/contracts";
import type { AgentTask, ToolApproval } from "../../../auth/agents";

/**
 * The prefix `parkForApproval` writes into a run's `error` (SRV-EX-08).
 *
 * The server records the tools it is waiting for in that one sentence ("so the admin surface has something to explain
 * the wait with"); reading it here is how the queue shows the *exact* blocked set instead of every guarded tool.
 */
export const AWAITING_APPROVAL_PREFIX = "Awaiting approval for:";

/** The tools a parked run says it is waiting for. Empty when the row carries no parking explanation. */
export function blockedToolsFromTask(task: Pick<AgentTask, "error">): string[] {
  const text = task.error ?? "";
  if (!text.startsWith(AWAITING_APPROVAL_PREFIX)) return [];
  return text
    .slice(AWAITING_APPROVAL_PREFIX.length)
    .split(",")
    .map((tool) => tool.trim())
    .filter((tool) => tool.length > 0);
}

export type ApprovalRow = {
  tool: string;
  /** The recorded decision for this `(task, tool)` pair; null means the run is still waiting on it. */
  decision: "approved" | "rejected" | null;
};

/**
 * The decision rows for one parked run.
 *
 * Primary source is the run's own parking record. When that is absent (a row written before the sentence, or a run
 * parked by a deployment that does not record it) the caller may pass the run's effective ceiling so the reviewer can
 * still record the decisions the run needs. Guarded tools only: `publish` is denied, never approved.
 */
export function approvalRows(
  task: Pick<AgentTask, "error">,
  approvals: readonly Pick<ToolApproval, "tool" | "decision">[],
  ceilingTools?: readonly string[] | null,
): ApprovalRow[] {
  const decided = new Map(approvals.map((approval) => [approval.tool, approval.decision]));
  const recorded = blockedToolsFromTask(task);
  const tools =
    recorded.length > 0
      ? recorded
      : (ceilingTools ?? []).filter((tool) => APPROVAL_GUARDED_TOOLS.includes(tool));
  return [...new Set(tools)].map((tool) => ({ tool, decision: decided.get(tool) ?? null }));
}

/** Whether any row still has no decision — the run cannot resume until none does. */
export function awaitingDecision(rows: readonly ApprovalRow[]): boolean {
  return rows.some((row) => row.decision === null);
}

/** Whether a tool may carry a per-run decision at all (reads never do; `publish` is denied). */
export function isApprovalGuarded(tool: string): boolean {
  return APPROVAL_GUARDED_TOOLS.includes(tool);
}
