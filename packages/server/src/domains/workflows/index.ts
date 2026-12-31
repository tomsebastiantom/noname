import type { ErrorObservationSink } from "../../kernel/errors/error-observation";
import type { EventSubscriber } from "../../kernel/runtime/event-bus";
import type { TenantRuntimeLimiter } from "../../kernel/runtime/redis-limiter";
import type { HandlerRunTree } from "../run-tree/handler";
import type { TraceStore } from "../traces";
import type { WorkflowDocumentAudit } from "./definition-audit";
import { startWorkflowDeliveryCallback } from "./delivery-callback";
import { enqueueWorkflowAdvance } from "./event-queue";
import { startWorkflowEventWorker } from "./event-worker";
import { createWorkflowsRoutes } from "./http/api";
import type {
  AgentStepHandler,
  ExportExpiryHandler,
  ExportHandler,
  StateMachineRetirementBlastRadiusPort,
  WorkflowRunnerPorts,
  WorkflowRunStore,
} from "./ports";
import { createWorkflowService, type WorkflowService, type WorkflowServiceDeps } from "./service";
import type { WorkflowTokenAudit } from "./token-audit";
import type { WorkflowTokenService } from "./token-service";

export {
  AGENT_LINK_FACT,
  type AgentChildOutcome,
  type AgentChildOutcomeCode,
  type AgentLink,
  type AgentLinkRead,
  agentLinks,
  agentStepChildRunId,
  classifyAgentChildOutcome,
  dropAgentLink,
  isTerminalAgentChildStatus,
  RUN_TRACE_FACT,
  readAgentLink,
  readRunTrace,
  type WorkflowRunTrace,
  withAgentLink,
  withRunTrace,
} from "./agent-step";
export { canonicalJson, fingerprintOf } from "./canonical";
export type {
  WorkflowCapabilities,
  WorkflowDriverCapability,
  WorkflowNotYet,
  WorkflowStepCapability,
} from "./capabilities";
export { workflowCapabilities } from "./capabilities";
export {
  COMPILATION_STATE_RE,
  COMPILED_DISPATCH_STEP,
  COMPILED_EFFECT_EXPR,
  COMPILED_REASON_PREFIX,
  COMPILED_REJECTED_STEP,
  type CompilationDifference,
  type CompilationDifferenceCode,
  type CompilationReport,
  type CompiledCondition,
  type CompiledConditionValue,
  type CompiledStateMachine,
  type CompiledWorkflowDocument,
  type CompileOptions,
  compareCodepoints,
  compiledDocumentName,
  compileStateMachineDefinition,
  compileStateMachineEvent,
  type GuardEquivalence,
  type GuardTranslation,
  StateMachineCompilationError,
  type StateMachineCompilationErrorCode,
  type StateMachineTransitionInput,
  workflowEventName,
} from "./compile";
export {
  applyCompilation,
  type CompilationApplyAction,
  type CompilationApplyDeps,
  type CompilationApplyResult,
  type CompiledDocument,
  convergenceVerdict,
  formatCompilationApply,
  gateRefusal,
} from "./compile-apply";
export {
  type CompareOptions,
  compareCompilation,
  type ExtractedGuard,
  type ExtractedTable,
  type ExtractedTransitionRow,
  extractCompiledTable,
  formatParityReport,
  type ParityCheck,
  type ParityDifference,
  ParityExtractionError,
  type ParityReport,
  type ParityRow,
  type StateMachineTable,
  type StateMachineTransitionRow,
  stateMachineTable,
} from "./compile-parity";
export {
  type CompilationGates,
  type CompilationParityResult,
  type CompilationPlanDeps,
  type CompilationPlanResult,
  formatCompilationPlanResult,
  parityForStateMachineVersion,
  planCompilation,
  type StateMachineVersionMappingEntry,
  type StateMachineVersionSource,
  stateMachineVersionMapping,
  type WorkflowDocumentTargetSource,
} from "./compile-plan";
export {
  buildCompilationPlan,
  type CompilationAction,
  type CompilationCollision,
  type CompilationPlan,
  type CompilationSource,
  type CompilationTarget,
  formatCompilationPlan,
  type PlannedDocument,
  type PlanOptions,
  type RefusedDefinition,
} from "./compile-plan-build";
export type {
  WorkflowDocumentAudit,
  WorkflowDocumentAuditAction,
  WorkflowDocumentAuditEvent,
  WorkflowDocumentAuditWriter,
} from "./definition-audit";
export {
  createEvidenceWorkflowDocumentAudit,
  recordWorkflowDocumentAudit,
} from "./definition-audit";
export {
  startWorkflowDeliveryCallback,
  WORKFLOW_DELIVERY_EVENT_PREFIX,
  type WorkflowDeliveryCallbackDeps,
} from "./delivery-callback";
export type {
  ValidateWorkflowOptions,
  WorkflowCondition,
  WorkflowConditionValue,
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
  workflowConditionSchema,
  workflowDocumentSchema,
  workflowStepSchema,
  workflowStepVariant,
} from "./document";
export {
  compiledTarget,
  createDocumentInterpreter,
  type DocumentInterpreterDeps,
  interpretDocumentTransition,
  NoCompiledDocumentError,
} from "./document-interpreter";
export { createWorkflowExportHandler, workflowExportGrant } from "./export-handler";
export type {
  PublishedCallers,
  StartTarget,
  WorkflowActor,
  WorkflowActorKind,
  WorkflowTransition,
  WorkflowTransitionActor,
  WorkflowTransitionRule,
} from "./lifecycle";
export {
  canTransitionDefinition,
  decideStartTarget,
  EDITABLE_DOCUMENT_STATUSES,
  isDocumentEditable,
  isPublishableStatus,
  isRetirableStatus,
  isStartableStatus,
  isTerminalDocumentStatus,
  mayPerform,
  nextDocumentStatuses,
  PUBLISHABLE_DOCUMENT_STATUSES,
  publishedCallersOf,
  RETIRABLE_DOCUMENT_STATUSES,
  retiredCalleeMessage,
  retiredRefusalMessage,
  STARTABLE_DOCUMENT_STATUSES,
  WORKFLOW_DEFINE_CAPABILITY,
  WORKFLOW_DRAFT_CAPABILITY,
  WORKFLOW_LIFECYCLE_CODES,
  WORKFLOW_READ_CAPABILITY,
  WORKFLOW_TRANSITIONS,
} from "./lifecycle";
export { createMemoryWorkflowStore } from "./memory-store";
export { type CommsNotifyFn, createWorkflowNotifyPort } from "./notify-port";
export type {
  AgentChildTerminalOutcome,
  AgentChildTerminalOutcomeCode,
  AgentStepCancelInput,
  AgentStepChild,
  AgentStepChildStatus,
  AgentStepHandler,
  AgentStepSettleInput,
  AgentStepStartInput,
  AwaitedEvent,
  CreateDocumentInput,
  CreateRunInput,
  ExportExpiryHandler,
  ExportExpiryInput,
  ExportExpiryOutcome,
  ExportHandler,
  WorkflowDocumentRow,
  WorkflowDocumentStatus,
  WorkflowDocumentVersion,
  WorkflowNotifyChannel,
  WorkflowRunEventRow,
  WorkflowRunEventType,
  WorkflowRunnerPorts,
  WorkflowRunRow,
  WorkflowRunStatus,
  WorkflowRunStore,
} from "./ports";
export type { AdvanceDeps, ForeachCursor } from "./runner";
export { advance, FOREACH_CURSOR_FACT, matchesCondition, publicRunFacts } from "./runner";
export type {
  EngineStartRunInput,
  RetireResult,
  StartRunInput,
  WorkflowOperation,
  WorkflowRunView,
  WorkflowService,
} from "./service";
export { awaitsEvent, createWorkflowService, ENGINE_ACTOR, WORKFLOW_SWEEP_LIMIT } from "./service";
export {
  createStateMachineDocumentResolver,
  type ResolvedStateMachineDocument,
  type StateMachineDocumentResolver,
  type StateMachineDocumentResolverOptions,
} from "./state-machine-version-map";
export { createWorkflowPostgresStore, recordedPermissions } from "./store";
export {
  isWorkflowToken,
  signWorkflowToken,
  WORKFLOW_TOKEN_AUDIENCE,
  WORKFLOW_TOKEN_DEFAULT_TTL_MS,
  WORKFLOW_TOKEN_MAX_TTL_MS,
  WORKFLOW_TOKEN_MIN_TTL_MS,
  WORKFLOW_TOKEN_PREFIX,
  type WorkflowTokenClaims,
} from "./token";
export {
  createEvidenceWorkflowTokenAudit,
  recordWorkflowTokenAudit,
  type WorkflowTokenAudit,
  type WorkflowTokenAuditEvent,
  type WorkflowTokenAuditWriter,
} from "./token-audit";
export {
  createWorkflowTokenService,
  type WorkflowTokenAuthorization,
  type WorkflowTokenService,
  type WorkflowTokenServiceDeps,
} from "./token-service";
export {
  createDocumentWorkflowTokenStore,
  createMemoryWorkflowTokenStore,
  WORKFLOW_TOKEN_DOCUMENT_TYPE,
  type WorkflowTokenDocumentStore,
  type WorkflowTokenListCursorPosition,
  type WorkflowTokenListRow,
  type WorkflowTokenPageQuery,
  type WorkflowTokenRecord,
  type WorkflowTokenStore,
  workflowTokenRecordSchema,
} from "./token-store";
export { createWorkflowsRoutes };

export interface WorkflowsDomainOptions {
  ports: WorkflowRunnerPorts;
  now?: () => Date;
  /** Built by the composition root (`bootstrap.ts`). */
  store: WorkflowRunStore;
  /** Injected by composition: how an `export` step creates a report. */
  export?: ExportHandler;
  /** Injected by composition: how a skipped send withdraws the export it carried (REPORTS-001 §8 rule 3). */
  exportExpiry?: ExportExpiryHandler;
  /** AR-D1: how an `agent` step reaches the real agent runtime. Absent means the step refuses. */
  agentStep?: AgentStepHandler;
  /** Optional E1 trace store for workflow step/wake spans. */
  traces?: TraceStore;
  /**
   * The event bus subscription seam, so a provider delivery callback can resolve an `await` (COMMS-005 §3).
   * Absent means only the `POST /events` intake exists — said rather than silently missing.
   */
  subscribe?: EventSubscriber;
  /**
   * The scoped-token service (A3). Absent means this deployment cannot mint or accept workflow tokens, and its token
   * routes answer 503 — the routes fail closed rather than verifying a signature without checking revocation.
   *
   * Composition: `createWorkflowTokenService({ store: createDocumentWorkflowTokenStore(documentsRowStore) })`.
   */
  tokens?: WorkflowTokenService;
  /** Where mint/revoke is recorded (the evidence chain). Absent means the token surface is unaudited. */
  tokenAudit?: WorkflowTokenAudit;
  /**
   * Where every successful definition lifecycle act is recorded (RFC-WORKFLOW-005 §D6). Absent means the lifecycle
   * surface is unaudited and a production deployment logs a warning at service construction.
   */
  documentAudit?: WorkflowDocumentAudit;
  /**
   * The runtime half of a retire's blast radius (RFC-WORKFLOW-005 §D3b amendment; review P1-5).
   *
   * An archived document strands every state machine instance pinned to the version it serves, and `publishedCallersOf` counts only
   * *workflow* callers. Composition supplies
   * `createStateMachineRetirementBlastRadius({ sources, workflowDocuments, guards, instances })`
   * (`composition/runtime.ts`); absent, a retire answers `stateMachineInstances: null` — "not measured" — never an empty list.
   */
  stateMachineInstances?: StateMachineRetirementBlastRadiusPort;
  /**
   * AR-B1: creates the shared `run_refs` row (and root/child budget envelope) for a workflow run
   * being started or nested. Composition wires the capability-catalogue authority + policy budget;
   * absent, the service behaves as before (old-style, fail-closed runs).
   */
  runTree?: HandlerRunTree;
  /** AR-F1: shared tenant runtime limiter for the resume sweep. */
  runtime?: Pick<TenantRuntimeLimiter, "acquire">;
  workerErrorSink?: ErrorObservationSink | null;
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
    ...(options.exportExpiry ? { exportExpiry: options.exportExpiry } : {}),
    ...(options.agentStep ? { agentStep: options.agentStep } : {}),
    ...(options.traces ? { traces: options.traces } : {}),
    ...(options.documentAudit ? { documentAudit: options.documentAudit } : {}),
    ...(options.stateMachineInstances
      ? { stateMachineInstances: options.stateMachineInstances }
      : {}),
    ...(options.runTree ? { runTree: options.runTree } : {}),
    ...(options.runtime ? { runtime: options.runtime } : {}),
  } satisfies WorkflowServiceDeps);
  // The event worker lives with the service it drives: the route enqueues, this drains (SRV-EX-12).
  const eventWorker = startWorkflowEventWorker(service, options.workerErrorSink ?? null);
  // A provider delivery callback is the external fact an `await` may be waiting on; the subscriber translates it into the
  // event worker's job (the same 202 path the HTTP intake uses), so the webhook never holds an advance.
  if (options.subscribe) {
    startWorkflowDeliveryCallback({
      subscribe: options.subscribe,
      enqueue: enqueueWorkflowAdvance,
    });
  }
  return {
    store,
    service,
    tokens: options.tokens,
    routes: createWorkflowsRoutes(service, {
      ...(options.tokens ? { tokens: options.tokens } : {}),
      ...(options.tokenAudit ? { audit: options.tokenAudit } : {}),
    }),
    eventWorker,
  };
}
