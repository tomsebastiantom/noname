import { startWorkflowEventWorker } from "./event-worker";
import { createWorkflowsRoutes } from "./http/api";
import type { ExportHandler, WorkflowRunnerPorts, WorkflowRunStore } from "./ports";
import { createWorkflowService, type WorkflowService, type WorkflowServiceDeps } from "./service";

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
  WorkflowStepVariant,
  WorkflowValidationResult,
} from "./document";
export {
  durationToMs,
  END_TARGET,
  validateWorkflowDocument,
  WORKFLOW_CAPABILITIES_VERSION,
  WORKFLOW_DRIVERS,
  WORKFLOW_LIMITS,
  WORKFLOW_STEP_TYPES,
  WORKFLOW_STEP_VARIANTS,
  workflowDocumentSchema,
  workflowStepSchema,
  workflowStepVariant,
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
export { awaitsEvent, createWorkflowService, WORKFLOW_SWEEP_LIMIT } from "./service";
export { createWorkflowPostgresStore } from "./store";
export { createWorkflowsRoutes };

export interface WorkflowsDomainOptions {
  ports: WorkflowRunnerPorts;
  now?: () => Date;
  /** Built by the composition root (`bootstrap.ts`). */
  store: WorkflowRunStore;
  /** Injected by composition: how an `export` step creates a report. */
  export?: ExportHandler;
}

/**
 * The workflows domain: P0's contract route always, P1's definitions/runs when a store is available.
 * Mounting is additive — P2+ extend the same domain rather than adding a second one.
 */
export function createWorkflowsDomain(options: WorkflowsDomainOptions) {
  const store = options.store;
  const service: WorkflowService = createWorkflowService({
    store,
    ports: options.ports,
    ...(options.now ? { now: options.now } : {}),
    ...(options.export ? { export: options.export } : {}),
  } satisfies WorkflowServiceDeps);
  // The event worker lives with the service it drives: the route enqueues, this drains (SRV-EX-12).
  const eventWorker = startWorkflowEventWorker(service);
  return { store, service, routes: createWorkflowsRoutes(service), eventWorker };
}
