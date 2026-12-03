/**
 * How a run ended, in one vocabulary (SRV-EX-01).
 *
 * This lives in the contracts package because **both sides need it**: the server derives terminal sets from it (a query that asks `TERMINAL_RUN_STATUSES` instead of
 * repeating a SQL literal), and the admin renders the mapped status for a task whose own status set is domain-specific. Two copies would drift the moment a domain adds
 * a state, which is exactly what the audit found.
 */

export type RunStatus = "queued" | "running" | "waiting" | "succeeded" | "failed" | "cancelled";

export const RUN_STATUSES: readonly RunStatus[] = [
  "queued",
  "running",
  "waiting",
  "succeeded",
  "failed",
  "cancelled",
] as const;

/** A run in one of these has stopped for good: nothing will advance it again. */
export const TERMINAL_RUN_STATUSES: readonly RunStatus[] = [
  "succeeded",
  "failed",
  "cancelled",
] as const;

/** A run in one of these is expected to make progress on its own. */
export const ACTIVE_RUN_STATUSES: readonly RunStatus[] = ["queued", "running", "waiting"] as const;

export function isTerminalRunStatus(status: RunStatus): boolean {
  return TERMINAL_RUN_STATUSES.includes(status);
}

/** The agent domain's own statuses, mapped onto the shared vocabulary. */
export const AGENT_TASK_RUN_STATUS_MAP = {
  pending: "queued",
  running: "running",
  // Parked for a person: it is waiting, not finished (SRV-EX-08).
  awaiting_approval: "waiting",
  completed: "succeeded",
  failed: "failed",
  approved: "succeeded",
  rejected: "cancelled",
} as const satisfies Record<string, RunStatus>;

/** The workflow domain's own statuses. `waiting` is workflows-specific and is active, not terminal. */
export const WORKFLOW_RUN_STATUS_MAP = {
  pending: "queued",
  running: "running",
  waiting: "waiting",
  done: "succeeded",
  failed: "failed",
  cancelled: "cancelled",
} as const satisfies Record<string, RunStatus>;

export type AgentTaskStatusKey = keyof typeof AGENT_TASK_RUN_STATUS_MAP;
export type WorkflowRunStatusKey = keyof typeof WORKFLOW_RUN_STATUS_MAP;

/** Map any domain status onto the shared vocabulary; an unknown status is `failed` rather than silently "active". */
export function mapAgentTaskStatus(status: string): RunStatus {
  return (AGENT_TASK_RUN_STATUS_MAP as Record<string, RunStatus>)[status] ?? "failed";
}

export function mapWorkflowRunStatus(status: string): RunStatus {
  return (WORKFLOW_RUN_STATUS_MAP as Record<string, RunStatus>)[status] ?? "failed";
}
