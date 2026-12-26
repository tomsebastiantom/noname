import { randomUUID } from "node:crypto";
import type { PermissionName } from "@noname/auth";
import type { CursorPage } from "@noname/contracts";
import { NotFoundError, ValidationError } from "../../kernel/errors/domain-error";
import {
  type CursorCodec,
  cursorCodecFromEnv,
  InvalidCursorError,
  pageCursorFingerprint,
  pageFromRows,
} from "../../kernel/http/pagination";
import { currentRequestId } from "../../kernel/http/request-context";
import { isTerminalWorkflowStatus } from "../../kernel/run/status";
import {
  recordAgentChildWake,
  recordRuntimeLeaseReclaims,
  recordWorkflowResumeAdvance,
  recordWorkflowResumeClaim,
  recordWorkflowResumeSweep,
} from "../../kernel/runtime/metrics";
import {
  noteRuntimeBackoff,
  type RuntimeLease,
  type TenantRuntimeLimiter,
} from "../../kernel/runtime/redis-limiter";
import { logLine } from "../../platform/logger";
import { noteSwallowed } from "../../platform/swallowed";
import type { HandlerRunTree } from "../run-tree/handler";
import type { RunActor } from "../run-tree/types";
import { createChildSpanContext, type TraceSpanHandle, type TraceStore } from "../traces";
import {
  agentLinks,
  agentStepChildRunId,
  isTerminalAgentChildStatus,
  readAgentLink,
} from "./agent-step";
import {
  recordWorkflowDocumentAudit,
  type WorkflowDocumentAudit,
  type WorkflowDocumentAuditEvent,
} from "./definition-audit";
import { validateWorkflowDocument, type WorkflowDriver, type WorkflowIssue } from "./document";
import {
  decideStartTarget,
  isPublishableStatus,
  isStartableStatus,
  isTerminalDocumentStatus,
  mayPerform,
  type PublishedCallers,
  publishedCallersOf,
  retiredCalleeMessage,
  retiredRefusalMessage,
  WORKFLOW_LIFECYCLE_CODES,
  type WorkflowActor,
  type WorkflowTransition,
} from "./lifecycle";
import {
  type AgentStepChild,
  type AgentStepHandler,
  type ExportExpiryHandler,
  type ExportHandler,
  type StateMachineRetirementBlastRadius,
  type StateMachineRetirementBlastRadiusPort,
  type SubWorkflowInput,
  type SubWorkflowResult,
  sameSource,
  type WorkflowDocumentRow,
  type WorkflowDocumentSource,
  type WorkflowListCursorPosition,
  type WorkflowListPageQuery,
  type WorkflowListRow,
  type WorkflowRunCursorPosition,
  type WorkflowRunEventRow,
  type WorkflowRunListFilter,
  type WorkflowRunListRow,
  type WorkflowRunnerPorts,
  type WorkflowRunPageQuery,
  type WorkflowRunRow,
  type WorkflowRunStore,
  type WorkflowRunSummary,
  type WorkflowView,
} from "./ports";
import { endWorkflowRunTrace } from "./run-trace";
import { advance, publicRunFacts, readSubWorkflowLink, subWorkflowLinks } from "./runner";

/**
 * WORKFLOW P1 — the service around `advance()`.
 *
 * Three rules shape it:
 *
 * 1. **A run pins a published version.** `startRun` resolves the newest *startable* version (published and not retired,
 *    RFC-WORKFLOW-005) and copies it onto the run; a later publish or retirement cannot change a run in flight, and a
 *    run that already pinned a version keeps reading it after that version is retired.
 * 2. **Publishing validates with the same function the route exposes.** There is no second gate.
 * 3. **A run is started by creating it, then advancing it.** The create is what makes it durable; the
 *    advance is what makes it useful.
 *
 * The lifecycle itself — states, transitions, capabilities, which states a start may pin — is `lifecycle.ts`, so this
 * file calls rules instead of re-stating them.
 */

export type WorkflowOperation<T> =
  | { ok: true; value: T }
  | {
      ok: false;
      status: number;
      error: string;
      /**
       * A discriminator for a refusal a caller must branch on (CON-04). Present only where the reason changes what the
       * caller does — a retirement is not a "not found" — and absent otherwise, where the status-derived code is right.
       */
      code?: string;
      issues?: WorkflowIssue[];
    };

export interface WorkflowRunView {
  run: WorkflowRunRow;
  events: WorkflowRunEventRow[];
  /**
   * Derived, never stored: a parent parked on an agent child says why it is waiting by reading
   * the child's current status (`running` / `awaiting_approval` / `cancelling`).
   */
  waitingOn?: {
    kind: "agent";
    childRunId: string;
    reason: "running" | "awaiting_approval" | "cancelling";
  };
  /**
   * Whether the run's timeline continues past `events`.
   *
   * Only the timeline route pages (`GET /runs/:id/events`, `afterSeq`/`limit`); the run read answers the page the
   * caller asked for, so a run view over a long history says whether it is complete rather than implying it is.
   */
  hasMoreEvents: boolean;
}

export interface StartRunInput {
  /** The workflow to start, by immutable id. Its newest startable published version is pinned. */
  workflowId: string;
  input?: Record<string, unknown>;
  driver?: WorkflowDriver;
}

/**
 * The engine seam's start input (RFC-WORKFLOW-006 §7 step 5).
 *
 * Deliberately **pinned by `definitionId`**, not by name: `startRun` resolves the newest startable version, so an aggregate
 * instance pinned to v1 would execute v2 after a publish. A caller that already knows which version it means — the
 * cutover, which carries the instance's pinned version — names it, and nothing can move it.
 */
export interface EngineStartRunInput {
  /** The exact `workflow_documents.id` to pin. A later publish of the same name cannot move this run. */
  definitionId: string;
  input?: Record<string, unknown>;
  driver?: WorkflowDriver;
}

/**
 * The actor a run started by the engine records. One value, so two call sites cannot spell it differently — and **frozen**
 * (round 2, Standards P2-5): it is an input to an authorization decision (`mayPerform("start", ENGINE_ACTOR)`), so a caller
 * that mutated it would widen or break the engine's grant for the whole process.
 */
export const ENGINE_ACTOR: WorkflowActor = Object.freeze({ kind: "engine", id: "engine" });

/**
 * The shared run-tree actor for a workflow start (AR-B1).
 *
 * A human start delegates the run to that user; an agent identity is an internal agent; a scoped
 * workflow token and the engine are system principals with no user or agent identity. All three
 * execute internally (steps run on the server), so the run channel is always `internal`.
 */
function workflowRunActor(actor: WorkflowActor): RunActor {
  if (actor.kind === "human") return { userId: actor.id, channel: "internal" };
  if (actor.kind === "agent") {
    return { agent: { kind: "internal", id: actor.id }, channel: "internal" };
  }
  return { channel: "internal" };
}

/**
 * The shape of `workflow_documents.id` (`uuid` in Postgres).
 *
 * Checked before the read (round 2, Standards P2-6): a malformed id reached the SQL comparison and surfaced as a 500 from the
 * uuid cast. "That id is not a definition" is a 404, the same answer an unknown id gets — and the memory store, which has no
 * cast, must agree with the SQL one, so the check is in the service rather than in one adapter.
 */
const DEFINITION_ID_SHAPE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** What a retirement answers: the retired version, who calls it, and what it strands (so the operator sees the blast radius, not the logs). */
export interface RetireResult {
  definition: WorkflowDocumentRow;
  callers: PublishedCallers;
  /**
   * The aggregate instances this retirement will strand **after the cutover** (RFC-005 §D3b amendment, round 2 P1-3): under
   * one-run-per-transition, every future transition of an instance pinned to a listed aggregate version is refused.
   *
   * `null` means **not measured** — the composition did not wire the runtime port — never "nothing affected". An empty
   * array is the measured "nothing affected".
   */
  stateMachineInstances: StateMachineRetirementBlastRadius[] | null;
}

/**
 * The service's transitions take an **actor**, not an id (RFC-WORKFLOW-005 §D5).
 *
 * A string could not answer "may this principal publish?", so the service would have had to trust its caller — and the
 * rule would have been enforced only at the HTTP edge, which an in-process caller (a seed, the RFC-006 translator, an
 * agent tool) never crosses. Every mutating method below calls `mayPerform` itself; the edge is the first gate, not the
 * only one.
 */
export interface WorkflowService {
  /**
   * The service's transitions take an **actor**, not an id (RFC-WORKFLOW-005 §D5): the rule is enforced here, not only
   * at the HTTP edge.
   */
  /** Create a hand-authored workflow with its first working draft (version 1). A repeated display name is allowed. */
  createWorkflow(
    orgId: string,
    actor: WorkflowActor,
    document: unknown,
    /** Set only by a seeder: a stable owned marker, so re-seeding never has to match the display name. */
    options?: { seedKey?: string },
  ): Promise<WorkflowOperation<WorkflowView>>;
  /**
   * S1: save the one editable working draft in place. When the workflow has no draft (it is live, or the previous
   * draft was withdrawn) a new working draft row is appended at `max(version)+1`. Published rows are never modified.
   */
  saveDraft(
    orgId: string,
    actor: WorkflowActor,
    workflowId: string,
    document: unknown,
  ): Promise<WorkflowOperation<WorkflowView>>;
  /** Compiled-workflow authoring: create the workflow for a generated origin (machine + event, stable across versions). */
  createGeneratedWorkflow(
    orgId: string,
    actor: WorkflowActor,
    document: unknown,
    source: WorkflowDocumentSource,
  ): Promise<WorkflowOperation<WorkflowView>>;
  /**
   * Compiled-workflow authoring: write the candidate version of an existing generated workflow. Machine version is
   * provenance on the version, never a new workflow.
   */
  saveGeneratedDraft(
    orgId: string,
    actor: WorkflowActor,
    workflowId: string,
    document: unknown,
    source: WorkflowDocumentSource,
  ): Promise<WorkflowOperation<WorkflowView>>;
  /**
   * Publish one draft version row. The manual route uses the workflow-id form below; the compile path publishes
   * exactly the version row its plan named.
   */
  publish(
    orgId: string,
    actor: WorkflowActor,
    definitionId: string,
    origin?: { source: WorkflowDocumentSource },
  ): Promise<WorkflowOperation<WorkflowDocumentRow>>;
  /** Publish the working draft of this workflow: freeze it as the next numbered version and make it live. */
  publishWorkflow(
    orgId: string,
    actor: WorkflowActor,
    workflowId: string,
  ): Promise<WorkflowOperation<WorkflowView>>;
  /**
   * Retire a version: it stops being startable, keeps serving the runs that pinned it, and can never be published
   * again. `callers` is the blast radius: published workflows whose current version calls this workflow (by id).
   */
  retire(
    orgId: string,
    actor: WorkflowActor,
    definitionId: string,
  ): Promise<WorkflowOperation<RetireResult>>;
  /** Every workflow of the tenant with its versions (newest first): one row per workflow, never per version. */
  listWorkflows(orgId: string): Promise<WorkflowView[]>;
  /**
   * Operator workflow management list: one cursor page ordered `updatedAt DESC, id DESC`, each
   * item keeping the detail shape (all versions newest first). No total or offset.
   */
  listWorkflowPage(orgId: string, page: WorkflowListPageQuery): Promise<CursorPage<WorkflowView>>;
  /** One workflow (id is the identity; display names repeat). */
  getWorkflow(orgId: string, workflowId: string): Promise<WorkflowView | null>;
  listDocuments(orgId: string): Promise<WorkflowDocumentRow[]>;
  /** One version by id (history/compile pin). */
  getDocument(orgId: string, definitionId: string): Promise<WorkflowDocumentRow | null>;
  /**
   * Operator run list (the A2 history half): one cursor page of the summary projection, newest
   * first (`startedAt DESC, id DESC`). The request carries the effective limit and decoded keyset
   * position only; the response has no total.
   */
  listRuns(
    orgId: string,
    filter: WorkflowRunListFilter,
    page: WorkflowRunPageQuery,
  ): Promise<CursorPage<WorkflowRunSummary>>;
  /** Exact count of runs matching the filters — for narrow summary metrics, never a page total. */
  countRuns(orgId: string, filter: WorkflowRunListFilter): Promise<number>;
  startRun(
    orgId: string,
    actor: WorkflowActor,
    input: StartRunInput,
    actorPermissions: readonly PermissionName[],
  ): Promise<WorkflowOperation<WorkflowRunView>>;
  /** Engine seam: start an exact pinned version row (no resolution, no user permissions). */
  startEngineRun(
    orgId: string,
    input: EngineStartRunInput,
  ): Promise<WorkflowOperation<WorkflowRunView>>;
  getRun(
    orgId: string,
    runId: string,
    options?: { afterSeq?: number; limit?: number },
  ): Promise<WorkflowRunView | null>;
  resumeRun(orgId: string, runId: string): Promise<WorkflowOperation<WorkflowRunView>>;
  resumeDue(limit?: number, concurrency?: number): Promise<{ resumed: number; failed: number }>;
  /** Resolve waiting runs parked on this event; `workflowId` narrows to one workflow (scoped token delivery). */
  deliverEvent(
    orgId: string,
    event: string,
    payload: unknown,
    correlationKey?: string | null,
    limit?: number,
    workflowId?: string | null,
  ): Promise<{ delivered: number; failed: number }>;
  purgeHistory(
    olderThanDays?: number,
    limit?: number,
  ): Promise<{ runs: number; events: number; cutoff: string }>;
  backlog(orgId: string): Promise<{
    waiting: number;
    due: number;
    oldestWaitingAt: Date | null;
    parkedOnChild: number;
    parkedOnAgent: number;
  }>;
  cancelRun(
    orgId: string,
    actor: WorkflowActor,
    runId: string,
  ): Promise<WorkflowOperation<WorkflowRunView>>;
  /**
   * AR-D1: explicit push wake from an agent child's terminal transition. Claims the parked parent
   * with the same `claimRun` CAS and advances it once; duplicate or late wakes are no-ops.
   */
  wakeAgentChild(
    orgId: string,
    childRunId: string,
    terminalAt?: Date,
  ): Promise<{ advanced: boolean; retry?: boolean }>;
}
export interface WorkflowServiceDeps {
  store: WorkflowRunStore;
  ports: WorkflowRunnerPorts;
  now?: () => Date;
  /** Injected by composition: the reports domain's export + link. Absent means the step refuses. */
  export?: ExportHandler;
  /** Injected by composition: the reports withdrawal seam a gate skip calls (REPORTS-001 §8 rule 3). */
  exportExpiry?: ExportExpiryHandler;
  /** AR-D1: how an `agent` step reaches the agent runtime (composition supplies the real path; tests a fake). */
  agentStep?: AgentStepHandler;
  /** Optional E1 trace store for workflow step/wake spans. */
  traces?: TraceStore;
  /**
   * Injected by composition: how many live aggregate instances a retirement would strand after the cutover (RFC-005 §D3b
   * amendment, round 2 P1-3). It reads the runtime tables, so it is a composition dependency — absent, the retire answer
   * says `null` ("not measured") rather than an empty list.
   */
  stateMachineInstances?: StateMachineRetirementBlastRadiusPort;
  /**
   * The shared opaque-cursor codec. Composition injects the deployment codec; tests inject a fixed
   * key. Absent, the process reads `PAGINATION_CURSOR_KEYS` lazily on the first run-list use (never
   * a hardcoded key) and fails loud when the deployment has not provisioned it.
   */
  cursorCodec?: CursorCodec;
  /**
   * AR-B1: the handler run-tree writer. When wired, workflow starts create their shared `run_refs`
   * row and root envelope, and nested workflow children create a child run and envelope against
   * the parent's snapshot. Absent keeps the pre-B1 old-style behaviour (used by unit tests).
   */
  runTree?: HandlerRunTree;
  /**
   * AR-F1: the shared tenant runtime limiter. Every resume-sweep advance acquires the org's
   * concurrency lease + rate token; a denial releases the claim with bounded backoff.
   */
  runtime?: Pick<TenantRuntimeLimiter, "acquire">;
  /**
   * Where every successful definition lifecycle act (draft create/save, publish, retire) is recorded
   * (RFC-WORKFLOW-005 §D6). Injected by composition; absent, the act is unaudited and production logs a warning here
   * at service construction. The service, not the HTTP route, is the emission authority so generated and in-process
   * authoring cannot diverge from the route path.
   */
  documentAudit?: WorkflowDocumentAudit;
}

/**
 * The workflow run list's cursor binding. The kind and fingerprint must match between the HTTP
 * parser and the service page builder; they live here so both use one declaration.
 */
export const WORKFLOW_RUN_LIST_CURSOR_KIND = "workflows.runs";
export const WORKFLOW_RUN_LIST_SORT = "startedAt:desc,id:desc";

/** Canonical binding of the run-list filters (never `limit` or the cursor itself). */
export function workflowRunListFingerprint(filter: WorkflowRunListFilter): string {
  return pageCursorFingerprint({
    filters: {
      workflowId: filter.workflowId ?? null,
      status: filter.status ?? null,
    },
    sort: WORKFLOW_RUN_LIST_SORT,
  });
}

/** The workflow management list's cursor binding: one order, no filters. */
export const WORKFLOW_LIST_CURSOR_KIND = "workflows.list";
export const WORKFLOW_LIST_SORT = "updatedAt:desc,id:desc";

export function workflowListFingerprint(): string {
  return pageCursorFingerprint({
    filters: {},
    sort: WORKFLOW_LIST_SORT,
  });
}

/**
 * Validate a decoded workflow-list position. The codec authenticates primitives only; the
 * collection owns the meaning `[updatedAtMicros, id]` and refuses anything else as malformed
 * before it can reach BigInt/UUID casts.
 */
export function assertWorkflowListCursorPosition(
  raw: readonly unknown[],
): WorkflowListCursorPosition {
  if (
    raw.length !== 2 ||
    typeof raw[0] !== "string" ||
    !/^\d{1,20}$/.test(raw[0]) ||
    typeof raw[1] !== "string" ||
    !UUID_SHAPE.test(raw[1])
  ) {
    throw new InvalidCursorError("malformed");
  }
  return [raw[0], raw[1].toLowerCase()] as const;
}

/**
 * Fresh env-configured deployment codec for workflow run cursors; callers resolve it once in their
 * own consumer scope. Missing env configuration throws on resolution.
 */
export function workflowRunCursorCodec(): CursorCodec {
  return cursorCodecFromEnv();
}

/** The same deployment codec serves every workflow collection; cursors stay bound by kind+fingerprint. */
export function workflowListCursorCodec(): CursorCodec {
  return workflowRunCursorCodec();
}

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Validate the decoded position tuple. The codec authenticates but treats positions as opaque
 * primitives; this collection owns the meaning `[startedAtMicros, id]` and refuses anything else
 * as a malformed cursor instead of letting a bad value reach BigInt/UUID casts.
 */
export function assertWorkflowRunCursorPosition(
  raw: readonly unknown[],
): WorkflowRunCursorPosition {
  if (
    raw.length !== 2 ||
    typeof raw[0] !== "string" ||
    !/^\d{1,20}$/.test(raw[0]) ||
    typeof raw[1] !== "string" ||
    !UUID_SHAPE.test(raw[1])
  ) {
    throw new InvalidCursorError("malformed");
  }
  return [raw[0], raw[1]] as const;
}

/** How long a claim is valid. Longer than a slow tick, short enough that a crashed worker is retried. */
const RUN_LEASE_MS = 120_000;
/** Rows claimed per statement. */
const SWEEP_BATCH = 100;

/**
 * Total runs one resume tick may advance. It is larger than a claim so a tick drains several batches;
 * callers pass this instead of a literal (the schedules previously passed 50, so 100 was never reached
 * and every replica advanced half of what the code intended).
 */
export const WORKFLOW_SWEEP_LIMIT = 500;
/** Runs advanced in parallel inside one sweep. Bounded by the DB pool and the tick. */
const SWEEP_CONCURRENCY = 8;
/** A single advance that exceeds this is counted as failed and left to the lease to recover. */
const SWEEP_ITEM_TIMEOUT_MS = 30_000;

/**
 * Race an operation against a deadline, and **cancel it** when the deadline wins (SRV-EX-04).
 *
 * The operation receives a signal it must honour; without that, the loser of the race keeps calling effects while the lease expires and another worker reclaims
 * the run — two workers, one run. Racing alone cannot stop a promise, so cancellation is cooperative by construction.
 */
async function withTimeout<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  ms: number,
): Promise<T | "timeout"> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve("timeout");
    }, ms);
  });
  try {
    return await Promise.race([operation(controller.signal), timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      const item = items[index];
      if (item !== undefined) results[index] = await fn(item);
    }
  });
  await Promise.all(workers);
  return results;
}

/** How deep a sub-workflow chain may go before it is refused. */
const MAX_SUB_WORKFLOW_DEPTH = 5;

/**
 * What a **fresh** `workflow` step entry should do with a child it may already have (a crashed tick re-enters the step).
 *
 * - any child that is not terminal — `pending`, `running`, `waiting` — is **reused**: the step parks on it. A `running`
 *   child is not a duplicate call to refuse: with parking children it is a child another worker is advancing, and parking
 *   on it is exactly what the child-driven model wants (the child's terminal transition settles the parent). Starting a
 *   second child for the same step would duplicate its effects, and "one child per step" is an invariant;
 * - a `done`/`cancelled` child is reused too, because its terminal state is what the parent continues from or cancels on;
 * - a `failed` child is a **deliberate retry** (the step's own `retry` policy), so a fresh attempt starts a new child.
 *
 * A `settle` entry never reaches this decision: it is linked to an exact child and can only report it.
 */
export function decideChildRun(
  existing: WorkflowRunRow | null,
): { kind: "create" } | { kind: "reuse"; run: WorkflowRunRow } {
  if (!existing) return { kind: "create" };
  if (existing.status === "failed") return { kind: "create" };
  return { kind: "reuse", run: existing };
}

export function createWorkflowService(deps: WorkflowServiceDeps): WorkflowService {
  const now = () => deps.now?.() ?? new Date();
  const runCursorCodec = () => deps.cursorCodec ?? workflowRunCursorCodec();

  // A production deployment that forgot the lifecycle sink is visible at construction, not silently unaudited. The
  // warning moved here from the HTTP route when the service became the single emission authority.
  if (process.env.NODE_ENV === "production" && !deps.documentAudit) {
    logLine("warn", "workflows.definition.audit.missing", {
      detail:
        "no workflow definition audit sink is wired; draft authoring, publish and retire are not recorded in the evidence chain",
    });
  }

  async function runView(
    orgId: string,
    run: WorkflowRunRow,
    options: { afterSeq?: number; limit?: number } = {},
  ): Promise<WorkflowRunView> {
    // One row past the page is what makes `hasMore` a fact rather than a guess (the run-list trick).
    const limit = options.limit;
    const rows = await deps.store.listEvents(
      orgId,
      run.id,
      limit === undefined ? options : { ...options, limit: limit + 1 },
    );
    const events = limit === undefined ? rows : rows.slice(0, limit);
    const waitingOn = await agentWaitingOn(run);
    return {
      // The cursor and any future runner bookkeeping is not part of what the run *recorded*; `GET /runs/:id` shows facts,
      // not the engine's state. The timeline already explains a park (`parked.foreach`, `parked.subWorkflow`).
      run: { ...run, facts: publicRunFacts(run.facts) },
      events,
      hasMoreEvents: limit !== undefined && rows.length > limit,
      ...(waitingOn ? { waitingOn } : {}),
    };
  }

  /**
   * The visible wait reason for an agent-parked parent, derived from the real child on read. No
   * second state row or copy exists: when the child transitions, this answer changes with it.
   */
  async function agentWaitingOn(
    run: WorkflowRunRow,
  ): Promise<WorkflowRunView["waitingOn"] | undefined> {
    if (run.status !== "waiting" || !run.currentStep || !deps.agentStep) return undefined;
    const read = readAgentLink(run.facts, run.currentStep);
    if (read.state !== "ok") return undefined;
    if (
      agentStepChildRunId(run.orgId, run.id, run.currentStep, read.link.attempt) !==
      read.link.childRunId
    ) {
      return undefined;
    }
    try {
      const child = await deps.agentStep.settle({
        orgId: run.orgId,
        parentRunId: run.id,
        stepId: run.currentStep,
        childRunId: read.link.childRunId,
      });
      const reason: "running" | "awaiting_approval" | "cancelling" =
        child.status === "awaiting_approval"
          ? "awaiting_approval"
          : child.status === "failed" && (child.error ?? "").startsWith("cancelled:")
            ? "cancelling"
            : "running";
      return { kind: "agent", childRunId: read.link.childRunId, reason };
    } catch (cause) {
      noteSwallowed("workflows.run-view.agent-wait-reason", cause);
      return undefined;
    }
  }

  /** The one shape a `workflow` step consumes: the child's status, its public facts and its reason when terminal. */
  function childResult(run: WorkflowRunRow): SubWorkflowResult {
    return {
      runId: run.id,
      workflowName: run.name,
      status: run.status,
      facts: publicRunFacts(run.facts),
      ...(run.error ? { error: run.error } : {}),
    };
  }

  /**
   * A `workflow` step asks for this twice in a run's life.
   *
   * `start` resolves the callee's newest **startable** version (published and not retired, RFC-WORKFLOW-005), pins it
   * onto a child run linked to the parent, and advances it inline (the child may therefore finish in the same tick). A
   * retired callee is refused with its reason: a step cannot pin a version that refuses new runs. `settle` reports the
   * state of the child a parked parent is already linked to — it never creates, resolves or validates anything, which is
   * what makes "one child per step" hold even when a parent is resumed twice.
   *
   * The **child** is the unit that parks. A durable parent's child may contain a `wait`/`await`: the child parks, the
   * parent parks on the child (no deadline), and the child's terminal transition settles the parent (RFC-004 §7).
   */
  async function runSubWorkflow(request: SubWorkflowInput): Promise<SubWorkflowResult> {
    if (request.mode === "settle") {
      const child = await deps.store.getRun(request.orgId, request.childRunId);
      if (!child) throw new NotFoundError("Child workflow run", request.childRunId);
      if (
        child.parentRunId !== request.parentRunId ||
        child.parentStepId !== request.parentStepId
      ) {
        throw new ValidationError(
          "workflow",
          `run ${child.id} is not the child of step "${request.parentStepId}"`,
        );
      }
      return childResult(child);
    }

    let depth = 0;
    let cursor = await deps.store.getRun(request.orgId, request.parentRunId);
    while (cursor?.parentRunId && depth <= MAX_SUB_WORKFLOW_DEPTH) {
      depth += 1;
      cursor = await deps.store.getRun(request.orgId, cursor.parentRunId);
    }
    if (depth >= MAX_SUB_WORKFLOW_DEPTH) {
      throw new ValidationError(
        "workflow",
        `sub-workflow depth limit ${MAX_SUB_WORKFLOW_DEPTH} reached`,
      );
    }

    const calleeTarget = decideStartTarget(
      await deps.store.listDocumentVersions(request.orgId, request.workflowId),
    );
    // A retired callee is not a missing one: the step is refused with the reason, which lands on the run's timeline.
    if (calleeTarget.kind === "retired") {
      throw new ValidationError(
        "workflow",
        retiredCalleeMessage(
          request.name ?? request.workflowId,
          calleeTarget.version,
          calleeTarget.withdrawn,
        ),
      );
    }
    if (calleeTarget.kind !== "startable") {
      throw new NotFoundError("Published workflow", request.workflowId);
    }
    // Resolved on the light row; the document is fetched once, for the winner.
    const callee = await deps.store.getDocument(request.orgId, calleeTarget.definition.id);
    if (!callee) throw new NotFoundError("Published workflow", request.workflowId);

    // A child of an **inline** parent must finish inside the parent's tick, so it refuses a parking callee at call time.
    // A durable parent's child may park and is then resumed by the same mechanism as any other durable run.
    const parentRun = await deps.store.getRun(request.orgId, request.parentRunId);
    const driver: WorkflowDriver = parentRun?.driver ?? "durable";
    const validated = validateWorkflowDocument(callee.document, { driver });
    if (!validated.valid) {
      const first = validated.issues[0];
      throw new ValidationError(
        "workflow",
        `"${callee.name}" cannot run as a sub-workflow: ${first?.message ?? "invalid definition"}`,
      );
    }
    const first = validated.document.steps[0];
    if (!first) throw new ValidationError("workflow", `"${callee.name}" has no steps`);

    const existing = await deps.store.findChildRun(
      request.orgId,
      request.parentRunId,
      request.parentStepId,
    );
    const decision = decideChildRun(existing);
    if (decision.kind === "reuse") {
      // A child created but never advanced (a crash before its first tick) has nothing driving it: take its lease and
      // advance it now, rather than parking the parent on a run that will never move. If another tick won the claim, report
      // what the store has: a non-terminal child makes the parent park on it, which is the recovery.
      if (decision.run.status === "pending") {
        const claimed = await deps.store.claimRun(
          request.orgId,
          decision.run.id,
          now(),
          RUN_LEASE_MS,
        );
        if (claimed) {
          const view = await advanceAndView(request.orgId, claimed);
          return childResult(view.run);
        }
        const fresh = await deps.store.getRun(request.orgId, decision.run.id);
        return childResult(fresh ?? decision.run);
      }
      return childResult(decision.run);
    }

    const childRunId = deps.runTree ? randomUUID() : undefined;
    if (deps.runTree && childRunId) {
      // Create the tree row before the run row: an old parent with no snapshot (or a cross-org
      // parent) is refused here and no orphan child is inserted. The actor inherits the parent's
      // user, agent and grant; only the channel is stated.
      await deps.runTree.create({
        orgId: request.orgId,
        runId: childRunId,
        kind: "workflow",
        parentRunId: request.parentRunId,
        actor: { channel: "internal" },
        permissions: parentRun?.actorPermissions ?? [],
        agentType: null,
        registeredAgentId: null,
      });
    }
    const created = await deps.store.createRun({
      ...(childRunId ? { id: childRunId } : {}),
      orgId: request.orgId,
      workflowId: callee.workflowId,
      definitionId: callee.id,
      name: callee.name,
      version: callee.version,
      driver,
      currentStep: first.id,
      input: request.input,
      parentRunId: request.parentRunId,
      parentStepId: request.parentStepId,
      // A child run has no request of its own: it inherits the parent run's recorded permissions (SRV-DO-05).
      actorPermissions: parentRun?.actorPermissions ?? [],
    });
    // The first tick takes the lease too: a crash inside it then leaves a `running` row the reclaimer can take (and the
    // parent's retry can park on), not an unleased row that blocks the parent with "already has a running child run".
    const child =
      (await deps.store.claimRun(request.orgId, created.id, now(), RUN_LEASE_MS)) ?? created;
    const view = await advanceAndView(
      request.orgId,
      child,
      calleeTarget.fallbackFrom !== undefined
        ? { start: { fallbackFrom: calleeTarget.fallbackFrom } }
        : {},
    );
    return childResult(view.run);
  }

  /**
   * Settle the parent of a child that just reached a terminal state: completed → the parent's continuation, failed → the
   * parent fails with the child's reason, cancelled → the parent is cancelled.
   *
   * The claim is the CAS that makes this exactly-once: `claimRun` is one conditional `UPDATE` (`status = 'waiting'`), so of
   * the push path, a second push, and the recovery sweep, only one wins; the loser does nothing. `visited` bounds the
   * recursion up the chain (a settled parent may itself be a child) and makes a cycle impossible to follow.
   */
  async function settleParentOf(
    child: WorkflowRunRow,
    visited: Set<string>,
    signal?: AbortSignal,
  ): Promise<void> {
    if (!child.parentRunId || !isTerminalWorkflowStatus(child.status)) return;
    if (visited.has(child.parentRunId)) return;
    visited.add(child.parentRunId);
    const parent = await deps.store.getRun(child.orgId, child.parentRunId);
    // Not `waiting` means it is already being advanced (or already finished): nothing to settle and nothing to race.
    if (parent?.status !== "waiting" || !parent.currentStep) return;
    const read = readSubWorkflowLink(parent.facts, parent.currentStep);
    if (read.state !== "ok" || read.link.childRunId !== child.id) return;
    const claimed = await deps.store.claimRun(child.orgId, parent.id, now(), RUN_LEASE_MS);
    // The recovery sweep settles a crash window; if the claim loses, the winner advances and this path is a no-op.
    if (!claimed) return;
    // The caller's abort signal is threaded through: when a sweep item times out, the parent it settled must stop too
    // instead of running detached past the lease.
    await advanceAndView(child.orgId, claimed, {
      resume: { reason: "child" },
      ...(signal ? { signal } : {}),
      visited,
    });
  }

  /**
   * Cancel the run a parked step is waiting on, and the runs that one is waiting on, so a cancelled parent cannot leave a
   * live child behind that will later try to settle a dead parent. Bounded by the same depth cap as the call chain.
   *
   * The cancelled row's `current_step` is already cleared by the store's CAS, so the links are read from the facts rather
   * than from the current step. A run holds at most one live link (the step it is parked on).
   */
  async function cancelDescendants(run: WorkflowRunRow, visited: Set<string>): Promise<void> {
    // Agent children are cancelled through the agent domain's CAS (there is no workflow child row
    // to flip). A late approval/rejection then cannot revive them; the parent is already cancelled.
    if (deps.agentStep) {
      for (const { stepId, link } of agentLinks(run.facts)) {
        if (visited.has(link.childRunId)) continue;
        if (agentStepChildRunId(run.orgId, run.id, stepId, link.attempt) !== link.childRunId) {
          // A foreign/corrupt link is refused by the runner when the step settles; it must never
          // cancel a run it does not own.
          continue;
        }
        visited.add(link.childRunId);
        try {
          await deps.agentStep.cancel({
            orgId: run.orgId,
            parentRunId: run.id,
            stepId,
            childRunId: link.childRunId,
            error: `cancelled: parent run ${run.id} was cancelled`,
          });
        } catch (cause) {
          // Cancellation is best effort for the child, but the parent's cancelled state is final.
          noteSwallowed("workflows.cancel.agent-child", cause);
        }
      }
    }
    for (const { link } of subWorkflowLinks(run.facts)) {
      const childId = link.childRunId;
      if (visited.has(childId)) continue;
      visited.add(childId);
      const child = await deps.store.getRun(run.orgId, childId);
      if (!child || isTerminalWorkflowStatus(child.status)) continue;
      // Captured before the CAS: the cancellation clears `current_step`, and "which step was it on" is the audit question.
      const stepId = child.currentStep;
      const cancelledChild = await deps.store.cancelRun(run.orgId, childId, now());
      if (!cancelledChild.written || !cancelledChild.row) continue;
      const cancelledRow = cancelledChild.row;
      await deps.store.appendEvent(cancelledRow.id, {
        type: "cancelled",
        stepId,
        payload: { reason: "parent cancelled", parentRunId: run.id },
      });
      await endWorkflowRunTrace({
        ...(deps.traces ? { traces: deps.traces } : {}),
        run: cancelledRow,
        ...(cancelledChild.spanRef ? { spanRef: cancelledChild.spanRef } : {}),
      });
      await cancelDescendants(cancelledRow, visited);
    }
  }

  /**
   * Crash-recovery half of the agent push wake: re-read the child's real state and settle only when
   * it is terminal or gone. The `claimRun` CAS makes this safe beside a duplicate push.
   */
  async function recoverAgentParkedParent(
    candidate: WorkflowRunRow,
    signal?: AbortSignal,
  ): Promise<"skipped" | "resumed" | "failed"> {
    if (!deps.agentStep || !candidate.currentStep) return "skipped";
    const read = readAgentLink(candidate.facts, candidate.currentStep);
    if (read.state === "absent") return "skipped";
    let terminalAt: Date | null = null;
    if (read.state === "ok") {
      let child: AgentStepChild;
      try {
        child = await deps.agentStep.settle({
          orgId: candidate.orgId,
          parentRunId: candidate.id,
          stepId: candidate.currentStep,
          childRunId: read.link.childRunId,
        });
      } catch (cause) {
        noteSwallowed("workflows.recovery.agent-child-read", cause);
        return "skipped";
      }
      if (child.status !== "missing" && !isTerminalAgentChildStatus(child.status)) {
        return "skipped";
      }
      terminalAt = child.updatedAt ? new Date(child.updatedAt) : null;
    }
    const claimed = await deps.store.claimRun(candidate.orgId, candidate.id, now(), RUN_LEASE_MS);
    if (!claimed) {
      recordAgentChildWake({ outcome: "duplicate" });
      return "skipped";
    }
    const view = await advanceAndView(candidate.orgId, claimed, {
      resume: { reason: "child" },
      ...(signal ? { signal } : {}),
    });
    recordAgentChildWake({
      outcome: "advanced",
      ...(terminalAt ? { durationSeconds: (now().getTime() - terminalAt.getTime()) / 1000 } : {}),
    });
    return view.run.status === "failed" ? "failed" : "resumed";
  }

  /**
   * Advance one run and read it back.
   *
   * Options rather than five positional parameters because the last two (`signal`, `visited`) are plumbing and the new
   * one (`start`) is a governance note: at five positionals a call site could silently pass the wrong one, and
   * `start.fallbackFrom` is the record that a start resolved an *older* version than the newest published one
   * (RFC-WORKFLOW-005 §D3) — worth a named field, not a sixth argument.
   */
  async function advanceAndView(
    orgId: string,
    run: WorkflowRunRow,
    options: {
      resume?: { reason: "deadline" | "event" | "child"; payload?: unknown };
      signal?: AbortSignal;
      visited?: Set<string>;
      /** First tick only: the run pinned an older version because a newer one was retired. */
      start?: { fallbackFrom?: number; actor?: WorkflowActor };
    } = {},
  ): Promise<WorkflowRunView> {
    const { resume, signal, start } = options;
    const visited = options.visited ?? new Set([run.id]);
    // The pin is by **row id**, and the lifecycle state is deliberately not consulted (RFC-WORKFLOW-005 §D4): a run that
    // started on a version finishes on that version whatever happened to it afterwards — including retirement. Consulting
    // `status` here is the one change that would turn retirement into a data-loss event.
    const definition = await deps.store.getDocument(orgId, run.definitionId);
    if (!definition) {
      const failed: WorkflowRunRow = {
        ...run,
        status: "failed",
        error: "pinned definition is missing",
        finishedAt: now(),
      };
      const outcome = await deps.store.saveTerminalRun(failed);
      if (!outcome.written || !outcome.row) {
        // A concurrent terminal writer (e.g. an operator cancel) won the row; its path owns the
        // span close and the parent settle. Report the persisted row instead of our failed one.
        const current = (await deps.store.getRun(orgId, run.id)) ?? failed;
        return runView(orgId, current);
      }
      await endWorkflowRunTrace({
        ...(deps.traces ? { traces: deps.traces } : {}),
        run: outcome.row,
        ...(outcome.spanRef ? { spanRef: outcome.spanRef } : {}),
      });
      // A failed child still settles its parent (the terminal transition is the trigger, whatever made it terminal).
      await settleParentOf(outcome.row, visited, signal);
      return runView(orgId, outcome.row);
    }
    const advanced = await advance(run, definition, {
      store: deps.store,
      ports: deps.ports,
      now,
      subWorkflow: runSubWorkflow,
      ...(deps.agentStep ? { agentStep: deps.agentStep } : {}),
      ...(deps.traces ? { traces: deps.traces } : {}),
      ...(deps.export ? { export: deps.export } : {}),
      ...(deps.exportExpiry ? { exportExpiry: deps.exportExpiry } : {}),
      ...(resume ? { resume } : {}),
      ...(signal ? { signal } : {}),
      ...(start ? { start } : {}),
    });
    const view = await runView(orgId, advanced);
    // Every path that advances a run ends here, so a child that just finished settles its parent from one place — the
    // push half of the child → parent transition. The *stored* row is passed, not the read view (which strips the link).
    await settleParentOf(advanced, visited, signal);
    return view;
  }

  /**
   * The service's own capability gate (RFC-WORKFLOW-005 §D5).
   *
   * The HTTP edge checks the capability (`workflows:draft` for drafts; `runtime:define` **and** a human kind for
   * publish/retire/start), but the edge is not the only caller: a seed, the RFC-006 translator or an agent tool holds
   * the service, not the route. Enforcing the transition's declared actors here is what makes "an agent may author but
   * not publish" a rule the domain states rather than a property of one transport.
   */
  function transitionRefusal(
    transition: WorkflowTransition,
    actor: WorkflowActor,
    /** What the actor tried to do, in the caller's words — the cancel path is not the start path. */
    action: string,
  ) {
    if (mayPerform(transition, actor)) return null;
    // The actor rule is the transition's; the sentence is the *request's*, because "may not start a definition" is a
    // confusing answer to someone who tried to cancel a run.
    const article = actor.kind === "agent" ? "An" : "A";
    return {
      ok: false as const,
      status: 403,
      code: WORKFLOW_LIFECYCLE_CODES.forbidden,
      error: `${article} ${actor.kind} identity may not ${action} (actor ${actor.id})`,
    };
  }

  /**
   * Measure the aggregate-instance blast radius, **without giving it a veto** (round 3, P1-1).
   *
   * `null` is the answer for every "we could not measure it" case — no port, a failed read, or a port that reports its own
   * data as partial (`null` from `forWorkflowVersion`, round 3 P1-2). The retirement proceeds in all of them: RFC-005 §D3b
   * chose "retire anyway, answer the blast radius", and a read of another domain's tables is not the subject of the act.
   */
  async function measureStateMachineBlastRadius(
    port: StateMachineRetirementBlastRadiusPort,
    orgId: string,
    documentName: string,
    version: number,
  ): Promise<StateMachineRetirementBlastRadius[] | null> {
    try {
      return await port.forWorkflowVersion(orgId, documentName, version);
    } catch (cause) {
      // Counted, never silent: a blast radius that is always "not measured" is a deployment bug an operator must be able
      // to see, but it is not a reason to leave a bad version live.
      noteSwallowed("workflows.retire.aggregate-type-blast-radius", cause);
      return null;
    }
  }

  /**
   * Create a run from an **already resolved** definition version, claim it and take its first tick.
   *
   * The two start paths differ only in *how they got here*: `startRun` resolved the newest startable version by name,
   * `startEngineRun` was handed the id. The pin, the driver validation, the durable create-before-advance and the
   * first-tick lease are identical, so they live here — a second copy is exactly how "the engine start forgot to
   * validate the inline driver" becomes a production bug.
   */
  async function beginRun(
    orgId: string,
    definition: WorkflowDocumentRow,
    input: { input?: Record<string, unknown>; driver?: WorkflowDriver },
    actorPermissions: readonly PermissionName[],
    start: { fallbackFrom?: number; actor: WorkflowActor },
  ): Promise<WorkflowOperation<WorkflowRunView>> {
    const driver = input.driver ?? "durable";
    // The inline driver cannot park; reject it before a run exists rather than parking silently.
    const validated = validateWorkflowDocument(definition.document, { driver });
    if (!validated.valid) {
      return {
        ok: false,
        status: 422,
        error: "Pinned definition cannot run with this driver",
        issues: validated.issues,
      };
    }
    const first = validated.document.steps[0];
    if (!first) return { ok: false, status: 422, error: "Workflow has no steps" };
    const runId = deps.runTree ? randomUUID() : undefined;
    if (deps.runTree && runId) {
      // The run-tree row (and its root budget envelope) is created first: if authority derivation
      // fails, no run row exists to execute without an authority snapshot.
      await deps.runTree.create({
        orgId,
        runId,
        kind: "workflow",
        parentRunId: null,
        actor: workflowRunActor(start.actor),
        permissions: actorPermissions,
        agentType: null,
        registeredAgentId: null,
      });
    }
    const created = await deps.store.createRun({
      ...(runId ? { id: runId } : {}),
      orgId,
      actorPermissions,
      workflowId: definition.workflowId,
      definitionId: definition.id,
      name: definition.name,
      version: definition.version,
      driver,
      currentStep: first.id,
      input: input.input ?? {},
    });
    // The first tick takes the lease: a crash inside it must leave a `running` row that `reclaimExpiredLeases` can take
    // (and re-advance), not one with no lease that nothing can see.
    const run = (await deps.store.claimRun(orgId, created.id, now(), RUN_LEASE_MS)) ?? created;
    return { ok: true, value: await advanceAndView(orgId, run, { start }) };
  }

  /**
   * The authoring gate, with the tenant's workflow ids supplied to the pure validator: a `workflow` step that names a
   * workflow which does not exist (or belongs to another tenant) is refused here, at save/publish time, instead of
   * failing the run later. `validateWorkflowDocument` itself never reads storage.
   */
  async function validateInWorkspace(
    orgId: string,
    document: unknown,
    selfWorkflowId?: string,
  ): Promise<ReturnType<typeof validateWorkflowDocument>> {
    const workflows = await deps.store.listWorkflows(orgId);
    return validateWorkflowDocument(document, {
      driver: "durable",
      knownWorkflowIds: new Set(workflows.map((workflow) => workflow.id)),
      ...(selfWorkflowId ? { selfWorkflowId } : {}),
    });
  }

  /**
   * Record one successful lifecycle act through the injected sink. The request id is read from the ambient request
   * context (the release/environment-service precedent), so no service signature carries it. The sink's failure is
   * isolated and counted by `recordWorkflowDocumentAudit`; the act it describes has already succeeded.
   */
  async function auditLifecycleAct(
    event: Omit<WorkflowDocumentAuditEvent, "requestId">,
  ): Promise<void> {
    const requestId = currentRequestId();
    await recordWorkflowDocumentAudit(deps.documentAudit, {
      ...event,
      ...(requestId ? { requestId } : {}),
    });
  }

  /** The working-draft row of a create/save answer is the subject of the draft audit event. */
  async function auditDraftAct(
    orgId: string,
    actor: WorkflowActor,
    view: WorkflowView,
    action: "workflow.definition.drafted" | "workflow.definition.draft_saved",
  ): Promise<void> {
    const draft = view.versions.find((version) => version.status === "draft");
    if (!draft) return;
    await auditLifecycleAct({
      orgId,
      action,
      actorId: actor.id,
      actorKind: actor.kind,
      ...(actor.onBehalfOf ? { onBehalfOf: actor.onBehalfOf } : {}),
      workflowId: view.id,
      definitionId: draft.id,
      workflow: view.name,
      version: draft.version,
      ...(draft.source ? { source: draft.source } : {}),
    });
  }

  return {
    async createWorkflow(orgId, actor, document, options) {
      const refused = transitionRefusal("author", actor, "author a workflow draft");
      if (refused) return refused;
      const validated = await validateInWorkspace(orgId, document);
      if (!validated.valid) {
        return {
          ok: false,
          status: 422,
          error: "Workflow document is not publishable",
          issues: validated.issues,
        };
      }
      // Identity Option A: the workflow is a new item with a fresh UUID. Its display name is a label; the same name may
      // already exist and gets its own workflow, never a version of someone else's.
      const created = await deps.store.createWorkflow({
        orgId,
        name: validated.document.name.trim(),
        document: validated.document,
        createdBy: actor.id,
        ...(options?.seedKey ? { seedKey: options.seedKey } : {}),
      });
      await auditDraftAct(orgId, actor, created, "workflow.definition.drafted");
      return { ok: true, value: created };
    },

    async saveDraft(orgId, actor, workflowId, document) {
      const refused = transitionRefusal("author", actor, "save a workflow draft");
      if (refused) return refused;
      const workflow = await deps.store.getWorkflow(orgId, workflowId);
      if (!workflow) return { ok: false, status: 404, error: "Workflow not found" };
      // A `workflow` step that targets this workflow's own id would recurse: refused with the draft's issue list.
      const validated = await validateInWorkspace(orgId, document, workflowId);
      if (!validated.valid) {
        return {
          ok: false,
          status: 422,
          error: "Workflow document is not publishable",
          issues: validated.issues,
        };
      }
      if (workflow.source !== null) {
        return {
          ok: false,
          status: 409,
          code: WORKFLOW_LIFECYCLE_CODES.compiledFamily,
          error:
            "This workflow is generated from a state machine and cannot be edited by hand; copy it as a new workflow instead",
        };
      }
      const saved = await deps.store.saveDraft(orgId, workflowId, {
        document: validated.document,
        createdBy: actor.id,
        name: validated.document.name.trim(),
      });
      if (!saved) return { ok: false, status: 404, error: "Workflow not found" };
      await auditDraftAct(orgId, actor, saved, "workflow.definition.draft_saved");
      return { ok: true, value: saved };
    },

    async createGeneratedWorkflow(orgId, actor, document, source) {
      const refused = transitionRefusal("author", actor, "author a workflow draft");
      if (refused) return refused;
      const validated = await validateInWorkspace(orgId, document);
      if (!validated.valid) {
        return {
          ok: false,
          status: 422,
          error: "Workflow document is not publishable",
          issues: validated.issues,
        };
      }
      const existing = await deps.store.findWorkflowByOrigin(orgId, {
        stateMachine: source.stateMachine,
        event: source.event,
      });
      if (existing) {
        return {
          ok: false,
          status: 409,
          error: `Workflow ${existing.id} already exists for ${source.stateMachine}/${source.event}; save a draft into it instead`,
        };
      }
      const created = await deps.store.createWorkflow({
        orgId,
        name: validated.document.name.trim(),
        document: validated.document,
        createdBy: actor.id,
        source,
      });
      await auditDraftAct(orgId, actor, created, "workflow.definition.drafted");
      return { ok: true, value: created };
    },

    async saveGeneratedDraft(orgId, actor, workflowId, document, source) {
      const refused = transitionRefusal("author", actor, "author a workflow draft");
      if (refused) return refused;
      const workflow = await deps.store.getWorkflow(orgId, workflowId);
      if (!workflow) return { ok: false, status: 404, error: "Workflow not found" };
      const validated = await validateInWorkspace(orgId, document, workflowId);
      if (!validated.valid) {
        return {
          ok: false,
          status: 422,
          error: "Workflow document is not publishable",
          issues: validated.issues,
        };
      }
      if (
        workflow.source === null ||
        workflow.source.stateMachine !== source.stateMachine ||
        workflow.source.event !== source.event
      ) {
        return {
          ok: false,
          status: 409,
          code: WORKFLOW_LIFECYCLE_CODES.handAuthoredFamily,
          error:
            "This workflow does not belong to that state-machine event; a generated draft cannot adopt it",
        };
      }
      const saved = await deps.store.saveDraft(orgId, workflowId, {
        document: validated.document,
        createdBy: actor.id,
        name: validated.document.name.trim(),
        source,
      });
      if (!saved) return { ok: false, status: 404, error: "Workflow not found" };
      await auditDraftAct(orgId, actor, saved, "workflow.definition.draft_saved");
      return { ok: true, value: saved };
    },

    async publishWorkflow(orgId, actor, workflowId) {
      const refused = transitionRefusal("publish", actor, "publish a workflow version");
      if (refused) return refused;
      const workflow = await deps.store.getWorkflow(orgId, workflowId);
      if (!workflow) return { ok: false, status: 404, error: "Workflow not found" };
      if (workflow.source !== null) {
        return {
          ok: false,
          status: 409,
          code: WORKFLOW_LIFECYCLE_CODES.compiledFamily,
          error:
            "This workflow is generated from a state machine; it is published by the state-machine compile, not by hand",
        };
      }
      const draft = (await deps.store.listDocumentVersions(orgId, workflowId)).find(
        (row) => row.status === "draft",
      );
      if (!draft) {
        return {
          ok: false,
          status: 409,
          error: "Workflow has no working draft to publish; save a draft first",
        };
      }
      // The same lifecycle method (and the same validation) as a direct publish of this draft row.
      const published = await this.publish(orgId, actor, draft.id);
      if (!published.ok) return published;
      const view = await deps.store.getWorkflowView(orgId, workflowId);
      if (!view) return { ok: false, status: 404, error: "Workflow not found" };
      return { ok: true, value: view };
    },
    async publish(orgId, actor, definitionId, origin) {
      // The gate runs **before** the read: an actor that may not publish learns nothing about which version it targeted.
      const refused = transitionRefusal("publish", actor, "publish a workflow version");
      if (refused) return refused;
      const definition = await deps.store.getDocument(orgId, definitionId);
      if (!definition) return { ok: false, status: 404, error: "Workflow definition not found" };
      const owner = await deps.store.getWorkflow(orgId, definition.workflowId);
      if (!owner) return { ok: false, status: 404, error: "Workflow definition not found" };
      if (definition.source !== null) {
        if (!origin || !sameSource(origin.source, definition.source)) {
          return {
            ok: false,
            status: 409,
            code: WORKFLOW_LIFECYCLE_CODES.compiledFamily,
            error: `Version ${definition.version} of "${definition.name}" is generated from ${definition.source.stateMachine} v${definition.source.stateMachineVersion}; it is published by the state-machine compile, not by hand`,
          };
        }
      } else if (origin) {
        return {
          ok: false,
          status: 409,
          code: WORKFLOW_LIFECYCLE_CODES.handAuthoredFamily,
          error: `Version ${definition.version} of "${definition.name}" is hand-authored; the state-machine compile cannot adopt it`,
        };
      }
      if (owner.source === null && definition.source !== null) {
        return {
          ok: false,
          status: 409,
          code: WORKFLOW_LIFECYCLE_CODES.handAuthoredFamily,
          error: "A generated version cannot be published into a hand-authored workflow",
        };
      }
      if (owner.source !== null && definition.source === null) {
        return {
          ok: false,
          status: 409,
          code: WORKFLOW_LIFECYCLE_CODES.compiledFamily,
          error: "A hand-authored version cannot be published into a generated workflow",
        };
      }
      if (
        origin &&
        owner.source !== null &&
        (owner.source.stateMachine !== origin.source.stateMachine ||
          owner.source.event !== origin.source.event)
      ) {
        return {
          ok: false,
          status: 409,
          code: WORKFLOW_LIFECYCLE_CODES.compiledFamily,
          error: "The compiled version belongs to another state-machine event than its workflow",
        };
      }
      // Publishing is one-way and only out of a draft: the transition table is the judge (`lifecycle.ts`), so a new
      // state cannot be published by accident just because nobody updated this method.
      if (!isPublishableStatus(definition.status)) {
        // The state's own name, from the table's vocabulary rather than a re-encoded literal: `archived` is terminal and
        // everything else that is not publishable is "already published".
        return isTerminalDocumentStatus(definition.status)
          ? {
              ok: false,
              status: 409,
              code: WORKFLOW_LIFECYCLE_CODES.retired,
              error: `Version ${definition.version} of "${definition.name}" is retired; a retired version cannot be published again`,
            }
          : {
              ok: false,
              status: 409,
              code: WORKFLOW_LIFECYCLE_CODES.alreadyPublished,
              error: `Version ${definition.version} of "${definition.name}" is already published; save your edit as a new working draft instead`,
            };
      }
      // Re-validate the pinned document: this is the same gate as `POST /validate`, not a second one. The workspace's
      // workflow references are resolved here too (the service has the store; the pure validator does not).
      const validated = await validateInWorkspace(
        orgId,
        definition.document,
        definition.workflowId,
      );
      if (!validated.valid) {
        return {
          ok: false,
          status: 422,
          error: "Workflow document is not publishable",
          issues: validated.issues,
        };
      }
      const published = await deps.store.markPublished(orgId, definitionId, now());
      if (!published) {
        // The CAS lost. Why matters: another publish (same code) and a concurrent **retire** (a different one) both make
        // `markPublished` return null, so the code is read back from the row instead of guessed.
        const current = await deps.store.getDocument(orgId, definitionId);
        if (!current) return { ok: false, status: 404, error: "Workflow definition not found" };
        return current.status === "archived"
          ? {
              ok: false,
              status: 409,
              code: WORKFLOW_LIFECYCLE_CODES.retired,
              error: `Version ${current.version} of "${current.name}" was retired while it was being published`,
            }
          : {
              ok: false,
              status: 409,
              code: WORKFLOW_LIFECYCLE_CODES.alreadyPublished,
              error: "Definition was published concurrently",
            };
      }
      // The one publish emission: `publishWorkflow` delegates here, so it records once, never twice.
      await auditLifecycleAct({
        orgId,
        action: "workflow.definition.published",
        actorId: actor.id,
        actorKind: actor.kind,
        ...(actor.onBehalfOf ? { onBehalfOf: actor.onBehalfOf } : {}),
        workflowId: published.workflowId,
        definitionId: published.id,
        workflow: published.name,
        version: published.version,
        ...(published.source ? { source: published.source } : {}),
      });
      return { ok: true, value: published };
    },

    async retire(orgId, actor, definitionId) {
      // The actor is not stored on the row (the version row is not a log, RFC-WORKFLOW-005 §D6) — but it **is** enforced
      // here, and the service records the act in the evidence chain with the actor's id after the write succeeds.
      const refused = transitionRefusal("retire", actor, "retire a workflow version");
      if (refused) return refused;
      const definition = await deps.store.getDocument(orgId, definitionId);
      if (!definition) return { ok: false, status: 404, error: "Workflow definition not found" };
      // `archived` is terminal: retiring twice is not an error in the world, but it is not this call's outcome either.
      if (isTerminalDocumentStatus(definition.status)) {
        return {
          ok: false,
          status: 409,
          code: WORKFLOW_LIFECYCLE_CODES.retired,
          error: `Version ${definition.version} of "${definition.name}" is already retired`,
        };
      }
      // The blast radius is answered **by this call**, not discovered by the next parent run: every published workflow
      // whose document calls this name re-resolves it at call time, to an older version (the D3 fallback, recorded as
      // `fallbackFrom`) or to a failed step.
      //
      // Computed **before** the CAS on purpose: the count reads the definitions, so a read failure must not be able to
      // leave a retired version whose retirement was never answered (and whose audit row was never written) while a
      // retry says "already retired". Nothing has changed yet when this read fails, so failing here is safe and
      // retryable. The self-name exclusion makes the pre-image count the post-image count: the version being retired
      // is never its own caller.
      const callers = publishedCallersOf(
        await deps.store.listDocuments(orgId),
        definition.workflowId,
      );
      // The other half of the blast radius (round 2, P1-3): which aggregate versions this document serves and how many live
      // instances are pinned to each.
      //
      // **Best-effort, deliberately** (round 3, P1-1): this read is *not* authoritative for the retirement — the runtime
      // tables are a different domain's, and RFC-005 §D3b chose "retire anyway, answer the blast radius" precisely because
      // an incident must not be vetoed by something that is not the retirement's subject. Letting this read throw would
      // hand exactly that veto back (the first version of this code did, by awaiting it before the CAS), so a failure is
      // counted and the answer becomes `null` — "not measured" — while the retirement proceeds. The **workflow-store**
      // reads above keep their veto: those are the subject's own data, and an unanswered retirement is worse than a
      // delayed one.
      const stateMachineInstances = deps.stateMachineInstances
        ? await measureStateMachineBlastRadius(
            deps.stateMachineInstances,
            orgId,
            definition.workflowId,
            definition.version,
          )
        : null;
      // No second state check here: `retire.from` is exactly the non-terminal states, so "terminal" above is the whole
      // rule. The store's CAS (`RETIRABLE_DOCUMENT_STATUSES`, derived from the same table) is what makes a race safe.
      const retired = await deps.store.markRetired(orgId, definitionId);
      if (!retired) {
        return {
          ok: false,
          status: 409,
          code: WORKFLOW_LIFECYCLE_CODES.retired,
          error: "Definition was retired concurrently",
        };
      }
      await auditLifecycleAct({
        orgId,
        action: "workflow.definition.retired",
        actorId: actor.id,
        actorKind: actor.kind,
        ...(actor.onBehalfOf ? { onBehalfOf: actor.onBehalfOf } : {}),
        workflowId: retired.workflowId,
        definitionId: retired.id,
        workflow: retired.name,
        version: retired.version,
        stateMachineInstances,
        ...(retired.source ? { source: retired.source } : {}),
      });
      return { ok: true, value: { definition: retired, callers, stateMachineInstances } };
    },

    listWorkflows(orgId) {
      return deps.store.listWorkflows(orgId).then(async (rows) => {
        const views: WorkflowView[] = [];
        for (const row of rows) {
          const view = await deps.store.getWorkflowView(orgId, row.id);
          if (view) views.push(view);
        }
        return views;
      });
    },

    async listWorkflowPage(orgId, page) {
      const position =
        page.position === null ? null : assertWorkflowListCursorPosition(page.position);
      const entries: Array<{ view: WorkflowView; row: WorkflowListRow }> = [];
      let cursor: WorkflowListCursorPosition | null = position;
      for (;;) {
        const rows = await deps.store.listWorkflowPage(orgId, {
          limit: page.limit,
          position: cursor,
        });
        for (const row of rows) {
          const view = await deps.store.getWorkflowView(orgId, row.id);
          if (view) entries.push({ view, row });
        }
        // A row deleted by another writer between the page read and the hydration read must not
        // shorten the page and hide the tail. Continue after the last raw row considered.
        if (entries.length > page.limit || rows.length <= page.limit) break;
        const last = rows[rows.length - 1];
        if (!last) break;
        cursor = [last.cursorUpdatedAt, last.id];
      }
      if (entries.length <= page.limit) {
        return { items: entries.map((entry) => entry.view), nextCursor: null };
      }
      const result = pageFromRows(
        entries,
        page.limit,
        ({ row }) => [row.cursorUpdatedAt, row.id] as const,
        {
          codec: runCursorCodec(),
          kind: WORKFLOW_LIST_CURSOR_KIND,
          fingerprint: workflowListFingerprint(),
        },
      );
      return { items: result.items.map((entry) => entry.view), nextCursor: result.nextCursor };
    },

    getWorkflow(orgId, workflowId) {
      return deps.store.getWorkflowView(orgId, workflowId);
    },

    listDocuments(orgId) {
      return deps.store.listDocuments(orgId);
    },

    getDocument(orgId, definitionId) {
      return deps.store.getDocument(orgId, definitionId);
    },

    async listRuns(orgId, filter, page) {
      const position =
        page.position === null ? null : assertWorkflowRunCursorPosition(page.position);
      // The store returns at most `limit + 1` rows; only the first `limit` are serialized and the
      // continuation is encoded from the last returned row only when the extra row exists.
      const rows = await deps.store.listRuns(orgId, filter, { limit: page.limit, position });
      const positionOf = (row: WorkflowRunListRow) => [row.cursorStartedAt, row.id] as const;
      // Final/short/empty pages need no cursor, so they must not force cursor-key provisioning.
      if (rows.length <= page.limit) {
        return { items: rows, nextCursor: null };
      }
      return pageFromRows(rows, page.limit, positionOf, {
        codec: runCursorCodec(),
        kind: WORKFLOW_RUN_LIST_CURSOR_KIND,
        fingerprint: workflowRunListFingerprint(filter),
      });
    },

    countRuns(orgId, filter) {
      return deps.store.countRuns(orgId, filter);
    },

    async startRun(orgId, actor, input, actorPermissions) {
      const refused = transitionRefusal("start", actor, "start a workflow run");
      if (refused) return refused;
      // By immutable workflow id, never by display name (two workflows may share a label).
      if (!DEFINITION_ID_SHAPE.test(input.workflowId)) {
        return { ok: false, status: 404, error: "Workflow not found" };
      }
      const workflow = await deps.store.getWorkflow(orgId, input.workflowId);
      if (!workflow) return { ok: false, status: 404, error: "Workflow not found" };
      const target = decideStartTarget(
        await deps.store.listDocumentVersions(orgId, input.workflowId),
      );
      // A retired workflow is not a 404: it existed and was retired (RFC-WORKFLOW-005 §D3).
      if (target.kind === "retired") {
        return {
          ok: false,
          status: 409,
          code: WORKFLOW_LIFECYCLE_CODES.retired,
          error: retiredRefusalMessage(workflow.name, target.version, target.withdrawn),
        };
      }
      if (target.kind !== "startable") {
        return {
          ok: false,
          status: 404,
          error: `Workflow "${workflow.name}" has no published version to start`,
        };
      }
      // The pin: the exact version row resolved now is copied onto the run; later publishes cannot move it.
      const definition = await deps.store.getDocument(orgId, target.definition.id);
      if (!definition) {
        return {
          ok: false,
          status: 409,
          code: WORKFLOW_LIFECYCLE_CODES.retired,
          error: `Version ${target.definition.version} of "${workflow.name}" changed while it was being resolved; retry`,
        };
      }
      return beginRun(orgId, definition, input, actorPermissions, {
        ...(target.fallbackFrom !== undefined ? { fallbackFrom: target.fallbackFrom } : {}),
        actor,
      });
    },
    async startEngineRun(orgId, input) {
      const refused = transitionRefusal("start", ENGINE_ACTOR, "start a workflow run");
      if (refused) return refused;
      // A malformed id is "no such definition version", not a database error: the SQL adapter's uuid cast would 500.
      if (!DEFINITION_ID_SHAPE.test(input.definitionId)) {
        return {
          ok: false,
          status: 404,
          error: `Workflow definition version ${input.definitionId} not found`,
        };
      }
      const definition = await deps.store.getDocument(orgId, input.definitionId);
      if (!definition) {
        return {
          ok: false,
          status: 404,
          error: `Workflow definition version ${input.definitionId} not found`,
        };
      }
      // A pinned start is **not** a bypass: retirement still refuses new runs, and the refusal says which kind it was.
      // Only the *resolution* differs (id, not name), never the rule about which states may be pinned.
      if (!isStartableStatus(definition.status)) {
        return definition.status === "archived"
          ? {
              ok: false,
              status: 409,
              code: WORKFLOW_LIFECYCLE_CODES.retired,
              error: retiredRefusalMessage(
                definition.name,
                definition.version,
                definition.publishedAt === null,
              ),
            }
          : {
              ok: false,
              status: 409,
              error: `Version ${definition.version} of "${definition.name}" is ${definition.status}; only a published version may be started`,
            };
      }
      return beginRun(orgId, definition, input, [], {
        actor: ENGINE_ACTOR,
      });
    },

    getRun(orgId, runId, options = {}) {
      return (async () => {
        const run = await deps.store.getRun(orgId, runId);
        return run ? runView(orgId, run, options) : null;
      })();
    },

    async resumeRun(orgId, runId) {
      // A parent parked on a child is not resumable by a deadline: the child's terminal transition is the only thing that
      // moves it. Saying so is the honest answer, and it is also what stops a manual resume from starting a second child.
      const current = await deps.store.getRun(orgId, runId);
      const link =
        current?.status === "waiting" && current.currentStep
          ? readSubWorkflowLink(current.facts, current.currentStep)
          : { state: "absent" as const };
      if (link.state === "ok") {
        const child = await deps.store.getRun(orgId, link.link.childRunId);
        // The child is already terminal but the push path has not run yet (a worker died between the two writes), or its
        // row is gone: settle the parent now instead of answering "wait for the child" about a child that already
        // finished. The claim makes it exactly-once — the sweep would do the same work one tick later.
        if (!child || isTerminalWorkflowStatus(child.status)) {
          const claimed = await deps.store.claimRun(orgId, runId, now(), RUN_LEASE_MS);
          if (claimed) {
            return {
              ok: true,
              value: await advanceAndView(orgId, claimed, { resume: { reason: "child" } }),
            };
          }
          return {
            ok: false,
            status: 409,
            error: `Run is being settled from child run ${link.link.childRunId}`,
          };
        }
        return {
          ok: false,
          status: 409,
          error: `Run is waiting for child run ${link.link.childRunId}; it resumes when that child reaches a terminal state`,
        };
      }
      const waitingOnAgent = current?.status === "waiting" && current.currentStep ? current : null;
      const agentLink = waitingOnAgent
        ? readAgentLink(waitingOnAgent.facts, waitingOnAgent.currentStep ?? "")
        : { state: "absent" as const };
      if (agentLink.state === "corrupt") {
        // A corrupt link must fail the step, never start a second child: claim and let the runner
        // report the corruption.
        const claimed = await deps.store.claimRun(orgId, runId, now(), RUN_LEASE_MS);
        if (claimed) {
          return {
            ok: true,
            value: await advanceAndView(orgId, claimed, { resume: { reason: "child" } }),
          };
        }
        return { ok: false, status: 409, error: "Run is already being advanced" };
      }
      if (agentLink.state === "ok") {
        if (!deps.agentStep) {
          return {
            ok: false,
            status: 409,
            error: `Run is waiting for agent child ${agentLink.link.childRunId}; the agent runtime is not configured`,
          };
        }
        if (!waitingOnAgent) {
          return { ok: false, status: 409, error: "Run is not waiting on an agent child" };
        }
        let child: AgentStepChild;
        try {
          child = await deps.agentStep.settle({
            orgId,
            parentRunId: waitingOnAgent.id,
            stepId: waitingOnAgent.currentStep ?? "",
            childRunId: agentLink.link.childRunId,
          });
        } catch (cause) {
          return {
            ok: false,
            status: 409,
            error: `Run is waiting for agent child ${agentLink.link.childRunId}, whose state could not be read: ${cause instanceof Error ? cause.message : String(cause)}`,
          };
        }
        const terminal = child.status === "missing" || isTerminalAgentChildStatus(child.status);
        const due =
          waitingOnAgent.nextStepAt !== null &&
          waitingOnAgent.nextStepAt.getTime() <= now().getTime();
        if (terminal || due) {
          const claimed = await deps.store.claimRun(orgId, runId, now(), RUN_LEASE_MS);
          if (claimed) {
            return {
              ok: true,
              value: await advanceAndView(orgId, claimed, {
                resume: { reason: terminal ? "child" : "deadline" },
              }),
            };
          }
          return {
            ok: false,
            status: 409,
            error: `Run is being settled from agent child ${agentLink.link.childRunId}`,
          };
        }
        return {
          ok: false,
          status: 409,
          error: `Run is waiting for agent child ${agentLink.link.childRunId}; it resumes when that child reaches a terminal state`,
        };
      }
      // Claim first: the sweep may be holding this run. A 409 is the honest answer, not a second advance.
      const run = await deps.store.claimRun(orgId, runId, now(), RUN_LEASE_MS);
      if (!run) {
        const existing = await deps.store.getRun(orgId, runId);
        if (!existing) return { ok: false, status: 404, error: "Workflow run not found" };
        return {
          ok: false,
          status: 409,
          error: `Run is ${existing.status}; only a waiting run can be claimed`,
        };
      }
      // A manual resume is the deadline path: it never pretends an awaited event arrived.
      return {
        ok: true,
        value: await advanceAndView(orgId, run, { resume: { reason: "deadline" } }),
      };
    },

    /**
     * Drain due runs until the batch or `limit` is exhausted. Each batch is **claimed atomically**
     * (`FOR UPDATE SKIP LOCKED`), so this function can run on N workers and they will take disjoint
     * runs — which is what makes "add more workers" a real scaling answer.
     */
    async resumeDue(limit = WORKFLOW_SWEEP_LIMIT, concurrency = SWEEP_CONCURRENCY) {
      const sweepStartedAt = performance.now();
      const reclaimed = await deps.store.reclaimExpiredLeases(now());
      recordRuntimeLeaseReclaims("workflow_run", reclaimed);
      let resumed = 0;
      let failed = 0;

      // Crash recovery for the child → parent transition (RFC-004 §7). A parent parked on a child has **no deadline**, so
      // the due-run loop below can never see it: the child's terminal transition pushes the parent. If a worker died
      // between the child's terminal write and the parent's advance, that push never happened and the parent would sit
      // parked forever. One bounded batch per tick is settled through the same claim CAS the push path uses, so this
      // cannot double-advance a parent the push path already took (the loser's claim returns no row).
      // AR-F1 bounded exemption: this recovery pass (and the agent-parent pass below) settles only
      // already-stranded parents, is capped at SWEEP_BATCH per tick, and never claims ordinary due
      // work. Normal due-run advances in the loop below acquire/release the shared tenant limiter.
      const stranded = await deps.store.listParkedParentsOfTerminalChildren(
        Math.min(limit, SWEEP_BATCH),
      );
      if (stranded.length > 0) {
        const settled = await mapWithConcurrency(stranded, concurrency, async (candidate) => {
          const claimed = await deps.store.claimRun(
            candidate.orgId,
            candidate.id,
            now(),
            RUN_LEASE_MS,
          );
          if (!claimed) return "skipped" as const;
          try {
            const view = await withTimeout(
              (signal) =>
                advanceAndView(claimed.orgId, claimed, {
                  resume: { reason: "child" },
                  signal,
                }),
              SWEEP_ITEM_TIMEOUT_MS,
            );
            if (view === "timeout") {
              console.error(`[workflows] settle timed out for run ${claimed.id}`);
              return "failed" as const;
            }
            return view.run.status === "failed" ? ("failed" as const) : ("resumed" as const);
          } catch (cause) {
            console.error(`[workflows] settle failed for run ${claimed.id}: ${String(cause)}`);
            return "failed" as const;
          }
        });
        for (const outcome of settled) {
          if (outcome === "failed") failed += 1;
          else if (outcome === "resumed") resumed += 1;
        }
      }

      // The same crash-recovery net for parents parked on an agent child (AR-D1). The store finds
      // the waiting parents without a deadline; this service re-reads each child and settles only a
      // terminal/gone one through the same CAS the push wake uses.
      if (deps.agentStep) {
        const parked = await deps.store.listParkedAgentParents(Math.min(limit, SWEEP_BATCH));
        if (parked.length > 0) {
          const settled = await mapWithConcurrency(parked, concurrency, async (candidate) => {
            try {
              const outcome = await withTimeout(
                (signal) => recoverAgentParkedParent(candidate, signal),
                SWEEP_ITEM_TIMEOUT_MS,
              );
              if (outcome === "timeout") {
                console.error(`[workflows] agent settle timed out for run ${candidate.id}`);
                return "failed" as const;
              }
              return outcome;
            } catch (cause) {
              console.error(
                `[workflows] agent settle failed for run ${candidate.id}: ${String(cause)}`,
              );
              return "failed" as const;
            }
          });
          for (const outcome of settled) {
            if (outcome === "failed") failed += 1;
            else if (outcome === "resumed") resumed += 1;
          }
        }
      }

      let processed = 0;

      while (processed < limit) {
        const batch = await deps.store.claimDueRuns(
          now(),
          Math.min(SWEEP_BATCH, limit - processed),
          RUN_LEASE_MS,
        );
        if (batch.length === 0) break;
        processed += batch.length;
        for (const run of batch) recordWorkflowResumeClaim(run.orgId);

        const outcomes = await mapWithConcurrency(batch, concurrency, async (run) => {
          const advanceStartedAt = performance.now();
          // Per-run isolation: one bad definition must not stop the sweep.
          try {
            let lease: RuntimeLease | null = null;
            if (deps.runtime) {
              const acquired = await deps.runtime.acquire({
                orgId: run.orgId,
                channel: "workflow",
                scope: "workflow_resume",
                // The item timeout is 30s; the lease outlives a slow advance and is released in finally.
                ttlMs: 120_000,
              });
              if (!acquired.ok) {
                noteRuntimeBackoff("workflow_resume", acquired.reason);
                const backoff = Math.min(300_000, Math.max(1_000, acquired.retryAfterMs));
                const released = run.leaseToken
                  ? await deps.store.releaseClaim(
                      run.orgId,
                      run.id,
                      run.leaseToken,
                      new Date(now().getTime() + backoff),
                    )
                  : false;
                if (released) {
                  recordWorkflowResumeAdvance(
                    "denied",
                    (performance.now() - advanceStartedAt) / 1000,
                  );
                  return "denied";
                }
                recordWorkflowResumeAdvance(
                  "failed",
                  (performance.now() - advanceStartedAt) / 1000,
                );
                return "failed";
              }
              lease = acquired.lease;
            }
            try {
              const view = await withTimeout(
                (signal) =>
                  advanceAndView(run.orgId, run, { resume: { reason: "deadline" }, signal }),
                SWEEP_ITEM_TIMEOUT_MS,
              );
              recordWorkflowResumeAdvance(
                view === "timeout" ? "failed" : view.run.status === "failed" ? "failed" : "resumed",
                (performance.now() - advanceStartedAt) / 1000,
              );
              if (view === "timeout") {
                // The lease is left in place; when it expires, reclaim + another tick retries the run.
                console.error(`[workflows] advance timed out for run ${run.id}`);
                return "failed";
              }
              return view.run.status === "failed" ? "failed" : "resumed";
            } finally {
              if (lease) await lease.release();
            }
          } catch (cause) {
            console.error(`[workflows] resume failed for run ${run.id}: ${String(cause)}`);
            recordWorkflowResumeAdvance("failed", (performance.now() - advanceStartedAt) / 1000);
            return "failed";
          }
        });
        for (const outcome of outcomes) {
          if (outcome === "failed") failed += 1;
          else if (outcome !== "denied") resumed += 1;
        }
      }
      recordWorkflowResumeSweep((performance.now() - sweepStartedAt) / 1000);
      return { resumed, failed };
    },

    async deliverEvent(
      orgId,
      event,
      payload,
      correlationKey = null,
      limit = 50,
      workflowId = null,
    ) {
      // A keyed wait is never resolved by an unkeyed event, and vice versa: that is the difference
      // between "this customer paid" and "someone paid". `workflow` is the scoped credential's narrowing (A3).
      const waiting = await deps.store.listWaitingForEvent(
        orgId,
        event,
        correlationKey,
        limit,
        workflowId,
      );
      let delivered = 0;
      let failed = 0;
      for (const candidate of waiting) {
        const run = await deps.store.claimRun(orgId, candidate.id, now(), RUN_LEASE_MS);
        if (!run) continue; // another worker took it first
        try {
          const view = await advanceAndView(orgId, run, {
            resume: { reason: "event", payload },
          });
          if (view.run.status === "failed") failed += 1;
          else delivered += 1;
        } catch (cause) {
          failed += 1;
          console.error(`[workflows] event delivery failed for run ${run.id}: ${String(cause)}`);
        }
      }
      return { delivered, failed };
    },

    async purgeHistory(olderThanDays = 90, limit = 500) {
      const cutoff = new Date(now().getTime() - olderThanDays * 86_400_000);
      const purged = await deps.store.purgeFinishedBefore(cutoff, limit);
      return { ...purged, cutoff: cutoff.toISOString() };
    },

    async backlog(orgId) {
      return deps.store.backlog(orgId, now());
    },

    async wakeAgentChild(orgId, childRunId, terminalAt) {
      if (!deps.agentStep) {
        recordAgentChildWake({ outcome: "unavailable" });
        return { advanced: false };
      }
      const parentRunId = await deps.agentStep.parentOf(orgId, childRunId);
      if (!parentRunId) {
        recordAgentChildWake({ outcome: "unmatched" });
        return { advanced: false };
      }
      const parent = await deps.store.getRun(orgId, parentRunId);
      if (parent && (parent.status === "running" || parent.status === "pending")) {
        // Fast-child race: the terminal wake arrived while the parent's own advance still holds
        // the run. Ask the queue to retry; the recovery sweep is the fallback if retries exhaust.
        recordAgentChildWake({ outcome: "duplicate" });
        return { advanced: false, retry: true };
      }
      if (parent?.status !== "waiting" || !parent.currentStep) {
        recordAgentChildWake({ outcome: "duplicate" });
        return { advanced: false };
      }
      const read = readAgentLink(parent.facts, parent.currentStep);
      if (read.state !== "ok" || read.link.childRunId !== childRunId) {
        recordAgentChildWake({ outcome: "unmatched" });
        return { advanced: false };
      }
      if (
        agentStepChildRunId(orgId, parent.id, parent.currentStep, read.link.attempt) !== childRunId
      ) {
        recordAgentChildWake({ outcome: "unmatched" });
        return { advanced: false };
      }
      const claimed = await deps.store.claimRun(orgId, parent.id, now(), RUN_LEASE_MS);
      // A duplicate wake, a late wake after a sweep/timeout, or a correlated parent another worker
      // holds all lose this single conditional UPDATE: the winner advances once.
      if (!claimed) {
        recordAgentChildWake({ outcome: "duplicate" });
        return { advanced: false };
      }
      let wakeSpan: TraceSpanHandle | undefined;
      if (deps.traces) {
        try {
          wakeSpan = deps.traces.startSpan({
            orgId,
            context: createChildSpanContext(read.link.trace),
            kind: "step",
            name: "agent-wake",
          });
        } catch (cause) {
          noteSwallowed("workflows.agent-wake.trace-start", cause);
        }
      }
      try {
        const view = await advanceAndView(orgId, claimed, {
          resume: { reason: "child", payload: { childRunId } },
        });
        if (wakeSpan) {
          try {
            await wakeSpan.end({
              status: view.run.status === "failed" ? "error" : "ok",
              result: { childRunId, parentRunId: parent.id },
            });
          } catch (cause) {
            noteSwallowed("workflows.agent-wake.trace-end", cause);
          }
        }
        recordAgentChildWake({
          outcome: "advanced",
          ...(terminalAt
            ? { durationSeconds: (now().getTime() - terminalAt.getTime()) / 1000 }
            : {}),
        });
        return { advanced: true };
      } catch (cause) {
        if (wakeSpan) {
          try {
            await wakeSpan.end({
              status: "error",
              error: cause instanceof Error ? cause.message : String(cause),
            });
          } catch (spanCause) {
            noteSwallowed("workflows.agent-wake.trace-end", spanCause);
          }
        }
        throw cause;
      }
    },

    async cancelRun(orgId, actor, runId) {
      // "Whoever may start a run may stop one" is the route's documented rule; enforcing `start` here makes it the
      // service's rule too, so an in-process caller cannot cancel what it could not have started.
      const refused = transitionRefusal("start", actor, "cancel a workflow run");
      if (refused) return refused;
      // The step is read **before** the CAS: cancelling clears `current_step`, so reading it afterwards always records
      // `null` and loses the audit answer to "which step was it on". The CAS below is still the authority on the outcome;
      // this read only labels the event (and it is pre-existing behaviour that the event used to lose it).
      const before = await deps.store.getRun(orgId, runId);
      // One conditional UPDATE: the run is cancelled only if it is still non-terminal, so a cancel racing
      // an advance cannot read an old row and then overwrite the advance (its save is dropped by the
      // terminal-status guard, and this statement is the authority on the outcome).
      const outcome = await deps.store.cancelRun(orgId, runId, now());
      if (!outcome.written || !outcome.row) {
        const existing = await deps.store.getRun(orgId, runId);
        if (!existing) return { ok: false, status: 404, error: "Workflow run not found" };
        return { ok: false, status: 409, error: `Run is ${existing.status}` };
      }
      const cancelled = outcome.row;
      await deps.store.appendEvent(cancelled.id, {
        type: "cancelled",
        stepId: before?.currentStep ?? null,
        payload: { reason: "requested by an operator", stepCount: cancelled.stepCount },
      });
      // AR-T1: close the cancelled run's root trace span once; only the CAS winner reaches here.
      await endWorkflowRunTrace({
        ...(deps.traces ? { traces: deps.traces } : {}),
        run: cancelled,
        ...(outcome.spanRef ? { spanRef: outcome.spanRef } : {}),
      });
      // A cancelled parent must not leave the child it was parked on running: cancel the chain down, then let the cancelled
      // run settle its own parent — cancellation is a terminal state, so a grandparent cancels too.
      await cancelDescendants(cancelled, new Set([cancelled.id]));
      await settleParentOf(cancelled, new Set([cancelled.id]));
      return { ok: true, value: await runView(orgId, cancelled) };
    },
  };
}

/** A run may be resumed by an awaited event only when it is waiting for that exact name. */
export function awaitsEvent(run: WorkflowRunRow, event: string): boolean {
  return run.status === "waiting" && run.awaitedEvent?.event === event;
}
