/**
 * The run vocabulary, defined once in `@noname/contracts` (SRV-EX-01).
 *
 * It moved there because the admin renders the mapped status and the server derives terminal sets from it; a second copy on either side of the boundary is the drift
 * the finding recorded. This module keeps the server's import path and adds the derived workflow lists the store uses.
 */
import {
  isTerminalRunStatus,
  WORKFLOW_RUN_STATUS_MAP,
  type WorkflowRunStatusKey,
} from "@noname/contracts";

export {
  ACTIVE_RUN_STATUSES,
  AGENT_TASK_RUN_STATUS_MAP,
  type AgentTaskStatusKey,
  isTerminalRunStatus,
  mapAgentTaskStatus,
  mapWorkflowRunStatus,
  RUN_STATUSES,
  type RunStatus,
  TERMINAL_RUN_STATUSES,
  WORKFLOW_RUN_STATUS_MAP,
  type WorkflowRunStatusKey,
} from "@noname/contracts";

/** The workflow statuses that mean "this run has finished", derived from the map rather than repeated. */
export const WORKFLOW_TERMINAL_STATUSES: readonly WorkflowRunStatusKey[] = (
  Object.keys(WORKFLOW_RUN_STATUS_MAP) as WorkflowRunStatusKey[]
).filter((key) => isTerminalRunStatus(WORKFLOW_RUN_STATUS_MAP[key]));

/** The same, for the statuses that mean "still going". */
export const WORKFLOW_ACTIVE_STATUSES: readonly WorkflowRunStatusKey[] = (
  Object.keys(WORKFLOW_RUN_STATUS_MAP) as WorkflowRunStatusKey[]
).filter((key) => !isTerminalRunStatus(WORKFLOW_RUN_STATUS_MAP[key]));

/**
 * Whether a workflow status means "this run has finished", asked as a question instead of by re-deriving a set.
 *
 * One definition (this derived list) for the two stores and the service: a status outside the vocabulary answers `false`
 * rather than fail-closed to terminal, because "not a known status" must never be treated as "finished" by a caller that
 * would then move a parent run.
 */
export function isTerminalWorkflowStatus(status: string): boolean {
  return (WORKFLOW_TERMINAL_STATUSES as readonly string[]).includes(status);
}
