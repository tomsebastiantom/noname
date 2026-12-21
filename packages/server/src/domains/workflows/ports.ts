import type { PermissionName } from "@noname/auth";
import type { CommsSkipReason } from "../notifications/skip-reasons";
import type { TraceContext, TraceSpanRef } from "../traces";
import type { WorkflowDocument, WorkflowDriver } from "./document";

/** RFC-WORKFLOW-002 §2. `waiting` is the only state the scanner looks at. */
export type WorkflowRunStatus = "pending" | "running" | "waiting" | "done" | "failed" | "cancelled";

export type WorkflowDocumentStatus = "draft" | "published" | "archived";

/**
 * Where a compiled workflow document came from (DECISION-WORKFLOW-AUTHORING-UX, 2026-12-15).
 *
 * Present only on documents authored by the state-machine compiler (publish compiles every event into one
 * document). `null` is a hand-authored workflow. The source is what lets the admin group every version of one
 * state machine, mark its documents read-only, and refuse a manual create in a compiled family (and vice versa).
 */
export interface WorkflowDocumentSource {
  stateMachine: string;
  stateMachineVersion: number;
  /** The state machine event name exactly as the definition spells it. */
  event: string;
}

/** The one comparison for provenance equality: all three fields, or both sides absent. */
export function sameSource(
  left: WorkflowDocumentSource | null,
  right: WorkflowDocumentSource | null,
): boolean {
  if (left === null || right === null) return left === right;
  return (
    left.stateMachine === right.stateMachine &&
    left.stateMachineVersion === right.stateMachineVersion &&
    left.event === right.event
  );
}

/**
 * A version **without its document**: what start resolution decides on (RFC-WORKFLOW-005 §D3), and what a store answers
 * for `listDocumentVersions` so a start never transfers every historical document to pick one.
 */
export type WorkflowDocumentVersion = Pick<
  WorkflowDocumentRow,
  "id" | "orgId" | "workflowId" | "name" | "version" | "status" | "publishedAt"
>;

/** Where a generated workflow comes from: the machine + event is stable across machine versions (identity Option A). */
export interface WorkflowOrigin {
  stateMachine: string;
  event: string;
}

/** The workflow item: immutable id, free display name, versions. Identity Option A. */
export interface WorkflowRow {
  id: string;
  orgId: string;
  /** Display label only: editable, duplicates allowed. */
  name: string;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
  /** Non-null for state-machine-generated workflows; the machine version is provenance on a version, not a new workflow. */
  source: WorkflowOrigin | null;
  /** Stable seeder marker (never a display label); null for an operator-authored workflow. */
  seedKey: string | null;
}

/** A workflow and all its version rows, newest version first. */
export interface WorkflowView extends WorkflowRow {
  versions: WorkflowDocumentRow[];
}

/**
 * Self-contained keyset position for the workflow management list:
 * `[updatedAtMicros, id]`, both compared DESC.
 */
export type WorkflowListCursorPosition = readonly [updatedAtMicros: string, id: string];

export interface WorkflowListPageRequest {
  limit: number;
  position: WorkflowListCursorPosition | null;
}

/** A workflow list row plus the exact microsecond sort value the service encodes in the cursor. */
export interface WorkflowListRow extends WorkflowRow {
  cursorUpdatedAt: string;
}

export interface CreateWorkflowInput {
  orgId: string;
  name: string;
  document: WorkflowDocument;
  createdBy: string;
  /** Full provenance for a generated workflow; null for a hand-authored one. The workflow origin is derived from it. */
  source?: WorkflowDocumentSource | null;
  /** Set only by a seeder: makes its own workflow findable again without matching the display name. */
  seedKey?: string | null;
}

export interface SaveDraftInput {
  document: WorkflowDocument;
  createdBy: string;
  /** The display name carried by the saved document; it becomes the workflow's name. */
  name: string;
  /** Set only by the compile path: the machine version this draft was generated from. Manual saves never set it. */
  source?: WorkflowDocumentSource;
}

export interface WorkflowDocumentRow {
  id: string;
  orgId: string;
  workflowId: string;
  name: string;
  /** When the row was last written (the working draft's Save moves it; published rows keep their creation time). */
  updatedAt?: Date;
  version: number;
  status: WorkflowDocumentStatus;
  document: WorkflowDocument;
  createdBy: string;
  createdAt: Date;
  publishedAt: Date | null;
  /** Provenance of a compiled document; `null` for a hand-authored workflow. */
  source: WorkflowDocumentSource | null;
}

export interface AwaitedEvent {
  event: string;
  /** When the wait stops being a wait and becomes a timeout branch. */
  timeoutAt: string;
  /** The `await` step, so a resume knows which step it is completing. */
  stepId: string;
  /** Where a deadline takes the run; null means the following step. */
  onTimeout: string | null;
  /** Resolved from the step's `correlationKey`; null means "any event of this name". */
  correlationKey: string | null;
}

export interface WorkflowRunRow {
  id: string;
  orgId: string;
  workflowId: string;
  definitionId: string;
  name: string;
  version: number;
  driver: WorkflowDriver;
  status: WorkflowRunStatus;
  currentStep: string | null;
  facts: Record<string, unknown>;
  input: Record<string, unknown>;
  nextStepAt: Date | null;
  awaitedEvent: AwaitedEvent | null;
  attempt: number;
  stepCount: number;
  /**
   * Every permission name the starting actor held — kernel **and** vertical (C2/SRV-DO-05).
   *
   * One list rather than two because the stored column is one jsonb array and the two vocabularies are disjoint by
   * shape (a kernel key never contains a colon), so the export seam can split it exactly the way `reports/ports.ts`
   * already documents. An empty list (an older run) fails export closed.
   */
  actorPermissions: readonly PermissionName[];
  /** Set when this run was started by a `workflow` step; used for the depth guard. */
  parentRunId: string | null;
  parentStepId: string | null;
  /** Whoever claimed the run for this advance. A save from another token is ignored. */
  leaseToken: string | null;
  leaseExpiresAt: Date | null;
  startedAt: Date;
  finishedAt: Date | null;
  error: string | null;
}

/**
 * AR-T1: outcome of a conditional terminal transition. `written` is true only for the writer whose
 * UPDATE actually moved the row to a terminal status; `spanRef` is the root run span reference that
 * the same write removed from `__trace` (so only that winner may close it).
 */
export interface WorkflowTerminalWrite {
  written: boolean;
  row?: WorkflowRunRow;
  spanRef?: TraceSpanRef;
}

export type WorkflowRunEventType =
  | "run_started"
  | "step_started"
  | "step_completed"
  | "step_failed"
  | "send_skipped"
  | "parked"
  | "resumed"
  | "event_received"
  | "timed_out"
  | "finished"
  | "failed"
  | "budget_exhausted"
  | "cancelled";

/**
 * The `cancelled` event payload is **one shape**: `{ reason }` always present (the timeline must answer "why did this run
 * stop"), plus the cause that explains it when there is one — `stepCount` for an operator cancel, `parentRunId` for a
 * cascade, `childRunId` for a callee's cancellation. Three writers, one contract; the reader never has to guess.
 */
export interface WorkflowCancelledPayload {
  reason: string;
  stepCount?: number;
  parentRunId?: string;
  childRunId?: string;
}

export interface WorkflowRunEventRow {
  id: string;
  runId: string;
  seq: number;
  stepId: string | null;
  type: WorkflowRunEventType;
  payload: Record<string, unknown>;
  createdAt: Date;
}

/**
 * What a caller may supply when creating a definition: the row's writable columns.
 *
 * Derived from `WorkflowDocumentRow` (SRV-EX-01) so a new column is either writable here by construction or explicitly
 * excluded below — the two declarations cannot drift, which is what happened when this was restated by hand.
 */
export type CreateDocumentInput = Omit<
  WorkflowDocumentRow,
  "id" | "status" | "createdAt" | "publishedAt" | "updatedAt" | "source"
> & {
  /** Compiled-document lineage; omitted/null for a hand-authored workflow. */
  source?: WorkflowDocumentSource | null;
};

export interface CreateRunInput {
  /** Optional caller-chosen public id (AR-B1); the run-tree row must share the same id. */
  id?: string;
  orgId: string;
  workflowId: string;
  definitionId: string;
  name: string;
  version: number;
  driver: WorkflowDriver;
  currentStep: string | null;
  input: Record<string, unknown>;
  /** Set when a `workflow` step started this run. */
  parentRunId?: string | null;
  parentStepId?: string | null;
  /** Permissions the starting actor held — kernel and vertical names alike (C2). A child run inherits its parent's. */
  actorPermissions?: readonly PermissionName[];
}

export interface WorkflowRunSummary {
  id: string;
  orgId: string;
  workflowId: string;
  definitionId: string;
  name: string;
  version: number;
  driver: WorkflowDriver;
  status: WorkflowRunStatus;
  currentStep: string | null;
  nextStepAt: Date | null;
  attempt: number;
  stepCount: number;
  startedAt: Date;
  finishedAt: Date | null;
  error: string | null;
}

/** The two filters the run history and the admin overview's failed-run count share. */
export interface WorkflowRunListFilter {
  workflowId?: string;
  status?: WorkflowRunStatus;
}

/**
 * The self-contained keyset position of the run list: the exact `startedAt` value in UTC
 * microseconds (so PostgreSQL's sub-millisecond precision is not lost) plus the row id.
 * The order is `startedAt DESC, id DESC`, so both parts compare descending as a row value.
 */
export type WorkflowRunCursorPosition = readonly [startedAtMicros: string, id: string];

/**
 * The typed page request a service/adapter receives. `position` is the decoded cursor position,
 * never raw ciphertext; `limit` is the effective limit after endpoint capping.
 */
export interface WorkflowRunPageRequest {
  limit: number;
  position: WorkflowRunCursorPosition | null;
}

/**
 * A store row for the run list: the summary fields plus the exact sort value the service encodes
 * as the cursor position. The extra field is internal and never projected to the wire.
 */
export interface WorkflowRunListRow extends WorkflowRunSummary {
  cursorStartedAt: string;
}

export interface WorkflowRunStore {
  /**
   * Raw fixture seeding with a caller-chosen version. The store creates (if needed) the workflow row this version
   * belongs to from `input.workflowId`; a missing workflow is an error, not an implicit name-keyed family.
   */
  createDocument(input: CreateDocumentInput): Promise<WorkflowDocumentRow>;
  /** Internal complete reader (validators/authoring helpers), newest first. */
  listWorkflows(orgId: string): Promise<WorkflowRow[]>;
  /**
   * Management list: `updatedAt DESC, id DESC`, keyset-filtered at the store, at most
   * `limit + 1` rows. The extra row is what makes `nextCursor` factual; this never counts.
   */
  listWorkflowPage(orgId: string, page: WorkflowListPageRequest): Promise<WorkflowListRow[]>;
  getWorkflow(orgId: string, workflowId: string): Promise<WorkflowRow | null>;
  /** The stable generated-workflow identity: one workflow per (org, state machine, event), across machine versions. */
  findWorkflowByOrigin(orgId: string, origin: WorkflowOrigin): Promise<WorkflowRow | null>;
  /** A workflow and every version row (full documents), newest version first. */
  getWorkflowView(orgId: string, workflowId: string): Promise<WorkflowView | null>;
  /** Create the workflow with its first working draft (version 1). Repeating a display name is legal. */
  createWorkflow(input: CreateWorkflowInput): Promise<WorkflowView>;
  /**
   * S1: save the one working draft in place. When no draft exists (a live workflow, or one whose draft was retired) a
   * new working draft row is appended with `max(version)+1`. Published rows are never touched.
   */
  saveDraft(orgId: string, workflowId: string, input: SaveDraftInput): Promise<WorkflowView | null>;
  getDocument(orgId: string, id: string): Promise<WorkflowDocumentRow | null>;
  listDocuments(orgId: string): Promise<WorkflowDocumentRow[]>;
  /** Every version of one workflow, newest first, without its document. Start resolution runs on this. */
  listDocumentVersions(orgId: string, workflowId: string): Promise<WorkflowDocumentVersion[]>;
  markPublished(orgId: string, id: string, at: Date): Promise<WorkflowDocumentRow | null>;
  /**
   * Move a **draft or published** version to `archived` in one statement (retire/withdraw) and return the row; null
   * when it is missing or already archived. The status predicate is the CAS.
   */
  markRetired(orgId: string, id: string): Promise<WorkflowDocumentRow | null>;
  createRun(input: CreateRunInput): Promise<WorkflowRunRow>;
  /** The child run a `workflow` step already started, if any (newest first). */
  findChildRun(
    orgId: string,
    parentRunId: string,
    parentStepId: string,
  ): Promise<WorkflowRunRow | null>;
  getRun(orgId: string, id: string): Promise<WorkflowRunRow | null>;
  /**
   * Operator run list: a summary projection ordered `startedAt DESC, id DESC`, filtered and
   * keyset-restricted at the store. Returns at most `limit + 1` rows so the service can build a
   * factual `nextCursor`; it never counts the matching set.
   */
  listRuns(
    orgId: string,
    filter: WorkflowRunListFilter,
    page: WorkflowRunPageRequest,
  ): Promise<WorkflowRunListRow[]>;
  /** The exact count of matching runs for a summary metric (never part of the page response). */
  countRuns(orgId: string, filter: WorkflowRunListFilter): Promise<number>;
  saveRun(run: WorkflowRunRow): Promise<void>;
  /**
   * Move a non-terminal run to its terminal status in one conditional statement. The write strips
   * `__trace.spanRef` atomically and returns the removed ref + persisted row only when it won; a
   * losing writer (e.g. a concurrent cancel) gets `{ written: false }` and must not close a span.
   */
  saveTerminalRun(run: WorkflowRunRow): Promise<WorkflowTerminalWrite>;
  listDueRuns(now: Date, limit: number): Promise<WorkflowRunRow[]>;
  /**
   * Atomically take up to `limit` due runs: `FOR UPDATE SKIP LOCKED` in Postgres, so N workers can
   * sweep concurrently without seeing each other's rows. `perTenantCap` keeps one tenant's backfill
   * from taking every slot in the batch.
   */
  claimDueRuns(
    now: Date,
    limit: number,
    leaseMs: number,
    perTenantCap?: number,
  ): Promise<WorkflowRunRow[]>;
  /**
   * Claim one specific run for an immediate advance — a waiting run (manual resume, a due-run claim by id) or a `pending`
   * run (the first inline tick: `startRun` and a `workflow` step's child both take the lease before advancing, so a crash
   * leaves a `running` row the reclaimer can take instead of an unleased one nothing can see). Null when it is not
   * claimable.
   */
  claimRun(orgId: string, id: string, now: Date, leaseMs: number): Promise<WorkflowRunRow | null>;
  /**
   * AR-F1: hand a claimed run back to `waiting` with a new due time when the shared limiter
   * denied the advance. The lease-token CAS keeps a stale worker from releasing a run another
   * worker has since reclaimed. Returns whether the release won.
   */
  releaseClaim(orgId: string, id: string, leaseToken: string, resumeAt: Date): Promise<boolean>;
  /**
   * Move a non-terminal run to `cancelled` in one statement, stripping `__trace.spanRef` atomically
   * and returning the removed ref + persisted row. `{ written: false }` when the run is missing,
   * already terminal, or another terminal writer won (e.g. a concurrent runner finish).
   */
  cancelRun(orgId: string, id: string, at: Date): Promise<WorkflowTerminalWrite>;
  /** Return runs whose lease expired (a crashed worker) to `waiting`. */
  reclaimExpiredLeases(now: Date): Promise<number>;
  /**
   * Waiting-run backlog: the number an operator alarms on before adding workers.
   *
   * `due` counts runs the deadline scanner can take; `parkedOnChild` counts the waiting runs with **no deadline** — a
   * parent parked on a `workflow` step. Those are healthy while the child is live (the child's terminal transition moves
   * them), so the counter is not alarm-worthy on its own, but a growing one with a flat `resumed` rate means child
   * workflows are not reaching a terminal state.
   */
  backlog(
    orgId: string,
    now: Date,
  ): Promise<{
    waiting: number;
    due: number;
    oldestWaitingAt: Date | null;
    parkedOnChild: number;
    /** Waiting runs parked on an agent child (AR-D1), kept separate from the workflow-child count. */
    parkedOnAgent: number;
  }>;
  /** Delete terminal runs (and their events) finished before `cutoff`. Bounded per call. */
  purgeFinishedBefore(cutoff: Date, limit: number): Promise<{ runs: number; events: number }>;
  /** Runs parked on this event (optionally one correlation key and/or one workflow name — see `deliverEvent`). */
  listWaitingForEvent(
    orgId: string,
    event: string,
    correlationKey: string | null,
    limit: number,
    workflowId?: string | null,
  ): Promise<WorkflowRunRow[]>;
  /**
   * Waiting runs parked on a child run that is already terminal — or gone (RFC-004 §7).
   *
   * A parent parked on a `workflow` step has **no deadline** (`next_step_at` null), so the due-run scanner will never
   * see it: the child's terminal transition advances the parent (the push path). This query is the crash-recovery half
   * — the window between the child's terminal write and the parent's advance — and every settlement it finds is still
   * claimed with the same CAS, so it cannot double-advance a parent the push path already took. A linked child that no
   * longer exists is returned too: the parent must fail with a named reason, not wait forever.
   */
  listParkedParentsOfTerminalChildren(limit: number): Promise<WorkflowRunRow[]>;
  /**
   * Waiting runs parked on an agent child with no deadline (AR-D1). The store cannot see
   * `agent_tasks`; the service re-reads each linked child through the agent-step port and settles
   * only terminal/gone children through the same `claimRun` CAS as the push wake.
   */
  listParkedAgentParents(limit: number): Promise<WorkflowRunRow[]>;

  /** Appends one event, assigning the next sequence number for the run inside the store. */
  appendEvent(
    runId: string,
    event: Omit<WorkflowRunEventRow, "id" | "createdAt" | "seq" | "runId">,
  ): Promise<void>;
  /**
   * A run's timeline, oldest first. `afterSeq` is an exclusive cursor and `limit` bounds the page, so a poll is a
   * page read rather than a full history read; the caller asks for one row more than the page to learn `hasMore`.
   */
  listEvents(
    orgId: string,
    runId: string,
    options?: { afterSeq?: number; limit?: number },
  ): Promise<WorkflowRunEventRow[]>;
}

/**
 * The two effects a step can have, injected rather than imported.
 *
 * The runner must not import the comms layer or the audiences domain: it is the engine, and P1's
 * acceptance is that it can be reasoned about without either. Bootstrap supplies the real ports; a
 * missing port is a recorded failure (`port not configured`), never a silent skip.
 */
export interface WorkflowRunnerPorts {
  /**
   * One send through the comms gate (COMMS-005 §3, §4). The gate's decision is a *value*: `skipped` plus the reason
   * it refused, so the run can record why nothing was delivered instead of guessing.
   */
  notify?: (
    orgId: string,
    input: {
      trigger: string;
      to: string;
      userId?: string;
      variables?: Record<string, string>;
      locale?: string;
      /** The comms channel to send on; the grammar's `inbox` is comms' `in_app` (the runner maps it). */
      channel?: WorkflowNotifyChannel;
      idempotencyKey: string;
    },
  ) => Promise<WorkflowNotifyResult>;
  /** Audience keys the user currently belongs to. */
  audienceMemberships?: (orgId: string, userId: string) => Promise<string[]>;
}

/**
 * What a `send` step may learn from `notify()` — the comms answer narrowed to the two shapes a run records.
 *
 * The skip arm requires the reason: a workflow cannot hold "skipped, reason unknown", which is what the old
 * `{ skipped?: boolean; reason?: string }` allowed by construction (COMMS-005 §5.3).
 */
export type WorkflowNotifyResult =
  | {
      skipped?: false;
      scheduled?: false;
      deliveryId?: string;
      jobId?: string;
      duplicate?: boolean;
      buffered?: boolean;
    }
  | {
      skipped?: false;
      /** Deferred into `comms_scheduled`: **no delivery id exists until it leaves**, so nothing can be awaited on one. */
      scheduled: true;
      jobId?: string;
      duplicate?: boolean;
    }
  | {
      skipped: true;
      /** The one shared vocabulary (`CommsSkipReason`): the gate's reason, a policy refusal or a transport fact. */
      reason: CommsSkipReason;
      channel?: string;
      deliveryId?: string;
      jobId?: string;
    };

/** The channel names **comms** uses (`contacts.ts`); the grammar's `inbox` is `in_app` here. */
export type WorkflowNotifyChannel = "email" | "sms" | "push" | "in_app";

/** What a `workflow` step asks the service for — the runner never touches the store for this. */
interface SubWorkflowBase {
  orgId: string;
  /** The callee, by immutable workflow id. */
  workflowId: string;
  /** The frozen display name when known (settle); messages only. */
  name?: string;
  input: Record<string, unknown>;
  parentRunId: string;
  parentStepId: string;
}

/**
 * `start` calls the callee (or continues a call a crashed tick already started); `settle` reports the state of the child
 * this parked step is linked to and **never** creates one, so a re-entered parent cannot start a second child.
 *
 * The union is deliberate: a `settle` request without a child is not representable, and that guard therefore cannot be
 * forgotten at a call site or left untested.
 */
export type SubWorkflowRequest =
  | (SubWorkflowBase & { mode: "start" })
  | (SubWorkflowBase & {
      mode: "settle";
      /** The exact child run the parked step's link points at. */
      childRunId: string;
    });

export interface SubWorkflowResult {
  runId: string;
  /** The frozen name of the callee version that was pinned, for messages. */
  workflowName?: string;
  status: WorkflowRunStatus;
  facts: Record<string, unknown>;
  error?: string;
}

export type SubWorkflowHandler = (request: SubWorkflowRequest) => Promise<SubWorkflowResult>;

/* -------------------------------------------------------------------------------------------------
 * AR-D1 — the agent step's delegation seam
 * ---------------------------------------------------------------------------------------------- */

/**
 * The child state the workflow needs. It is deliberately a projection of the real `agent_tasks`
 * row, not a second agent model: the agent domain owns creation, approvals and execution.
 */
export type AgentStepChildStatus =
  | "pending"
  | "running"
  | "awaiting_approval"
  | "completed"
  | "failed"
  | "approved"
  | "rejected";

export interface AgentStepChild {
  /** The real agent task id (also the A1 run id). `null` only for `missing`. */
  runId: string | null;
  status: AgentStepChildStatus | "missing";
  output: Record<string, unknown> | null;
  error: string | null;
  /** Drafts proposed by this child (ids only; the draft store owns detail). */
  draftIds: string[];
  killSwitch?: "tenant" | "agent" | null;
  tokens?: number | null;
  /** The trace context stored on the child input, when one was created with it. */
  trace?: TraceContext | null;
  /** When the child row was last written; used to reject a terminal write after the step deadline. */
  updatedAt?: Date | string | null;
  /** The child's typed terminal outcome (never inferred from free-text error bodies). */
  outcome?: AgentChildTerminalOutcome | null;
}

export type AgentChildTerminalOutcomeCode =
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

export interface AgentChildTerminalOutcome {
  status: "completed" | "failed";
  code: AgentChildTerminalOutcomeCode;
  reason?: string | null;
  stoppedReason?: string | null;
  /** The child's real terminal instant, used for the deadline comparison. */
  finishedAt?: string | null;
}

export interface AgentStepStartRequest {
  orgId: string;
  parentRunId: string;
  stepId: string;
  /** Deterministic child run id for `(orgId, parentRunId, stepId, attempt)`. */
  childRunId: string;
  attempt: number;
  agentType: string;
  prompt: string;
  input: Record<string, unknown>;
  /** The parent run's recorded permissions (kernel + vertical). */
  actorPermissions: readonly string[];
  /** One TraceContext for the workflow step → child → wake chain. */
  trace: TraceContext;
}

export interface AgentStepSettleRequest {
  orgId: string;
  parentRunId: string;
  stepId: string;
  childRunId: string;
}

export interface AgentStepCancelRequest {
  orgId: string;
  parentRunId: string;
  stepId: string;
  childRunId: string;
  /** A typed prefix + reason written to the child's error (`cancelled: …` / `approval_timeout: …`). */
  error: string;
}

/**
 * How the workflow domain reaches the agent domain without importing its store or running its
 * loop. Composition supplies the production implementation; tests supply a deterministic fake.
 *
 * `start` is **find-or-create**: an existing child for the deterministic id is returned, never a
 * second one. `settle` validates that the child belongs to `(parentRunId, stepId)` before reading
 * it and never creates anything.
 */
export interface AgentStepHandler {
  start(request: AgentStepStartRequest): Promise<AgentStepChild>;
  settle(request: AgentStepSettleRequest): Promise<AgentStepChild>;
  cancel(request: AgentStepCancelRequest): Promise<void>;
  /** The workflow parent of an agent child, read from the shared run tree, or null. */
  parentOf(orgId: string, childRunId: string): Promise<string | null>;
}

/**
 * The reports seam (RFC-REPORTS-001 §8). The runner does not import the reports domain; the service
 * injects a handler that creates the export and mints its link. The idempotency key is
 * `{runId}:{stepId}`, so a resumed run reuses the row instead of producing a second file.
 */
export interface ExportRequest {
  orgId: string;
  dataset: string;
  filters?: Record<string, string>;
  idempotencyKey: string;
  workflowRunId: string;
  /**
   * The run actor's permissions (SRV-DO-05): kernel **and** vertical names, as recorded at run start. The handler
   * requires `WORKFLOW_EXPORT` from this list and the reports service additionally requires the dataset's own
   * permission — including a vertical key such as `commerce:orders_view` — so a workflow cannot export data its actor
   * could not read.
   */
  actorPermissions: readonly PermissionName[];
}

export interface ExportResult {
  exportId: string;
  downloadUrl: string;
  rowCount: number;
  expiresAt: string;
}

export type ExportHandler = (request: ExportRequest) => Promise<ExportResult>;

/**
 * The reports withdrawal seam (RFC-REPORTS-001 §8 rule 3), workflows' half of the call site.
 *
 * When the gate skips the `send` that was going to carry a download link, the run records the skip and the file must
 * stop being downloadable; the reports domain owns *what* with `createExportExpiryHandler`, this domain owns *when*.
 * It is injected like every other effect so the runner never imports reports.
 */
export interface ExportExpiryInput {
  orgId: string;
  workflowRunId: string;
  /** Only the gate-skip reason exists here; `run-cancelled` belongs to the cancel path. */
  reason: "send-skipped";
  /** The one export the skipped send carried; omitted only when the run cannot name a single one. */
  exportId?: string;
}

export interface ExportExpiryOutcome {
  /** How many exports were withdrawn. `0` is the idempotent second call. */
  expired: number;
}

export type ExportExpiryHandler = (request: ExportExpiryInput) => Promise<ExportExpiryOutcome>;

/* -------------------------------------------------------------------------------------------------
 * The runtime domain's answer to "what does this retirement strand?" (round 2, P1-3)
 * ---------------------------------------------------------------------------------------------- */

/**
 * Live state machine instances pinned to one state machine version.
 *
 * "Live" means "will still try to transition": `terminalStates` are the definition's `final` states, and an instance
 * sitting in one of them is excluded. The count is a snapshot taken before the retirement's CAS, exactly like the workflow
 * callers beside it — an instance created a millisecond later is not counted.
 *
 * Structural (not an import of the runtime domain): `createStateMachineInstancePinnedCounter` in
 * `domains/runtime/adapters/postgres.ts` satisfies it, and this domain never learns the table's name.
 */
export interface StateMachineInstancePinnedCounts {
  countPinnedTo(
    orgId: string,
    stateMachine: string,
    version: number,
    terminalStates: readonly string[],
  ): Promise<number>;
}

/**
 * One state machine version a workflow version serves, and how many live instances are pinned to it.
 *
 * Under the cutover's one-run-per-transition, retiring the workflow version means each of these instances' **future**
 * transitions is refused — a live cart cannot pay. That is the blast radius RFC-WORKFLOW-005 §D3b reports for workflow
 * callers, applied to state machine instances (RFC-005 §D3b amendment, L29 round 2).
 */
export interface StateMachineRetirementBlastRadius {
  stateMachine: string;
  typeVersion: number;
  documentName: string;
  workflowVersion: number;
  instances: number;
}

/**
 * The retirement's state-machine-instance blast radius, injected by composition (it reads the runtime tables, which this domain
 * must not know).
 *
 * `forWorkflowVersion` answers for one workflow version, and its return type carries the distinction the answer needs
 * (round 3, P1-2):
 *
 * - `StateMachineRetirementBlastRadius[]` — **measured**: this is the complete answer for that document version (possibly an
 *   empty array: nothing is stranded);
 * - `null` — **not measured**: the caller cannot claim completeness (a truncated version read, a refused definition, an
 *   unreadable table). The answer must be `null` rather than a partial list, because a partial list reads as "nothing else
 *   affected".
 *
 * A missing port is `null` for the same reason: "not measured" and "nothing affected" are different answers and an operator
 * acts differently on each.
 */
export interface StateMachineRetirementBlastRadiusPort {
  forWorkflowVersion(
    orgId: string,
    workflowId: string,
    version: number,
  ): Promise<StateMachineRetirementBlastRadius[] | null>;
}
