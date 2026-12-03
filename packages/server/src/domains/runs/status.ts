/**
 * One vocabulary for "how did the run end" (SRV-EX-01).
 *
 * Every domain that runs something — workflows, agent tasks, schedules, eval — spelled its own status set, and the terminal set was then re-spelled as a raw SQL literal
 * in each query that needed it (`status not in ('done', 'failed', 'cancelled')`). Three copies of the same fact: a new status added to one list silently changed what
 * "finished" meant for that query and not the others.
 *
 * This module owns the union and the derived sets. Each domain maps its own statuses onto it, so a query asks `TERMINAL_RUN_STATUSES` instead of repeating a literal.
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

/**
 * The workflow domain's own statuses, mapped.
 *
 * `waiting` is the workflows-specific state the scanner looks at; it is active rather than terminal, which is the distinction that matters to every caller of this union.
 */
export const WORKFLOW_RUN_STATUS_MAP = {
  pending: "queued",
  running: "running",
  waiting: "waiting",
  done: "succeeded",
  failed: "failed",
  cancelled: "cancelled",
} as const satisfies Record<string, RunStatus>;

export type WorkflowRunStatusKey = keyof typeof WORKFLOW_RUN_STATUS_MAP;

/** The workflow statuses that mean "this run has finished", derived from the map rather than repeated. */
export const WORKFLOW_TERMINAL_STATUSES: readonly WorkflowRunStatusKey[] = (
  Object.keys(WORKFLOW_RUN_STATUS_MAP) as WorkflowRunStatusKey[]
).filter((key) => isTerminalRunStatus(WORKFLOW_RUN_STATUS_MAP[key]));

/** The same, for the statuses that mean "still going". */
export const WORKFLOW_ACTIVE_STATUSES: readonly WorkflowRunStatusKey[] = (
  Object.keys(WORKFLOW_RUN_STATUS_MAP) as WorkflowRunStatusKey[]
).filter((key) => !isTerminalRunStatus(WORKFLOW_RUN_STATUS_MAP[key]));
