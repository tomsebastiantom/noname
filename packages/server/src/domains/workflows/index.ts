import type { Database } from "../../drizzle";
import { createWorkflowsRoutes } from "./api";
import type { ExportHandler, WorkflowRunnerPorts, WorkflowRunStore } from "./ports";
import { createWorkflowService, type WorkflowService, type WorkflowServiceDeps } from "./service";
import { createWorkflowPostgresStore } from "./store";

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
  durationToMs,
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
export { createMemoryWorkflowStore } from "./memory-store";
export type {
  AwaitedEvent,
  CreateDefinitionInput,
  CreateRunInput,
  WorkflowDefinitionRow,
  WorkflowDefinitionStatus,
  WorkflowRunEventRow,
  WorkflowRunEventType,
  WorkflowRunnerPorts,
  WorkflowRunRow,
  WorkflowRunStatus,
  WorkflowRunStore,
} from "./ports";
export type { AdvanceDeps } from "./runner";
export { advance, matchesCondition } from "./runner";
export type { StartRunInput, WorkflowOperation, WorkflowRunView, WorkflowService } from "./service";
export { awaitsEvent, createWorkflowService } from "./service";
export { createWorkflowPostgresStore } from "./store";
export { createWorkflowsRoutes };

export interface WorkflowsDomainOptions {
  db: Database;
  ports: WorkflowRunnerPorts;
  now?: () => Date;
  /** Test seam: replace the Postgres store. */
  store?: WorkflowRunStore;
  /** Injected by composition: how an `export` step creates a report. */
  export?: ExportHandler;
}

/**
 * The workflows domain: P0's contract route always, P1's definitions/runs when a store is available.
 * Mounting is additive — P2+ extend the same domain rather than adding a second one.
 */
export function createWorkflowsDomain(options: WorkflowsDomainOptions) {
  const store = options.store ?? createWorkflowPostgresStore(options.db);
  const service: WorkflowService = createWorkflowService({
    store,
    ports: options.ports,
    ...(options.now ? { now: options.now } : {}),
    ...(options.export ? { export: options.export } : {}),
  } satisfies WorkflowServiceDeps);
  return { store, service, routes: createWorkflowsRoutes(service) };
}
