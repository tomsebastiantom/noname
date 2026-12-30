import type { ActorType, WriteAudit } from "@noname/auth";
import type {
  AgentDraftKind,
  AgentDraftStatus,
  CursorPage,
  LlmFunding,
  LlmModelRef,
} from "@noname/contracts";
import type { ServiceAccountKey } from "../../kernel/auth/zitadel-token";
import type { TraceContext } from "../traces";
import type { CanonicalMessage } from "./native/types";
import type { AgentListPageQuery, AgentReviewQueuePageQuery } from "./pagination";

export interface TaskAuditRecord {
  actorType: ActorType;
  actorId: string;
  onBehalfOf: string | null;
  at: Date;
}

export type AgentTaskType =
  | "generate_layout"
  | "generate_content"
  | "generate_aggregate_type"
  | "analyze_analytics"
  | "orchestrate";

export type AgentTaskStatus =
  "pending" | "running" | "awaiting_approval" | "completed" | "failed" | "approved" | "rejected";

/** Typed terminal outcome recorded on the task output (AR-D1). No free-text classification. */
export type AgentTaskOutcomeCode =
  | "completed"
  | "failed"
  | "approval_rejected"
  | "approval_timeout"
  | "cancelled"
  | "timeout"
  | "budget_exhausted"
  | "killed"
  | "max_steps"
  | "action_ceiling";

export interface AgentTaskOutcome {
  status: "completed" | "failed";
  code: AgentTaskOutcomeCode;
  reason?: string | null;
  /** The executor's structured stop reason when it stopped by one (token/action/steps). */
  stoppedReason?: string | null;
  /** The real terminal instant (immutable; later review edits to `updatedAt` do not move it). */
  finishedAt?: string | null;
}

export interface AgentTaskDTO {
  id: string;
  orgId: string;
  type: AgentTaskType;
  status: AgentTaskStatus;
  prompt: string;
  input: Record<string, unknown>;
  output: Record<string, unknown> | null;
  error: string | null;
  model: string | null;
  /**
   * LLM attribution (RFC-LLM-PROVIDER-KEYS-MODELS-AND-LIMITS §5.4, §6.4): the provider row, credential
   * and funding source that paid for the run. `model` is the model id; the three columns are persisted
   * at run creation from the resolved selection and updated to the winning attempt's attribution at
   * completion. Tenant-facing routes redact a platform-funded credential id (routing state).
   */
  providerId: string | null;
  credentialId: string | null;
  funding: LlmFunding | null;
  tokens: number | null;
  registeredAgentId: string | null;
  createdBy: TaskAuditRecord | null;
  approvedBy: TaskAuditRecord | null;
  rejectedBy: TaskAuditRecord | null;
  createdAt: Date;
  updatedAt: Date;
  /** When the current run last reported progress (SRV-EX-01); null before it starts. */
  heartbeatAt: Date | null;
  /** Run budget state fact: `blocked` (admission refused before claim) or `stopped` (token/action ceiling). */
  usageBudgetState?: "ok" | "warned" | "blocked" | "stopped" | null;
  /** The kill switch that stopped the run before it started (F2); null when nothing stopped it. */
  killSwitch?: "tenant" | "agent" | null;
}

export interface CreateAgentTaskInput {
  type: AgentTaskType;
  prompt: string;
  input?: Record<string, unknown>;
  registeredAgentId?: string | null;
  /**
   * The composer's explicit run choice (LLM RFC §6.4): a structured model reference and an optional
   * BYOK credential id, already shape-validated at the route. The service resolves it through `llm`
   * selection against the effective policy (typed 400/409/429 on refusal) and pins the result on the
   * run.
   */
  requestedModel?: LlmModelRef | null;
  requestedCredentialId?: string | null;
  /**
   * The acting human the run is attributed to (user/member policy scope). The route passes the
   * authenticated starter; a workflow child inherits its parent run's actor user. Null for an
   * engine/service-started run with no user context.
   */
  starterUserId?: string | null;
  /**
   * AR-D1: a workflow agent-step child is created with a deterministic id so a retried dispatch
   * finds the same child instead of creating a second one.
   */
  id?: string;
  /** AR-D1: the workflow run that owns this agent child. */
  parentRunId?: string | null;
  /** AR-D1: the catalogue agent type the workflow step named (no registration required). */
  agentType?: string | null;
  /** AR-D1: the child's tool allowlist (the catalogue ceiling ∩ any registration). */
  allowedTools?: readonly string[];
  /**
   * AR-D1: the parent run's recorded permissions for the child's authority snapshot. The child
   * grant can only narrow the parent's snapshot; this never replaces the A1 intersection.
   */
  runPermissions?: readonly string[];
  /** AR-D1: the delegating user inherited from the parent run (null for engine/token starts). */
  delegatorUserId?: string | null;
  /**
   * AR-D1 reconciliation: the run-tree child row + envelope already exist (created by a previous
   * attempt that failed before the task insert). Skip `runTree.create` and only insert the task.
   */
  runRefAlreadyCreated?: boolean;
}

export interface AgentTaskFilters {
  status?: AgentTaskStatus;
  type?: AgentTaskType;
  /**
   * Restrict the page to tasks of registered agents this user owns. The store applies it as a
   * query predicate (a subquery), never as an in-memory row filter after a broad read.
   */
  ownerUserId?: string;
  /** Internal callers that already hold an explicit agent-id allow-list. */
  registeredAgentIds?: string[];
  /** Matches `input.targetLayoutDocumentId` (editor agent thread restore). */
  targetLayoutDocumentId?: string;
}

/** A task list row with its exact sort key (`to_char(created_at, ...US)`) for the cursor position. */
export type AgentTaskListRow = AgentTaskDTO & { cursorCreatedAt: string };

/** Effect classes a concrete guarded call can be approved for (legacy is migration-only). */
export type AgentApprovalEffectValue = "external_effect" | "live_write" | "legacy";

/** One concrete guarded call to store at park time: provider call id + canonical args hash. */
export interface ApprovalParkItemInput {
  tool: string;
  toolCallId: string;
  argsHash: string;
  /** The parsed/validated concrete arguments; executed from here on resume, not from model re-emission. */
  args: unknown;
  argsPreview: Record<string, unknown>;
  effect: "external_effect" | "live_write";
}

/** One park creates one request with these items. */
export interface ApprovalParkInput {
  items: ApprovalParkItemInput[];
  /** The run trace context at park time; the decision span is parented under it. */
  traceContext?: TraceContext | null;
  /** The canonical transcript up to the parked model response (durable resume state). */
  transcript?: readonly CanonicalMessage[] | null;
  /** Cumulative tool calls already used by this run before the park (action ceiling continuity). */
  toolCallsUsed?: number;
  createdBy?: string | null;
  expiresAt?: Date | null;
}

export interface AgentApprovalItemDTO {
  id: string;
  requestId: string;
  orgId: string;
  taskId: string;
  tool: string;
  toolCallId: string;
  argsHash: string;
  args: unknown | null;
  argsPreview: Record<string, unknown>;
  effect: AgentApprovalEffectValue;
  decision: "pending" | "approved" | "rejected" | "expired";
  decidedBy: string | null;
  decidedAt: Date | null;
  reason: string | null;
  createdAt: Date;
}

export interface AgentApprovalRequestDTO {
  id: string;
  orgId: string;
  taskId: string;
  runId: string;
  status: "pending" | "partially_decided" | "resolved" | "cancelled" | "expired";
  createdAt: Date;
  resolvedAt: Date | null;
  expiresAt: Date | null;
  traceId: string | null;
  spanId: string | null;
  traceRootRunId: string | null;
  traceParentRunId: string | null;
  createdBy: string | null;
  /** Durable resume payload (canonical transcript up to the parked model response). */
  transcript: unknown;
  consumedAt: Date | null;
  items: AgentApprovalItemDTO[];
}

export interface ApprovalDecisionInput {
  itemId: string;
  decision: "approved" | "rejected";
  reason?: string | null;
}

export interface DecideApprovalRequestInput {
  orgId: string;
  taskId: string;
  requestId: string;
  /** Explicit item decisions; empty means `mode` applies to every pending item. */
  decisions: ApprovalDecisionInput[];
  mode?: "explicit" | "approveAll" | "rejectAll";
  actorId: string;
  now?: Date;
}

export interface DecideApprovalRequestResult {
  request: AgentApprovalRequestDTO;
  /** True only when this call resolved the fully-decided request AND won the task resume CAS. */
  resumed: boolean;
  resumedTask: AgentTaskDTO | null;
  /** Items newly decided by this call (the only items that earn an approval span). */
  decidedItemIds: string[];
  /** True when the request was already terminal and every requested decision matched a recorded one. */
  idempotent: boolean;
}

/**
 * AR-AA1 durable resume claim: the latest resolved, not-yet-consumed request of a run, claimed
 * atomically (consumed_at CAS) by the owning execution. Only this execution may execute its
 * approved items; a stale reclaim/retry gets null and can never reuse the decision.
 */
export interface ApprovalResumeClaim {
  requestId: string;
  transcript: CanonicalMessage[];
  /** Cumulative tool calls used by earlier executions of this run, restored into the loop. */
  toolCallsUsed: number;
  items: AgentApprovalItemDTO[];
}

export interface AgentReviewRequestDTO {
  id: string;
  orgId: string;
  runId: string;
  draftIds: string[];
  requestedBy: string;
  requestedAt: Date;
  status: "open" | "resolved";
  note: string | null;
}

export interface CreateAgentReviewRequestInput {
  runId: string;
  draftIds: string[];
  requestedBy: string;
  note?: string | null;
  requestedAt?: Date;
}

/** The minimal draft fact a queue classification needs; the page route loads the full draft later. */
export interface AgentReviewQueueCandidateDraft {
  id: string;
  kind: AgentDraftKind;
  status: AgentDraftStatus;
}

/**
 * One open review request with just the facts needed to decide viewer visibility and section,
 * without loading full task/draft projections or computing diffs. `run` is null when the run row
 * is absent, which the queue omits just like a missing task.
 */
export interface AgentReviewQueueCandidate {
  request: AgentReviewRequestDTO;
  /** Exact UTC microsecond `requested_at` literal; the keyset tie-in for `requestedAt DESC, id DESC`. */
  cursorRequestedAt: string;
  run: {
    status: AgentTaskStatus;
    registeredAgentId: string | null;
    createdBy: TaskAuditRecord | null;
  } | null;
  /** Owner of the run's registered agent, when that agent row exists in the org. */
  agentOwnerUserId: string | null;
  /** Drafts of the run selected by `request.draftIds`, with kind/status for classification. */
  selectedDrafts: AgentReviewQueueCandidateDraft[];
}

export interface AgentTaskStorage {
  create(orgId: string, input: AgentTaskDTO): Promise<AgentTaskDTO>;
  findById(orgId: string, id: string): Promise<AgentTaskDTO | null>;
  /** Returns at most `limit + 1` rows in `createdAt DESC, id DESC` order, keyset after `position`. */
  list(
    orgId: string,
    filters: AgentTaskFilters | undefined,
    page: AgentListPageQuery,
  ): Promise<AgentTaskListRow[]>;
  update(orgId: string, id: string, patch: Partial<AgentTaskDTO>): Promise<AgentTaskDTO>;
  /**
   * AR-D1/SRV: atomically claim a pending task for this worker (`pending → running`) and
   * start its heartbeat. Returns null when another worker already claimed it or it is terminal.
   */
  claimPending(orgId: string, id: string): Promise<AgentTaskDTO | null>;
  /**
   * CAS update while the task is still `running` (`... WHERE status = 'running'`). A worker
   * completion/failure loses to a concurrent cancel/timeout and must not overwrite its outcome.
   */
  updateRunning(
    orgId: string,
    id: string,
    patch: Partial<AgentTaskDTO>,
  ): Promise<AgentTaskDTO | null>;
  /**
   * AR-D1/F2: conditional stop for an active task (`status IN ('pending','running')`). A
   * concurrent claim/completion wins over the stop; only a returned row means this writer won
   * and may notify.
   */
  failActive(orgId: string, id: string, patch: Partial<AgentTaskDTO>): Promise<AgentTaskDTO | null>;
  /**
   * Record that a running task is still being worked on (SRV-EX-01).
   *
   * Without a heartbeat a task whose worker died is indistinguishable from a slow one, so nothing may safely claim it again.
   */
  heartbeat(orgId: string, id: string): Promise<void>;
  /**
   * Turn abandoned runs back into claimable work, and return what was reclaimed.
   *
   * "Abandoned" means `running` with a heartbeat older than the window. A row with **no** heartbeat is not reclaimed here: it never started, and deciding what to do with
   * the backlog is a separate act from reclaiming a live claim.
   */
  reclaimStale(olderThan: Date, limit?: number): Promise<AgentTaskDTO[]>;
  /**
   * Park a running run and store one approval request with one item per concrete guarded call
   * (AR-AA1). CAS `running → awaiting_approval` first, then insert the request and its items in
   * the same transaction; returns false when the run was cancelled/timed out concurrently (no
   * request is written).
   */
  parkForApproval(orgId: string, taskId: string, park: ApprovalParkInput): Promise<boolean>;
  /** All approval requests for a run, newest first, items in creation order. */
  listApprovalRequests(orgId: string, taskId: string): Promise<AgentApprovalRequestDTO[]>;
  /** One request of a run; null when it does not belong to that org/task. */
  findApprovalRequest(
    orgId: string,
    taskId: string,
    requestId: string,
  ): Promise<AgentApprovalRequestDTO | null>;
  /**
   * Record decisions in one transaction. Items in one request are decided together; when every
   * item is decided the request resolves and the single task resume CAS runs in that transaction.
   * Conflicting/unknown/late decisions throw coded DomainErrors (409/404).
   */
  decideApprovalRequest(input: DecideApprovalRequestInput): Promise<DecideApprovalRequestResult>;
  /** Cancel/expire open requests for a task; pending items become expired. Returns rows changed. */
  expireApprovalRequestsForTask(
    orgId: string,
    taskId: string,
    status: "cancelled" | "expired",
  ): Promise<number>;
  /**
   * Atomically claim the latest resolved, not-yet-consumed approval request of a run for the
   * owning execution. Sets `consumed_at` (WHERE consumed_at IS NULL) and returns its transcript
   * and decided items; null when there is none (fresh run, or a stale retry after consumption).
   */
  claimApprovalResume(orgId: string, taskId: string): Promise<ApprovalResumeClaim | null>;
  /**
   * AR-D1: terminalize a still-active agent child with a typed error, CAS-style. Returns null when
   * the child is already terminal, so a timeout/cancel cannot overwrite a completed run.
   */
  cancelActive(
    orgId: string,
    taskId: string,
    error: string,
    outcome?: AgentTaskOutcome,
  ): Promise<AgentTaskDTO | null>;
  /** A run's open review request, if any. */
  findOpenReviewRequest(orgId: string, runId: string): Promise<AgentReviewRequestDTO | null>;
  /**
   * At most `page.limit + 1` open review requests for the org in `requestedAt DESC, id DESC` order,
   * keyset after `page.position`, with the lightweight run/draft facts the viewer-scoped queue
   * classification needs. No full task/draft projections and no diffs.
   */
  listReviewQueueCandidates(
    orgId: string,
    page: AgentReviewQueuePageQuery,
  ): Promise<AgentReviewQueueCandidate[]>;
  /** Create an open review request for a run/draft set. */
  createReviewRequest(
    orgId: string,
    input: CreateAgentReviewRequestInput,
  ): Promise<AgentReviewRequestDTO>;
  /** Resolve open review requests of a run (all drafts terminal). */
  resolveReviewRequestsForRun(orgId: string, runId: string): Promise<number>;
}

export interface AgentService {
  create(orgId: string, input: CreateAgentTaskInput, audit?: WriteAudit): Promise<AgentTaskDTO>;
  list(
    orgId: string,
    filters: AgentTaskFilters,
    page: AgentListPageQuery,
  ): Promise<CursorPage<AgentTaskDTO>>;
  get(orgId: string, id: string): Promise<AgentTaskDTO | null>;
  approve(orgId: string, id: string, audit?: WriteAudit): Promise<AgentTaskDTO>;
  reject(orgId: string, id: string, audit?: WriteAudit): Promise<AgentTaskDTO>;
}

/** One agent row as ZITADEL provisioning needs it. */
export type ZitadelAgentRow = {
  id: string;
  slug: string;
  zitadelAgentUserId: string | null;
};

/**
 * Port: ZITADEL machine-user provisioning for agents. Adapter: `zitadel-provisioning.ts`, constructed
 * by the composition root (`bootstrap.ts`). It returns the user id instead of taking a persistence
 * callback, so persistence policy stays in the registry service that owns the storage.
 */
export type AgentProvisionerPort = {
  ensureAgentActor(
    agent: ZitadelAgentRow,
  ): Promise<{ key: ServiceAccountKey; zitadelUserId: string }>;
  deprovisionAgentActor(agent: { id: string; zitadelAgentUserId: string | null }): Promise<void>;
};
