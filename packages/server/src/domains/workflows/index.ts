import type { EventSubscriber } from "../../kernel/runtime/event-bus";
import type { WorkflowDefinitionAudit } from "./definition-audit";
import { startWorkflowDeliveryCallback } from "./delivery-callback";
import { enqueueWorkflowAdvance } from "./event-queue";
import { startWorkflowEventWorker } from "./event-worker";
import { createWorkflowsRoutes } from "./http/api";
import type {
  AggregateTypeRetirementBlastRadiusPort,
  ExportExpiryHandler,
  ExportHandler,
  WorkflowRunnerPorts,
  WorkflowRunStore,
} from "./ports";
import { createWorkflowService, type WorkflowService, type WorkflowServiceDeps } from "./service";
import type { WorkflowTokenAudit } from "./token-audit";
import type { WorkflowTokenService } from "./token-service";

export {
  type AggregateTypeDocumentResolver,
  type AggregateTypeDocumentResolverOptions,
  createAggregateTypeDocumentResolver,
  type ResolvedAggregateTypeDocument,
} from "./aggregate-type-version-map";
export {
  applyBackfillPlan,
  type BackfillAppliedDocument,
  type BackfillApplyAction,
  type BackfillApplyDeps,
  type BackfillApplyResult,
  convergenceVerdict,
  formatBackfillApplyResult,
  gateRefusal,
} from "./backfill-apply";
export {
  type AggregateTypeVersionMappingEntry,
  type AggregateTypeVersionSource,
  aggregateTypeVersionMapping,
  type BackfillGates,
  type BackfillParityResult,
  type BackfillReadDeps,
  type BackfillReadResult,
  formatBackfillReadResult,
  parityForAggregateTypeVersion,
  planBackfillOverStores,
  type WorkflowDefinitionTargetSource,
} from "./backfill-plan";
export { canonicalJson, fingerprintOf } from "./canonical";
export type {
  WorkflowCapabilities,
  WorkflowDriverCapability,
  WorkflowNotYet,
  WorkflowStepCapability,
} from "./capabilities";
export { workflowCapabilities } from "./capabilities";
export type {
  WorkflowDefinitionAudit,
  WorkflowDefinitionAuditAction,
  WorkflowDefinitionAuditEvent,
  WorkflowDefinitionAuditWriter,
} from "./definition-audit";
export {
  createEvidenceWorkflowDefinitionAudit,
  recordWorkflowDefinitionAudit,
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
  createDocumentTransitionComputer,
  type DocumentComputerDeps,
  NoTranslatedDocumentError,
  translatedTarget,
} from "./document-computer";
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
  EDITABLE_DEFINITION_STATUSES,
  isDefinitionEditable,
  isPublishableStatus,
  isRetirableStatus,
  isStartableStatus,
  isTerminalDefinitionStatus,
  mayPerform,
  nextDefinitionStatuses,
  PUBLISHABLE_DEFINITION_STATUSES,
  publishedCallersOf,
  RETIRABLE_DEFINITION_STATUSES,
  retiredCalleeMessage,
  retiredRefusalMessage,
  STARTABLE_DEFINITION_STATUSES,
  WORKFLOW_DEFINE_CAPABILITY,
  WORKFLOW_LIFECYCLE_CODES,
  WORKFLOW_READ_CAPABILITY,
  WORKFLOW_TRANSITIONS,
} from "./lifecycle";
export { createMemoryWorkflowStore } from "./memory-store";
export { type CommsNotifyFn, createWorkflowNotifyPort } from "./notify-port";
export type {
  AwaitedEvent,
  CreateDefinitionInput,
  CreateRunInput,
  ExportExpiryHandler,
  ExportExpiryInput,
  ExportExpiryOutcome,
  ExportHandler,
  WorkflowDefinitionRow,
  WorkflowDefinitionStatus,
  WorkflowDefinitionVersion,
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
export {
  awaitsEvent,
  createWorkflowService,
  ENGINE_ACTOR,
  WORKFLOW_SWEEP_LIMIT,
} from "./service";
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
  WORKFLOW_TOKEN_LIST_LIMIT,
  type WorkflowTokenDocumentStore,
  type WorkflowTokenRecord,
  type WorkflowTokenStore,
  workflowTokenRecordSchema,
} from "./token-store";
export {
  type AggregateTransitionInput,
  AggregateTypeTranslationError,
  type AggregateTypeTranslationErrorCode,
  compareCodepoints,
  type GuardEquivalence,
  type GuardTranslation,
  TRANSLATED_DISPATCH_STEP,
  TRANSLATED_EFFECT_EXPR,
  TRANSLATED_REASON_PREFIX,
  TRANSLATED_REJECTED_STEP,
  TRANSLATION_STATE_RE,
  type TranslatedAggregateType,
  type TranslatedCondition,
  type TranslatedConditionValue,
  type TranslatedDocument,
  type TranslateOptions,
  type TranslationDifference,
  type TranslationDifferenceCode,
  type TranslationReport,
  translateAggregateTypeDefinition,
  translateAggregateTypeEvent,
  translatedDocumentName,
  workflowEventName,
} from "./translate";
export {
  type BackfillAction,
  type BackfillCollision,
  type BackfillPlan,
  type BackfillSource,
  type BackfillTarget,
  formatBackfillPlan,
  type PlannedDocument,
  type PlanOptions,
  planAggregateBackfill,
  type RefusedDefinition,
} from "./translate-backfill";
export {
  type AggregateTable,
  type AggregateTransitionRow,
  aggregateTypeTable,
  type CompareOptions,
  compareTranslation,
  type ExtractedGuard,
  type ExtractedTable,
  type ExtractedTransitionRow,
  extractTranslatedTable,
  formatParityReport,
  type ParityCheck,
  type ParityDifference,
  ParityExtractionError,
  type ParityReport,
  type ParityRow,
} from "./translate-parity";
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
   * Where definition **publish/retire** is recorded (RFC-WORKFLOW-005 §D6). Absent means the lifecycle surface is
   * unaudited and a production deployment logs a warning at route construction.
   */
  definitionAudit?: WorkflowDefinitionAudit;
  /**
   * The runtime half of a retire's blast radius (RFC-WORKFLOW-005 §D3b amendment; review P1-5).
   *
   * An archived document strands every aggregate instance pinned to the version it serves, and `publishedCallersOf` counts only
   * *workflow* callers. Composition supplies
   * `createAggregateTypeRetirementBlastRadius({ sources, workflowDefinitions, guards, instances })`
   * (`composition/runtime.ts`); absent, a retire answers `aggregateInstances: null` — "not measured" — never an empty list.
   */
  aggregateInstances?: AggregateTypeRetirementBlastRadiusPort;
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
    ...(options.aggregateInstances ? { aggregateInstances: options.aggregateInstances } : {}),
  } satisfies WorkflowServiceDeps);
  // The event worker lives with the service it drives: the route enqueues, this drains (SRV-EX-12).
  const eventWorker = startWorkflowEventWorker(service);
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
      ...(options.definitionAudit ? { lifecycleAudit: options.definitionAudit } : {}),
    }),
    eventWorker,
  };
}
