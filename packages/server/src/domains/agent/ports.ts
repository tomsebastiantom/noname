import type { ActorType, WriteAudit } from "@noname/auth";
import type { CursorPage } from "@noname/contracts";
import type { ServiceAccountKey } from "../../kernel/auth/zitadel-token";
import type { TraceContext, TraceSpanRef } from "../traces";
import type { AgentListPageRequest } from "./pagination";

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
  | "pending"
  | "running"
  | "awaiting_approval"
  | "completed"
  | "failed"
  | "approved"
  | "rejected";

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
  tokens: number | null;
  registeredAgentId: string | null;
  createdBy: TaskAuditRecord | null;
  approvedBy: TaskAuditRecord | null;
  rejectedBy: TaskAuditRecord | null;
  createdAt: Date;
  updatedAt: Date;
  /** When the current run last reported progress (SRV-EX-01); null before it starts. */
  heartbeatAt: Date | null;
  /** How the spend policy judged this run (SRV-EX-09); null before it runs. */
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

export interface ToolApprovalDTO {
  id: string;
  taskId: string;
  tool: string;
  decision: "approved" | "rejected";
  reason: string | null;
  actorId: string;
  createdAt: Date;
}

/** A decision row with its exact sort key (`to_char(created_at, ...US)`) for the cursor position. */
export type ToolApprovalListRow = ToolApprovalDTO & { cursorCreatedAt: string };

/** One model tool call a parked run is waiting on; `synthetic` is the explicit pre-model marker. */
export interface ParkedApprovalToolCall {
  toolName: string;
  toolCallId: string;
  /** True only for the explicit pre-model marker; never a provider call id. */
  synthetic?: boolean;
  /** Park-time E1 approval span ref (startedAt = parkedAt), resumed and closed at the decision. */
  spanRef?: TraceSpanRef;
}

/** The reserved `output.__approvalPark` record; no second approval model or schema. */
export interface ApprovalParkRecord {
  /** ISO-8601 instant the run parked; the approval span's real start. */
  parkedAt: string;
  /** The run's trace context at park time (the approval span's parent context). */
  trace?: TraceContext;
  toolCalls: ParkedApprovalToolCall[];
}

export interface AgentTaskStorage {
  create(orgId: string, input: AgentTaskDTO): Promise<AgentTaskDTO>;
  findById(orgId: string, id: string): Promise<AgentTaskDTO | null>;
  /** Returns at most `limit + 1` rows in `createdAt DESC, id DESC` order, keyset after `position`. */
  list(
    orgId: string,
    filters: AgentTaskFilters | undefined,
    page: AgentListPageRequest,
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
   * Record a human decision for one tool on one run (SRV-EX-08). A second decision for the same pair replaces the first.
   */
  recordToolApproval(input: {
    orgId: string;
    taskId: string;
    tool: string;
    decision: "approved" | "rejected";
    reason?: string | null;
    actorId: string;
  }): Promise<ToolApprovalDTO>;
  /** The current decision row for one (task, tool), if any; decision trace emission is idempotent on it. */
  findToolApproval(orgId: string, taskId: string, tool: string): Promise<ToolApprovalDTO | null>;
  /** Tokens this org spent since an instant (SRV-EX-09's period aggregate). */
  sumTokensSince(orgId: string, since: Date): Promise<number>;
  /**
   * Tokens this org spent on runs of one **catalogue type** since an instant (F4 §5.4).
   *
   * A per-agent monthly budget needs a per-agent spend. Reading the org aggregate and calling it "this agent's spend"
   * would let one chatty automation exhaust an analyst's budget — the exact failure the per-agent policy exists to
   * prevent. The type is a property of the registration, so this is one join, not a stored duplicate.
   */
  sumTokensSinceForAgentType(orgId: string, since: Date, agentType: string): Promise<number>;
  /**
   * Park a running run that is waiting for a human decision about these tools (SRV-EX-08).
   * CAS `running → awaiting_approval`; returns false when the run was cancelled/timed out
   * concurrently (the caller must stop, not park).
   */
  parkForApproval(
    orgId: string,
    taskId: string,
    tools: string[],
    park?: ApprovalParkRecord,
  ): Promise<boolean>;
  /** Resume a parked run once nothing it needs is outstanding: back to `pending`, claimable again. */
  resumeFromApproval(orgId: string, taskId: string): Promise<AgentTaskDTO | null>;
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
  /** The tool names a person has approved for this run — exactly what the executor may use. */
  approvedTools(orgId: string, taskId: string): Promise<string[]>;
  /**
   * At most `limit + 1` decisions for a run, newest first (`createdAt DESC, id DESC`), strictly
   * after `page.position`. The HTTP list pages this; no caller reads the table unbounded.
   */
  listToolApprovals(
    orgId: string,
    taskId: string,
    page: AgentListPageRequest,
  ): Promise<ToolApprovalListRow[]>;
  /**
   * The rejected tools among a caller-supplied bounded tool list (the guarded catalogue tools).
   * Used when resuming a parked run: the answer is bounded by `tools.length`, never by history.
   */
  rejectedTools(orgId: string, taskId: string, tools: readonly string[]): Promise<string[]>;
}

export interface AgentService {
  create(orgId: string, input: CreateAgentTaskInput, audit?: WriteAudit): Promise<AgentTaskDTO>;
  list(
    orgId: string,
    filters: AgentTaskFilters,
    page: AgentListPageRequest,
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
