import type {
  WorkflowDocumentRow,
  WorkflowRunEventRow,
  WorkflowRunRow,
  WorkflowRunSummary,
} from "../ports";
import { publicRunFacts } from "../runner";

/**
 * The client-facing shapes (A3 §4): what a caller may read, chosen field by field.
 *
 * The run row is a **server** type and says so: it carries `leaseToken`, `leaseExpiresAt` and the starting
 * actor's `actorPermissions`, and its `facts` jsonb also holds the runner's own bookkeeping
 * (`__foreachCursor`, `__subWorkflow`). None of that is a client fact — a lease token is a claim any worker could
 * take the run with, and a permission list is the tenant's authorization model, not a run's output.
 *
 * Why a whitelist here rather than "the contract strips them":
 *
 * - zod's object schema strips unknown keys, so a client that parses is safe *today*, but the wire still carries
 *   them — a proxy log, an error report or a `curl` shows the lease. The leak is the response, not the parse.
 * - `facts` is a free-form record in the DTO (the step grammar is the server's), so nothing structural removes a
 *   reserved key from it. It is stripped here, and the contract refuses one that survives
 *   (`WORKFLOW_RESERVED_FACT_KEYS`) — belt and braces, and the test that proves it is
 *   `http/projection.test.ts`.
 *
 * The whitelist is deliberate: a column added to the row later is **not** published by accident. Adding one to a
 * response is an edit to this file (and to the contract), which is the review a new client fact should get.
 */

/** A workflow document as the builder/agent reads it: the pinned body and the version lifecycle. */
export function projectDocument(row: WorkflowDocumentRow) {
  return {
    id: row.id,
    orgId: row.orgId,
    workflowId: row.workflowId,
    name: row.name,
    version: row.version,
    status: row.status,
    document: row.document,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    publishedAt: row.publishedAt,
    source: row.source,
  };
}

/** One workflow item, one row: the identity and display label plus every version newest first. */
export function projectWorkflow(view: import("../ports").WorkflowView) {
  return {
    id: view.id,
    orgId: view.orgId,
    name: view.name,
    createdBy: view.createdBy,
    createdAt: view.createdAt,
    updatedAt: view.updatedAt,
    source: view.source,
    seedKey: view.seedKey,
    versions: view.versions.map(projectDocument),
  };
}

/** One standard cursor page of workflow items; the detail/workflow shape of each item is unchanged. */
export function projectWorkflowList(page: {
  items: readonly import("../ports").WorkflowView[];
  nextCursor: string | null;
}) {
  return { items: page.items.map(projectWorkflow), nextCursor: page.nextCursor };
}

/**
 * A retirement's answer: the version, projected, plus its **blast radius** — the published workflows that call it by
 * name and will therefore re-resolve it at their next `workflow` step (RFC-WORKFLOW-005 §D3).
 *
 * The count is part of the response rather than a log line because it is the operator's decision input: "retire the bad
 * v2" is easy to say and has consequences in another workflow's next run.
 */
export function projectRetireResult(result: {
  definition: WorkflowDocumentRow;
  callers: { published: number; names: string[] };
}) {
  return {
    definition: projectDocument(result.definition),
    callers: { published: result.callers.published, names: result.callers.names },
  };
}

/**
 * A run read: the lifecycle, the current step, the caller's own `input`, the public `facts`, and the wait it is
 * parked on. `parentRunId`/`parentStepId` are published because a sub-workflow's parent is part of the answer to
 * "what is this run" — it is not engine state, it is the run's lineage.
 *
 * The **one** place the stored column name and the wire name differ: `workflow_runs.definition_id` is the pinned
 * document id (the column keeps its name until the journal squash), while the contract publishes it as `documentId`.
 */
export function projectRun(row: WorkflowRunRow) {
  return {
    id: row.id,
    orgId: row.orgId,
    workflowId: row.workflowId,
    documentId: row.definitionId,
    name: row.name,
    version: row.version,
    driver: row.driver,
    status: row.status,
    currentStep: row.currentStep,
    facts: publicRunFacts(row.facts),
    input: row.input,
    nextStepAt: row.nextStepAt,
    awaitedEvent: row.awaitedEvent,
    attempt: row.attempt,
    stepCount: row.stepCount,
    parentRunId: row.parentRunId,
    parentStepId: row.parentStepId,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    error: row.error,
  };
}

/** A run and its timeline: the shape `GET /runs/:id` answers and every write route returns. */
export function projectRunView(view: {
  run: WorkflowRunRow;
  events: WorkflowRunEventRow[];
  waitingOn?: {
    kind: "agent";
    childRunId: string;
    reason: "running" | "awaiting_approval" | "cancelling";
  };
}) {
  return {
    run: projectRun(view.run),
    events: view.events.map(projectEvent),
    ...(view.waitingOn ? { waitingOn: view.waitingOn } : {}),
  };
}

export function projectEvent(row: WorkflowRunEventRow) {
  return {
    id: row.id,
    runId: row.runId,
    seq: row.seq,
    stepId: row.stepId,
    type: row.type,
    payload: row.payload,
    createdAt: row.createdAt,
  };
}

/** The list projection: no `facts`, no `input`, no lease columns — see `workflowRunSummaryDtoSchema`. */
export function projectRunSummary(row: WorkflowRunSummary) {
  return {
    id: row.id,
    orgId: row.orgId,
    workflowId: row.workflowId,
    documentId: row.definitionId,
    name: row.name,
    version: row.version,
    driver: row.driver,
    status: row.status,
    currentStep: row.currentStep,
    nextStepAt: row.nextStepAt,
    attempt: row.attempt,
    stepCount: row.stepCount,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    error: row.error,
  };
}

/**
 * The backlog projection.
 *
 * `parkedOnChild` is **required**, not optional: it is the only counter that distinguishes "nothing is due" from
 * "a parent is parked on a child that is not moving", and the contract now names it, so a route that drops it is a
 * contract violation rather than a quietly thinner payload (this was a regression on A4's merged surface).
 */
export function projectBacklog(backlog: {
  waiting: number;
  due: number;
  oldestWaitingAt: Date | null;
  parkedOnChild: number;
  parkedOnAgent?: number;
}) {
  return {
    waiting: backlog.waiting,
    due: backlog.due,
    oldestWaitingAt: backlog.oldestWaitingAt,
    parkedOnChild: backlog.parkedOnChild,
    ...(backlog.parkedOnAgent !== undefined ? { parkedOnAgent: backlog.parkedOnAgent } : {}),
  };
}

export function projectRunList(result: {
  items: readonly WorkflowRunSummary[];
  nextCursor: string | null;
}) {
  return { items: result.items.map(projectRunSummary), nextCursor: result.nextCursor };
}
