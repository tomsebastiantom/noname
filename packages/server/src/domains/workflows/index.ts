import { createWorkflowsRoutes } from "./api";

export type {
  WorkflowCapabilities,
  WorkflowDriverCapability,
  WorkflowNotYet,
  WorkflowStepCapability,
} from "./capabilities";
export { workflowCapabilities } from "./capabilities";
export type {
  ValidateWorkflowOptions,
  WorkflowDocument,
  WorkflowDriver,
  WorkflowIssue,
  WorkflowIssueCode,
  WorkflowStep,
  WorkflowStepType,
  WorkflowValidationResult,
} from "./document";
export {
  END_TARGET,
  stepIsBlocking,
  stepParametersSchema,
  validateWorkflowDocument,
  WORKFLOW_CAPABILITIES_VERSION,
  WORKFLOW_DRIVERS,
  WORKFLOW_LIMITS,
  WORKFLOW_STEP_SUMMARIES,
  WORKFLOW_STEP_TYPES,
  workflowDocumentSchema,
  workflowStepSchema,
} from "./document";
export { createWorkflowsRoutes };

/**
 * The workflows domain, P0. No storage and no runner yet: this phase publishes the grammar and the
 * gate the runner will enforce. Wiring is additive in P1 (tables, `advance()`), so the mount point
 * does not move.
 */
export function createWorkflowsDomain() {
  return { routes: createWorkflowsRoutes() };
}
