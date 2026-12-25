import type { PermissionName } from "@noname/auth";
import { DEFAULT_RETRY_POLICY, retryDelayMs } from "@noname/retry";
import { DomainError } from "../../kernel/errors/domain-error";
import { noteSwallowed } from "../../platform/swallowed";
import { skipKind } from "../notifications/skip-reasons";
import {
  createChildRunContext,
  createChildSpanContext,
  createTraceContext,
  type TraceContext,
  type TraceSpanRef,
  type TraceStore,
} from "../traces";
import {
  AGENT_LINK_FACT,
  type AgentLink,
  agentStepChildRunId,
  classifyAgentChildOutcome,
  dropAgentLink,
  isTerminalAgentChildStatus,
  RUN_TRACE_FACT,
  readAgentLink,
  readRunTrace,
  withAgentLink,
  withRunTrace,
} from "./agent-step";
import { fingerprintOf } from "./canonical";
import {
  durationToMs,
  END_TARGET,
  WORKFLOW_LIMITS,
  type WorkflowStep,
  type WorkflowStepType,
} from "./document";
import { compileTransformExpression } from "./expressions";
import type { WorkflowActor } from "./lifecycle";
import type {
  AgentStepChild,
  AgentStepHandler,
  AwaitedEvent,
  ExportExpiryHandler,
  ExportHandler,
  SubWorkflowHandler,
  WorkflowDocumentRow,
  WorkflowNotifyChannel,
  WorkflowRunEventType,
  WorkflowRunnerPorts,
  WorkflowRunRow,
  WorkflowRunStore,
} from "./ports";
import { beginWorkflowRunTrace, endWorkflowRunTrace } from "./run-trace";

/**
 * WORKFLOW P1 — `advance(run, definition)`.
 *
 * One function moves a run forward until it blocks, finishes or fails. Everything else exists to make
 * it safe to call twice:
 *
 * - the run pins a definition version, so a later publish cannot change a run in flight;
 * - every effect carries an idempotency key, so re-executing the current step after a crash is safe;
 * - `currentStep` advances only after the step's effect and event are recorded, so the retry window is
 *   exactly one step;
 * - the per-tick budget means a looping definition parks instead of spinning a worker.
 */

const MAX_STEPS_PER_ADVANCE = 20;
/** When a tick's budget is spent, the run asks to continue shortly rather than parking on a deadline. */
const BUDGET_CONTINUATION_MS = 1_000;

export interface AdvanceDeps {
  store: WorkflowRunStore;
  ports: WorkflowRunnerPorts;
  now?: () => Date;
  budget?: number;
  /** Set by the service: how a `workflow` step starts and runs a child run. */
  subWorkflow?: SubWorkflowHandler;
  /** Set by the service: how an `agent` step finds/creates and settles a real agent child (AR-D1). */
  agentStep?: AgentStepHandler;
  /** Optional E1 trace store: step/wake spans are written only when composition wires it. */
  traces?: TraceStore;
  /** Set by the service: how an `export` step creates a report and mints its link. */
  export?: ExportHandler;
  /** Set by the service: how a skipped `send` withdraws the export link it was carrying (REPORTS-001 §8 rule 3). */
  exportExpiry?: ExportExpiryHandler;
  /**
   * Cooperative cancellation (SRV-EX-04): a timed-out advance must stop calling effects, not merely stop being awaited. Checked at every step boundary, so a
   * cancelled run stops between steps instead of mid-write.
   */
  signal?: AbortSignal;
  /**
   * Why a parked run is advancing. `event` completes the `await` with an external fact and follows its
   * normal continuation; `deadline` (the default, and what a manual resume means) takes `onTimeout`; `child` means the
   * `workflow` step's callee reached a terminal state and the parent is being settled from it.
   */
  resume?: { reason: "deadline" | "event" | "child"; payload?: unknown };
  /**
   * Set by the service on a run's **first** tick when the start resolved an older version than the newest published one
   * because the newer version was retired (RFC-WORKFLOW-005 §D3's fallback). Recorded on the `run_started` event, because
   * a rollback the operator cannot see is a governance gap: the timeline is where "which version did this run execute and
   * why" must be answerable.
   *
   * `actor` is the other half of that note (RFC-WORKFLOW-006 §7 step 5): a run started by the **engine seam** records the
   * platform as its actor, so "the aggregate called this, not a person" is readable from the timeline rather than inferred.
   * Absent for every start reached through a credential — those already have a person or a token behind them. Typed as the
   * domain's `WorkflowActor` (Standards P2-8), so the timeline cannot record a kind the lifecycle table does not define.
   */
  start?: { fallbackFrom?: number; actor?: WorkflowActor };
}

/** Drop a step's retry counter, so a later entry through a back-edge starts at attempt 1. */
function clearRetryCount(
  facts: Record<string, unknown>,
  stepId: string,
  extra: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const { [stepId]: previous, ...rest } = facts;
  const carried =
    previous && typeof previous === "object" ? { ...(previous as Record<string, unknown>) } : {};
  delete carried.retries;
  delete carried.agentAttempt;
  const merged = { ...rest, ...(extra ?? {}) };
  if (Object.keys(carried).length > 0) {
    const stepExtra = extra?.[stepId];
    merged[stepId] =
      stepExtra && typeof stepExtra === "object"
        ? { ...carried, ...(stepExtra as Record<string, unknown>) }
        : carried;
  }
  return merged;
}

type StepResult =
  | {
      kind: "next";
      next: string | null;
      facts?: Record<string, unknown>;
      /** Do not echo `facts` into the `step_completed` event (large/reference payloads). */
      omitFactsInEvent?: boolean;
      /** Extra fields recorded on the `step_completed` event (e.g. the branch taken). */
      details?: Record<string, unknown>;
      event?: { type: WorkflowRunEventType; payload: Record<string, unknown> };
    }
  | {
      kind: "park";
      /**
       * When a deadline resumes the run, or `null` for a park nothing polls: a `workflow` step whose callee has not
       * finished is resumed by that child's terminal transition, not by the due-run scanner (RFC-004 §7).
       */
      nextStepAt: Date | null;
      awaitedEvent: AwaitedEvent | null;
      /** The step the run continues with once the deadline fires — a wait completes by elapsing. */
      nextStepId: string | null;
      /** `await` keeps `current_step` on itself: the resume must know which step it is completing. */
      holdStep?: boolean;
      /** A `foreach` that parked inside its body: where to continue (item + nested step). */
      cursor?: ForeachCursor;
      /** A `workflow` step waiting on a non-terminal child: the parent → child pointer recorded in facts. */
      link?: SubWorkflowLink;
      /** An `agent` step waiting on a non-terminal agent child (AR-D1). */
      agentLink?: AgentLink;
      /** Bookkeeping facts a park must persist (e.g. the run trace context on first agent step). */
      facts?: Record<string, unknown>;
    }
  | { kind: "finish"; reason?: string }
  | { kind: "cancel"; reason: string; childRunId?: string }
  | {
      kind: "fail";
      error: string;
      /** Structured facts a catch branch can branch on (code/runId/reason), in addition to `error`. */
      details?: Record<string, unknown>;
      /** Only a pre-child dispatch failure may auto-retry; a started child is never re-run. */
      retryable?: boolean;
      /** The attempt whose started child reached a terminal failure (for an opt-in retry's next attempt). */
      startedChildAttempt?: number;
    };

/**
 * Where a `foreach` was when it parked (RFC-004 §7, the "per-item cursor" the RFC names).
 *
 * It lives in the run's `facts`, under a reserved key that a step id can never collide with (ids match
 * `^[a-z][a-z0-9_-]*$`), so no schema migration is needed and the cursor is as durable as the run.
 * `iterationFacts` is the in-progress item's scope: the item binding plus the nested outputs produced before the park,
 * which is what a resume must see to keep the loop's semantics identical to an uninterrupted run.
 */
export interface ForeachCursor {
  /** Item index being processed. */
  index: number;
  /** Index of the next nested step to run inside that item. */
  next: number;
  /** Completed items, in order — the value the step's fact becomes. */
  results: Record<string, unknown>[];
  /** Facts for the in-progress item (item binding, `index`, nested outputs so far). */
  iterationFacts: Record<string, unknown>;
  /** Nested outputs of the in-progress item, merged into its result when the item completes. */
  collected: Record<string, unknown>;
  /** How many items the loop saw when it parked — the park event's `itemCount`, and half of the list identity. */
  total: number;
  /**
   * A stable fingerprint of the list the loop is iterating.
   *
   * The item index alone cannot tell "the same list, still at item 2" from "a rebuilt list of the same length": a resumed
   * run could silently skip or repeat work. `canonicalJson` makes the fingerprint independent of object key order, so a
   * re-serialized input is not a false mismatch.
   */
  fingerprint: string;
}

/** The reserved facts key a `foreach` cursor lives under. A step id can never start with `_`. */
export const FOREACH_CURSOR_FACT = "__foreachCursor";

/**
 * Read a `foreach` cursor, telling "never parked" from "parked and the cursor is unreadable".
 *
 * Returning `null` for both (the old shape) made an unreadable cursor restart the loop at item 0 — a silent re-run of
 * effects that may already have happened. The three states are distinct because the runner answers them differently:
 * absent → start at 0; corrupt → fail the step; ok → verify the list identity and resume.
 */
type CursorRead =
  | { state: "absent" }
  | { state: "corrupt"; raw: unknown }
  | { state: "ok"; cursor: ForeachCursor };

function readCursor(facts: Record<string, unknown>, stepId: string): CursorRead {
  const all = facts[FOREACH_CURSOR_FACT];
  if (typeof all !== "object" || all === null) return { state: "absent" };
  const cursor = (all as Record<string, unknown>)[stepId];
  if (cursor === undefined) return { state: "absent" };
  if (typeof cursor !== "object" || cursor === null) return { state: "corrupt", raw: cursor };
  const value = cursor as Partial<ForeachCursor>;
  if (
    typeof value.index !== "number" ||
    typeof value.next !== "number" ||
    typeof value.total !== "number" ||
    typeof value.fingerprint !== "string" ||
    !Array.isArray(value.results) ||
    typeof value.iterationFacts !== "object" ||
    value.iterationFacts === null ||
    typeof value.collected !== "object" ||
    value.collected === null
  ) {
    return { state: "corrupt", raw: cursor };
  }
  // A well-typed cursor can still point outside its own list (a hand-edited row, a truncated write, a future format that
  // reuses this key). The fingerprint check below catches a *changed* list; this catches a nonsensical position in the
  // same list, which would otherwise resume past the end and look like a completed loop.
  if (
    value.total < 0 ||
    value.index < 0 ||
    value.index >= value.total ||
    value.next < 0 ||
    !Number.isInteger(value.index) ||
    !Number.isInteger(value.next) ||
    !Number.isInteger(value.total)
  ) {
    return { state: "corrupt", raw: cursor };
  }
  return { state: "ok", cursor: value as ForeachCursor };
}

/** Drop the cursor for `stepId` (the step finished); the whole key goes when it was the last one. */
function dropCursor(facts: Record<string, unknown>, stepId: string): Record<string, unknown> {
  const all = facts[FOREACH_CURSOR_FACT];
  if (typeof all !== "object" || all === null) return facts;
  const { [stepId]: _removed, ...rest } = all as Record<string, unknown>;
  if (Object.keys(rest).length === 0) {
    const { [FOREACH_CURSOR_FACT]: _gone, ...withoutKey } = facts;
    return withoutKey;
  }
  return { ...facts, [FOREACH_CURSOR_FACT]: rest };
}

/** Persist a cursor for `stepId`, keeping any other foreach's cursor in the same run. */
function withCursor(
  facts: Record<string, unknown>,
  stepId: string,
  cursor: ForeachCursor,
): Record<string, unknown> {
  const all = facts[FOREACH_CURSOR_FACT];
  const existing = typeof all === "object" && all !== null ? (all as Record<string, unknown>) : {};
  return { ...facts, [FOREACH_CURSOR_FACT]: { ...existing, [stepId]: cursor } };
}

/**
 * A `workflow` step whose callee has not finished parks the parent with an explicit pointer to the child run it is waiting
 * for, under the same reserved-facts style as the foreach cursor (`{ <stepId>: { childRunId, name } }`).
 *
 * This is the **parent → child** half of the link: the child already carries `parent_run_id` / `parent_step_id` (child →
 * parent), which is what lets the child's terminal transition find the parent. No schema migration is needed for either
 * direction, and the key cannot collide with a step id (ids match `^[a-z][a-z0-9_-]*$`). It is stripped from every read
 * view by `publicRunFacts`, and the timeline's `parked` event carries the same pair, so an operator sees the link.
 */
export const SUBFLOW_LINK_FACT = "__subWorkflow";

export interface SubWorkflowLink {
  childRunId: string;
  /** The callee's display name frozen when the call parked (for messages only). */
  name: string;
  /** The callee's immutable workflow id, so a parked parent still targets the same workflow after a rename. */
  workflowId: string;
}

/**
 * The three states of a saved child link, told apart for the same reason a cursor is: a link that cannot be read must fail
 * the step, because treating it as absent would start a second child for a step that already has one.
 */
type LinkRead =
  | { state: "absent" }
  | { state: "corrupt"; raw: unknown }
  | { state: "ok"; link: SubWorkflowLink };

export function readSubWorkflowLink(facts: Record<string, unknown>, stepId: string): LinkRead {
  const all = facts[SUBFLOW_LINK_FACT];
  if (typeof all !== "object" || all === null) return { state: "absent" };
  const link = (all as Record<string, unknown>)[stepId];
  if (link === undefined) return { state: "absent" };
  if (typeof link !== "object" || link === null) return { state: "corrupt", raw: link };
  const value = link as Partial<SubWorkflowLink>;
  if (
    typeof value.childRunId !== "string" ||
    value.childRunId === "" ||
    typeof value.name !== "string" ||
    value.name === "" ||
    typeof value.workflowId !== "string" ||
    value.workflowId === ""
  ) {
    return { state: "corrupt", raw: link };
  }
  return {
    state: "ok",
    link: { childRunId: value.childRunId, name: value.name, workflowId: value.workflowId },
  };
}

/** Every readable child link a run holds — normally one (the step it is parked on). */
export function subWorkflowLinks(
  facts: Record<string, unknown>,
): Array<{ stepId: string; link: SubWorkflowLink }> {
  const all = facts[SUBFLOW_LINK_FACT];
  if (typeof all !== "object" || all === null) return [];
  const links: Array<{ stepId: string; link: SubWorkflowLink }> = [];
  for (const stepId of Object.keys(all as Record<string, unknown>)) {
    const read = readSubWorkflowLink(facts, stepId);
    if (read.state === "ok") links.push({ stepId, link: read.link });
  }
  return links;
}

function withSubWorkflowLink(
  facts: Record<string, unknown>,
  stepId: string,
  link: SubWorkflowLink,
): Record<string, unknown> {
  const all = facts[SUBFLOW_LINK_FACT];
  const existing = typeof all === "object" && all !== null ? (all as Record<string, unknown>) : {};
  return { ...facts, [SUBFLOW_LINK_FACT]: { ...existing, [stepId]: link } };
}

/** Drop the link for `stepId` — the step consumed it (a retry then starts a fresh call, not a replay). */
function dropSubWorkflowLink(
  facts: Record<string, unknown>,
  stepId: string,
): Record<string, unknown> {
  const all = facts[SUBFLOW_LINK_FACT];
  if (typeof all !== "object" || all === null) return facts;
  const { [stepId]: _removed, ...rest } = all as Record<string, unknown>;
  if (Object.keys(rest).length === 0) {
    const { [SUBFLOW_LINK_FACT]: _gone, ...withoutKey } = facts;
    return withoutKey;
  }
  return { ...facts, [SUBFLOW_LINK_FACT]: rest };
}

/** The facts a park records: its foreach cursor, nested-workflow link and/or agent link. */
function parkFacts(
  facts: Record<string, unknown>,
  stepId: string,
  cursor: ForeachCursor | undefined,
  link: SubWorkflowLink | undefined,
  agentLink: AgentLink | undefined,
): Record<string, unknown> {
  let next = facts;
  if (cursor) next = withCursor(next, stepId, cursor);
  if (link) next = withSubWorkflowLink(next, stepId, link);
  if (agentLink) next = withAgentLink(next, stepId, agentLink);
  return next;
}

/**
 * The run's facts as anyone outside the runner may see them: reserved bookkeeping is not part of what a run recorded.
 *
 * Used for a nested step's scope and for the read view (`GET /runs/:id`), so a cursor can neither leak into an API nor be
 * mistaken for a fact an operator wrote.
 */
export function publicRunFacts(facts: Record<string, unknown>): Record<string, unknown> {
  if (
    !(FOREACH_CURSOR_FACT in facts) &&
    !(SUBFLOW_LINK_FACT in facts) &&
    !(AGENT_LINK_FACT in facts) &&
    !(RUN_TRACE_FACT in facts)
  ) {
    return facts;
  }
  const {
    [FOREACH_CURSOR_FACT]: _cursor,
    [SUBFLOW_LINK_FACT]: _link,
    [AGENT_LINK_FACT]: _agent,
    [RUN_TRACE_FACT]: _trace,
    ...rest
  } = facts;
  return rest;
}

interface StepContext {
  orgId: string;
  runId: string;
  attempt: number;
  /** Steps completed so far — the stable half of the send idempotency key (see executeSend). */
  stepCount: number;
  /** The run actor's permissions, recorded at start so an export step can be authorised after a restart. */
  actorPermissions: readonly PermissionName[];
  /** Set inside a `foreach`: the item index, so two sends in one loop cannot share an idempotency key. */
  iteration?: string;
  input: Record<string, unknown>;
  facts: Record<string, unknown>;
  ports: WorkflowRunnerPorts;
  now: Date;
  followingStepId: string | null;
  subWorkflow?: SubWorkflowHandler;
  agentStep?: AgentStepHandler;
  traces?: TraceStore;
  export?: ExportHandler;
  exportExpiry?: ExportExpiryHandler;
  /** Why a parked run is advancing; an `agent` step distinguishes a deadline from a child settle. */
  resumeReason?: "deadline" | "event" | "child";
  /** How many times this step has already failed (0 on the first dispatch) — the attempt key for an explicit retry. */
  stepRetryCount: number;
  /** The last started child attempt for this step (bounds an opt-in retry to a new attempt). */
  agentAttempt: number | null;
}

export async function advance(
  run: WorkflowRunRow,
  definition: WorkflowDocumentRow,
  deps: AdvanceDeps,
): Promise<WorkflowRunRow> {
  const now = deps.now?.() ?? new Date();
  const budget = deps.budget ?? MAX_STEPS_PER_ADVANCE;
  const document = definition.document;
  const steps = document.steps;
  const byId = new Map(steps.map((step) => [step.id, step]));

  if (run.status === "done" || run.status === "failed" || run.status === "cancelled") return run;

  /** Captured before the running transition clears it: this is what the resume is completing. */
  const awaited = run.awaitedEvent;
  const resumeReason: "deadline" | "event" | "child" | null = awaited
    ? (deps.resume?.reason ?? "deadline")
    : null;

  // "Started" is the first tick, not the status: every entry point claims the run first, so the row is already `running`
  // on its first tick and the event vocabulary must not turn every start into a resume.
  const firstTick = run.attempt === 0;
  // AR-T1: one root `run` span per workflow run, started on the first tick and persisted in the
  // reserved trace fact so park/resume (and another process) continue the same span. A run without
  // a wired trace store records no trace fact and no span; an existing trace is never duplicated.
  let initialFacts = run.facts;
  if (firstTick) {
    const existingTrace = readRunTrace(initialFacts);
    const startedTrace = beginWorkflowRunTrace({
      ...(deps.traces ? { traces: deps.traces } : {}),
      orgId: run.orgId,
      runId: run.id,
      existing: existingTrace,
    });
    if (!existingTrace && startedTrace) initialFacts = withRunTrace(initialFacts, startedTrace);
  }
  run = {
    ...run,
    status: "running",
    attempt: run.attempt + 1,
    nextStepAt: null,
    awaitedEvent: null,
    ...(initialFacts !== run.facts ? { facts: initialFacts } : {}),
  };
  await deps.store.saveRun(run);
  await deps.store.appendEvent(run.id, {
    type: firstTick ? "run_started" : "resumed",
    stepId: run.currentStep,
    payload: {
      attempt: run.attempt,
      driver: run.driver,
      ...(deps.resume ? { reason: deps.resume.reason } : {}),
      // Only meaningful on the first tick; a resumed run has already recorded which version it is on.
      ...(firstTick && deps.start?.fallbackFrom !== undefined
        ? { fallbackFrom: deps.start.fallbackFrom }
        : {}),
      ...(firstTick && deps.start?.actor ? { actor: deps.start.actor } : {}),
    },
  });

  // Explicitly nullable: under a tsconfig without `noUncheckedIndexedAccess` the `?? null` tail is
  // dead code and the inferred type narrows to `string`, which breaks the awaited-resume assignment.
  let current: string | null = run.currentStep ?? steps[0]?.id ?? null;

  // An `await` that is being resumed: the event wins if it arrived, otherwise the deadline takes
  // `onTimeout`. Both are recorded, because "why did this branch" is the audit question.
  if (awaited && resumeReason) {
    const awaitStep = byId.get(awaited.stepId);
    if (awaitStep?.kind !== "await") {
      return fail(run, deps, `awaited step "${awaited.stepId}" is not an await step`);
    }
    const following = followingStepId(steps, awaitStep);
    if (resumeReason === "event") {
      const payload = deps.resume?.payload ?? null;
      run = {
        ...run,
        facts: { ...run.facts, [awaited.stepId]: { event: awaited.event, payload } },
        currentStep: awaitStep.next ?? following,
      };
      await deps.store.appendEvent(run.id, {
        type: "event_received",
        stepId: awaited.stepId,
        payload: { event: awaited.event, payload },
      });
    } else {
      run = {
        ...run,
        currentStep: awaited.onTimeout ?? awaitStep.next ?? following,
      };
      await deps.store.appendEvent(run.id, {
        type: "timed_out",
        stepId: awaited.stepId,
        payload: {
          event: awaited.event,
          timeoutAt: awaited.timeoutAt,
          next: run.currentStep,
        },
      });
    }
    current = run.currentStep;
    await deps.store.saveRun(run);
  }

  for (let executed = 0; executed < budget; executed += 1) {
    if (deps.signal?.aborted) {
      // The caller gave up on this advance. Stop here, at a step boundary, and leave the run as it stands for the lease to recover.
      return run;
    }
    if (current === null) {
      return finish(run, deps, "no more steps");
    }
    const step = byId.get(current);
    if (!step) {
      // The pinned version is immutable, so this means corrupt data, not an edit.
      return fail(run, deps, `step "${current}" is not in the pinned definition`);
    }

    run = { ...run, currentStep: current };
    await deps.store.appendEvent(run.id, { type: "step_started", stepId: current, payload: {} });

    // A failed step with attempts left parks until `nextStepAt` rather than retrying inside this tick: the due-run sweep already exists for `park`,
    // and retrying without a delay both hammers a downstream that is down and holds the worker. The count persists in `facts[step.id].retries` so
    // the resume knows which attempt it is; `catch` still routes an exhausted step instead of failing the run.
    const maxAttempts = step.retry?.attempts ?? 1;
    const retryPolicy = { ...DEFAULT_RETRY_POLICY, attempts: maxAttempts };
    const priorRetries = Number(
      (run.facts[step.id] as { retries?: number } | undefined)?.retries ?? 0,
    );
    const priorAgentAttemptRaw = (run.facts[step.id] as { agentAttempt?: unknown } | undefined)
      ?.agentAttempt;
    const priorAgentAttempt =
      typeof priorAgentAttemptRaw === "number" && Number.isInteger(priorAgentAttemptRaw)
        ? priorAgentAttemptRaw
        : null;
    const attempts = priorRetries + 1;

    const stepContext: StepContext = {
      orgId: run.orgId,
      runId: run.id,
      attempt: run.attempt,
      stepCount: run.stepCount,
      actorPermissions: run.actorPermissions ?? [],
      input: run.input,
      facts: run.facts,
      ports: deps.ports,
      now,
      followingStepId: followingStepId(steps, step),
      ...(deps.subWorkflow ? { subWorkflow: deps.subWorkflow } : {}),
      ...(deps.agentStep ? { agentStep: deps.agentStep } : {}),
      ...(deps.traces ? { traces: deps.traces } : {}),
      ...(deps.export ? { export: deps.export } : {}),
      ...(deps.exportExpiry ? { exportExpiry: deps.exportExpiry } : {}),
      ...(deps.resume ? { resumeReason: deps.resume.reason } : {}),
      stepRetryCount: priorRetries,
      agentAttempt: priorAgentAttempt,
    };
    const result = await executeStep(step, stepContext);

    // A child-run link is the *park's* pointer. Once the step produced an outcome the link is spent, so it is dropped here
    // — before the retry/catch branches — rather than only on success: a retried `workflow` step must start a fresh call
    // instead of replaying a settled child forever, and `catch` must see a step that can be re-entered.
    if (result.kind !== "park") {
      run = {
        ...run,
        facts: dropAgentLink(dropSubWorkflowLink(run.facts, step.id), step.id),
      };
    }

    if (
      result.kind === "fail" &&
      attempts < maxAttempts &&
      maxAttempts > 1 &&
      result.retryable !== false
    ) {
      const delayMs = retryDelayMs(retryPolicy, attempts + 1);
      const parkedAt = new Date(now.getTime() + delayMs);
      const waiting: WorkflowRunRow = {
        ...run,
        status: "waiting",
        // Stay on the same step: the resume re-executes it, which is what an attempt is.
        currentStep: step.id,
        nextStepAt: parkedAt,
        awaitedEvent: null,
        facts: {
          ...run.facts,
          [step.id]: {
            ...(run.facts[step.id] as object | undefined),
            retries: attempts,
            ...(result.startedChildAttempt !== undefined
              ? { agentAttempt: result.startedChildAttempt }
              : {}),
          },
        },
      };
      await deps.store.appendEvent(waiting.id, {
        type: "parked",
        stepId: step.id,
        payload: {
          nextStepAt: parkedAt.toISOString(),
          retryAttempt: attempts,
          delayMs,
          error: result.error,
        },
      });
      await deps.store.saveRun(waiting);
      return waiting;
    }

    if (result.kind === "fail" && step.catch) {
      const target = step.catch === END_TARGET ? null : step.catch;
      await deps.store.appendEvent(run.id, {
        type: "step_failed",
        stepId: step.id,
        payload: { error: result.error, attempts, catch: step.catch },
      });
      run = {
        ...run,
        facts: {
          ...run.facts,
          [step.id]: { ...(result.details ?? {}), error: result.error },
        },
        currentStep: target,
      };
      await deps.store.saveRun(run);
      if (target === null) {
        const done: WorkflowRunRow = {
          ...run,
          status: "done",
          currentStep: null,
          finishedAt: now,
        };
        await deps.store.appendEvent(done.id, {
          type: "finished",
          stepId: step.id,
          payload: { reason: "caught" },
        });
        return saveTerminalRun(deps, done);
      }
      current = target;
      continue;
    }

    if (result.kind === "fail") return fail(run, deps, result.error);

    if (result.kind === "cancel") {
      // The callee was cancelled: a cancellation is not a failure, so the parent is cancelled too and the timeline says why
      // (RFC-004 §7 — the child's terminal state drives the parent).
      const cancelled: WorkflowRunRow = {
        ...run,
        status: "cancelled",
        currentStep: null,
        nextStepAt: null,
        awaitedEvent: null,
        finishedAt: now,
      };
      await deps.store.appendEvent(cancelled.id, {
        type: "cancelled",
        stepId: step.id,
        payload: {
          reason: result.reason,
          ...(result.childRunId ? { childRunId: result.childRunId } : {}),
        },
      });
      return saveTerminalRun(deps, cancelled);
    }

    if (result.kind === "finish") {
      const done: WorkflowRunRow = {
        ...run,
        status: "done",
        currentStep: null,
        finishedAt: now,
      };
      await deps.store.appendEvent(done.id, {
        type: "finished",
        stepId: step.id,
        payload: { ...(result.reason ? { reason: result.reason } : {}) },
      });
      return saveTerminalRun(deps, done);
    }

    if (result.kind === "park") {
      const parkBase = result.facts ? { ...run.facts, ...result.facts } : run.facts;
      const waiting: WorkflowRunRow = {
        ...run,
        status: "waiting",
        // A `wait` completes by elapsing, so the run continues at the following step; an `await`
        // stays on itself until an event or its deadline resolves the park. A `foreach` that parked
        // inside its body holds its own step and carries the cursor in facts, and a `workflow` step
        // waiting on a child holds itself and carries the parent → child link.
        currentStep: result.holdStep ? step.id : result.nextStepId,
        nextStepAt: result.nextStepAt,
        awaitedEvent: result.awaitedEvent,
        ...(result.cursor || result.link || result.agentLink || result.facts
          ? {
              facts: parkFacts(parkBase, step.id, result.cursor, result.link, result.agentLink),
            }
          : {}),
      };
      await deps.store.appendEvent(waiting.id, {
        type: "parked",
        stepId: step.id,
        payload: {
          nextStepAt: result.nextStepAt?.toISOString() ?? null,
          nextStepId: result.nextStepId,
          ...(result.awaitedEvent ? { await: result.awaitedEvent } : {}),
          // RFC-004 §7: the cursor is the explanation of where a loop stopped, so the timeline says it too.
          ...(result.cursor
            ? {
                foreach: {
                  item: result.cursor.index,
                  itemCount: result.cursor.total,
                  nextNestedStep: result.cursor.next,
                },
              }
            : {}),
          // The explicit link an operator (and the child's own terminal transition) uses to find the child run.
          ...(result.link
            ? {
                subWorkflow: {
                  runId: result.link.childRunId,
                  name: result.link.name,
                  workflowId: result.link.workflowId,
                },
              }
            : {}),
          ...(result.agentLink
            ? {
                agent: {
                  runId: result.agentLink.childRunId,
                  agentType: result.agentLink.agentType,
                  attempt: result.agentLink.attempt,
                  traceId: result.agentLink.trace.traceId,
                  spanId: result.agentLink.trace.spanId,
                  ...(result.agentLink.deadlineAt
                    ? { deadlineAt: result.agentLink.deadlineAt }
                    : {}),
                },
              }
            : {}),
        },
      });
      await deps.store.saveRun(waiting);
      return waiting;
    }

    // `next`: the effect completed, so it may be recorded.
    run = {
      ...run,
      facts: dropCursor(clearRetryCount(run.facts, step.id, result.facts), step.id),
      stepCount: run.stepCount + 1,
    };
    if (result.event) {
      await deps.store.appendEvent(run.id, { ...result.event, stepId: step.id });
    }
    await deps.store.appendEvent(run.id, {
      type: "step_completed",
      stepId: step.id,
      payload: {
        next: result.next,
        ...(result.details ?? {}),
        ...(result.facts && result.omitFactsInEvent !== true ? { facts: result.facts } : {}),
      },
    });

    if (run.stepCount >= WORKFLOW_LIMITS.maxSteps) {
      return fail(run, deps, `step budget of ${WORKFLOW_LIMITS.maxSteps} exceeded`);
    }

    if (result.next === null || result.next === END_TARGET) {
      const done: WorkflowRunRow = {
        ...run,
        status: "done",
        currentStep: null,
        finishedAt: now,
      };
      await deps.store.appendEvent(done.id, {
        type: "finished",
        stepId: step.id,
        payload: { reason: "workflow ended" },
      });
      return saveTerminalRun(deps, done);
    }

    run = { ...run, currentStep: result.next };
    await deps.store.saveRun(run);
    current = result.next;
  }

  // The budget is spent: park for a moment instead of spinning, and let the scanner continue.
  const parked: WorkflowRunRow = {
    ...run,
    status: "waiting",
    nextStepAt: new Date(now.getTime() + BUDGET_CONTINUATION_MS),
  };
  await deps.store.appendEvent(parked.id, {
    type: "budget_exhausted",
    stepId: parked.currentStep,
    payload: { budget, continuationAt: parked.nextStepAt?.toISOString() ?? null },
  });
  await deps.store.saveRun(parked);
  return parked;
}

async function finish(
  run: WorkflowRunRow,
  deps: AdvanceDeps,
  reason: string,
): Promise<WorkflowRunRow> {
  const now = deps.now?.() ?? new Date();
  const done: WorkflowRunRow = { ...run, status: "done", currentStep: null, finishedAt: now };
  await deps.store.appendEvent(done.id, { type: "finished", stepId: null, payload: { reason } });
  return saveTerminalRun(deps, done);
}

async function fail(
  run: WorkflowRunRow,
  deps: AdvanceDeps,
  error: string,
): Promise<WorkflowRunRow> {
  const now = deps.now?.() ?? new Date();
  const failed: WorkflowRunRow = {
    ...run,
    status: "failed",
    error,
    finishedAt: now,
  };
  await deps.store.appendEvent(failed.id, {
    type: "failed",
    stepId: run.currentStep,
    payload: { error },
  });
  return saveTerminalRun(deps, failed);
}

/**
 * Save a terminal run row and close its root trace span exactly once.
 *
 * The persisted ref is removed from the terminal facts before the immutable terminal row is
 * saved, so re-entering this path (duplicate resume/wake) finds no ref and cannot emit a second
 * row. The trace close is observational and swallowed by `endWorkflowRunTrace`.
 */
async function saveTerminalRun(
  deps: Pick<AdvanceDeps, "store" | "traces">,
  terminal: WorkflowRunRow,
): Promise<WorkflowRunRow> {
  const outcome = await deps.store.saveTerminalRun(terminal);
  if (!outcome.written || !outcome.row) {
    // Another terminal writer (e.g. an operator cancel) won the same conditional UPDATE; its
    // path owns the span close. Report the persisted row so the caller sees the real outcome.
    return (await deps.store.getRun(terminal.orgId, terminal.id)) ?? terminal;
  }
  await endWorkflowRunTrace({
    ...(deps.traces ? { traces: deps.traces } : {}),
    run: outcome.row,
    ...(outcome.spanRef ? { spanRef: outcome.spanRef } : {}),
  });
  return outcome.row;
}

function followingStepId(steps: WorkflowStep[], step: WorkflowStep): string | null {
  const index = steps.indexOf(step);
  return index >= 0 ? (steps[index + 1]?.id ?? null) : null;
}

/**
 * One executor per step kind. `satisfies` — not a type annotation — is what makes the registry
 * exhaustive: every kind in the union needs an entry, each entry receives its own variant, and a
 * step that the grammar accepts but the runner cannot execute is a compile error rather than a run
 * that fails at 3am. The registry is the runner's only step list; there is no second one to drift.
 */
type StepOf<K extends WorkflowStepType> = Extract<WorkflowStep, { kind: K }>;

const EXECUTORS = {
  send: (step: StepOf<"send">, context) => executeSend(step, context),
  resolve: (step: StepOf<"resolve">, context) => executeResolve(step, context),
  transform: async (step: StepOf<"transform">, context) => {
    try {
      const expression = compileTransformExpression(step.params.expr);
      const value = await expression.evaluate({
        facts: context.facts,
        input: context.input,
      });
      return {
        kind: "next",
        next: nextAfter(step, context),
        // `undefined` would disappear from JSON; storing null keeps "the fact exists and is empty".
        facts: { [step.id]: value === undefined ? null : value },
      };
    } catch (cause) {
      return { kind: "fail", error: `transform: ${messageOf(cause)}` };
    }
  },
  foreach: (step: StepOf<"foreach">, context) => executeForeach(step, context),
  workflow: async (step: StepOf<"workflow">, context) => {
    if (!context.subWorkflow) {
      return {
        kind: "fail",
        error: "workflow: sub-workflows are not configured on this deployment",
      };
    }
    // A saved link means this step already has a child: the parent is re-entering to *settle* it, never to start a
    // second one. An unreadable link fails instead of being read as "no child" for exactly that reason.
    const saved = readSubWorkflowLink(context.facts, step.id);
    if (saved.state === "corrupt") {
      return {
        kind: "fail",
        error: `workflow: the saved child link for "${step.id}" is unreadable (${JSON.stringify(
          saved.raw,
        )}); refusing to start a second child`,
      };
    }
    try {
      // The request is built per arm, not spread: `settle` without a child is unrepresentable in `SubWorkflowInput`, so
      // the compiler enforces the "never settle nothing / never start a second child" rule at this call site.
      const request =
        saved.state === "ok"
          ? {
              mode: "settle" as const,
              orgId: context.orgId,
              workflowId: saved.link.workflowId,
              name: saved.link.name,
              input: step.params.input ?? {},
              parentRunId: context.runId,
              parentStepId: step.id,
              childRunId: saved.link.childRunId,
            }
          : {
              mode: "start" as const,
              orgId: context.orgId,
              workflowId: step.params.workflowId,
              input: step.params.input ?? {},
              parentRunId: context.runId,
              parentStepId: step.id,
            };
      const result = await context.subWorkflow(request);
      if (result.status === "done") {
        return {
          kind: "next",
          next: nextAfter(step, context),
          facts: {
            [step.id]: { runId: result.runId, status: result.status, facts: result.facts },
          },
          details: { childRunId: result.runId, childStatus: result.status },
        };
      }
      if (result.status === "failed") {
        // The child's own reason is the parent's failure: a parent cannot claim a different explanation for a callee.
        return {
          kind: "fail",
          error: `workflow: "${saved.state === "ok" ? (saved.link.name ?? result.workflowName ?? step.params.workflowId) : (result.workflowName ?? step.params.workflowId)}" failed${result.error ? `: ${result.error}` : ""}`,
        };
      }
      if (result.status === "cancelled") {
        return {
          kind: "cancel",
          reason: `sub-workflow "${saved.state === "ok" ? (saved.link.name ?? result.workflowName ?? step.params.workflowId) : (result.workflowName ?? step.params.workflowId)}" was cancelled`,
          childRunId: result.runId,
        };
      }
      // pending / running / waiting: the callee is not terminal yet. Park the parent on it with **no deadline** — the
      // child's terminal transition is the only thing that moves the parent, so nothing polls and nothing is missed.
      return {
        kind: "park",
        nextStepAt: null,
        awaitedEvent: null,
        nextStepId: null,
        holdStep: true,
        link: {
          childRunId: result.runId,
          // The callee's frozen version name, when the result carries it; the id is a safe fallback label.
          name: result.workflowName ?? step.params.workflowId,
          workflowId: step.params.workflowId,
        },
      };
    } catch (cause) {
      return { kind: "fail", error: `workflow: ${messageOf(cause)}` };
    }
  },
  agent: (step: StepOf<"agent">, context) => executeAgent(step, context),
  export: async (step: StepOf<"export">, context) => {
    if (!context.export) {
      return {
        kind: "fail",
        error: "export: report exports are not configured on this deployment",
      };
    }
    try {
      const result = await context.export({
        orgId: context.orgId,
        dataset: step.params.dataset,
        ...(step.params.filters ? { filters: step.params.filters } : {}),
        // A resumed run reuses the export row instead of writing a second file (REPORTS-001 §8.1).
        idempotencyKey: `${context.runId}:${step.id}`,
        workflowRunId: context.runId,
        actorPermissions: context.actorPermissions,
      });
      return {
        kind: "next",
        next: nextAfter(step, context),
        facts: {
          [step.id]: {
            exportId: result.exportId,
            downloadUrl: result.downloadUrl,
            rowCount: result.rowCount,
            expiresAt: result.expiresAt,
          },
        },
        details: { exportId: result.exportId, rowCount: result.rowCount },
      };
    } catch (cause) {
      // Carry the domain code: "FORBIDDEN export: …" is what makes the failure diagnosable from the run record.
      const code = cause instanceof DomainError ? `${cause.code} ` : "";
      return { kind: "fail", error: `export: ${code}${messageOf(cause)}` };
    }
  },
  switch: (step: StepOf<"switch">, context) => Promise.resolve(executeSwitch(step, context)),
  wait: (step: StepOf<"wait">, context) =>
    Promise.resolve({
      kind: "park",
      nextStepAt: new Date(context.now.getTime() + durationToMs(step.params)),
      awaitedEvent: null,
      nextStepId: nextAfter(step, context),
    }),
  await: (step: StepOf<"await">, context) => {
    const timeoutAt = new Date(
      context.now.getTime() + durationToMs(step.params.timeout),
    ).toISOString();
    let correlationKey: string | null = null;
    if (step.params.correlationKey) {
      // Same scope shape as `transform`: `{ input, facts }` — so `input.userId` means what it reads as.
      const value = resolvePathValue(
        { input: context.input, facts: context.facts },
        step.params.correlationKey,
      );
      if (value === undefined || value === null || value === "") {
        // Failing is the safe answer: a null key would match every run waiting on this event. When the missing key is the
        // delivery id of a **deferred** send, say why: that id does not exist until the scheduled send leaves, so the wait
        // could only ever time out — a named failure beats a 24-hour park.
        const deferred = deferredSendHint(context.facts, step.params.correlationKey);
        return Promise.resolve({
          kind: "fail",
          error: `await: correlationKey "${step.params.correlationKey}" resolved to nothing${
            deferred ? ` — ${deferred}` : ""
          }`,
        });
      }
      correlationKey = String(value);
    }
    return Promise.resolve({
      kind: "park",
      nextStepAt: new Date(timeoutAt),
      awaitedEvent: {
        event: step.params.event,
        timeoutAt,
        stepId: step.id,
        onTimeout: step.params.onTimeout ?? null,
        correlationKey,
      },
      nextStepId: nextAfter(step, context),
      holdStep: true,
    });
  },
  end: (step: StepOf<"end">) => Promise.resolve({ kind: "finish", reason: step.params.reason }),
} satisfies {
  [K in WorkflowStepType]: (step: StepOf<K>, context: StepContext) => Promise<StepResult>;
};

/** The registered executors, keyed by step type — the manifest↔executor drift test reads this. */
export function workflowExecutorTypes(): WorkflowStepType[] {
  return Object.keys(EXECUTORS) as WorkflowStepType[];
}

type StepExecutor = (step: WorkflowStep, context: StepContext) => Promise<StepResult>;

async function executeStep(step: WorkflowStep, context: StepContext): Promise<StepResult> {
  // The registry above is total over the union (`satisfies` proves it) and keyed by the same
  // discriminant, but TypeScript cannot correlate `step.kind` with the entry at that key; this is
  // the one assertion that does, and the parameter type per entry is still checked at `satisfies`.
  const executor = EXECUTORS[step.kind] as StepExecutor | undefined;
  // A pinned document written before the union existed has no `kind`, so the lookup misses. Failing the step with a named error is the difference between a run that
  // reports "unknown step kind" and one that throws a TypeError inside the sweep, retries forever and never reaches `failed` (found by review).
  if (!executor) {
    return {
      kind: "fail",
      error: `unknown step kind "${String((step as { kind?: unknown }).kind)}" — a document pinned before the discriminated-union grammar needs re-pinning`,
    };
  }
  return executor(step, context);
}

/**
 * The grammar's `channel` names and comms' channel names differ in one place: `inbox` is `in_app` in the comms layer.
 * One table, so a later rename is a compile error at the mapping rather than a send that silently routes by trigger.
 */
const COMMS_CHANNEL: Record<
  NonNullable<StepOf<"send">["params"]["channel"]>,
  WorkflowNotifyChannel
> = {
  email: "email",
  sms: "sms",
  push: "push",
  inbox: "in_app",
};

/**
 * Why an `await` on a send's delivery id cannot resolve: the send was **deferred** (quiet hours, `sendAt`), so it is a
 * `comms_scheduled` row and has no delivery id until it leaves — and therefore no provider callback to await.
 *
 * Only names a hint when the path is `facts.<stepId>.<…>` and that step's fact is a deferred send, so an ordinary missing
 * key keeps the plain message.
 */
function deferredSendHint(facts: Record<string, unknown>, path: string): string | null {
  const match = /^facts\.([a-z][a-z0-9_-]{0,63})\./.exec(path);
  const stepId = match?.[1];
  if (!stepId) return null;
  const fact = facts[stepId];
  if (typeof fact !== "object" || fact === null) return null;
  if ((fact as { scheduled?: unknown }).scheduled !== true) return null;
  return `the send "${stepId}" was deferred into comms_scheduled, so it has no delivery id until it leaves and no callback can match it; await a different key or end the run after the scheduled send`;
}

/** The export facts a run holds: `{ stepId, exportId }` for every completed `export` step. */ function exportRefsIn(
  facts: Record<string, unknown>,
): Array<{ stepId: string; exportId: string }> {
  const refs: Array<{ stepId: string; exportId: string }> = [];
  for (const [stepId, value] of Object.entries(facts)) {
    if (typeof value !== "object" || value === null) continue;
    const fact = value as { exportId?: unknown; downloadUrl?: unknown };
    // The whole export fact, not just an `exportId`: a transform may map any object, and withdrawing a file because an
    // unrelated fact happened to carry that key would be the wrong direction. RFC-004 D18 fixes the four names.
    if (
      typeof fact.exportId === "string" &&
      fact.exportId &&
      typeof fact.downloadUrl === "string"
    ) {
      refs.push({ stepId, exportId: fact.exportId });
    }
  }
  return refs;
}

async function executeSend(step: StepOf<"send">, context: StepContext): Promise<StepResult> {
  if (!context.ports.notify) {
    return {
      kind: "fail",
      error: "send: the comms notify port is not configured",
    };
  }

  const recipient = step.params.to
    ? firstString(resolvePathValue({ input: context.input, facts: context.facts }, step.params.to))
    : firstString(context.facts.to, context.input.to, context.input.email);
  if (!recipient) {
    return {
      kind: "fail",
      error: step.params.to
        ? `send: "to" (${step.params.to}) resolved to nothing — a foreach item must carry an address`
        : "send: no recipient — supply input.to (a contact lookup lands with the comms consumer, P3)",
    };
  }

  // The step's own `userId` is the explicit recipient; absent, the run's subject is the recipient. D-010.
  const userId = firstString(step.params.userId, context.input.userId, context.facts.userId);
  const variables = toStringVariables(step.params.variables);
  const channel = step.params.channel ? COMMS_CHANNEL[step.params.channel] : undefined;
  try {
    const result = await context.ports.notify(context.orgId, {
      trigger: step.params.trigger,
      to: recipient,
      // The key is stable across a crash-retry of the *same* step (stepCount is unchanged), yet a
      // legitimate re-entry through a back-edge gets a new one. The run's `attempt` is a tick counter,
      // not a step key — using it here would make crash-retries re-send. Inside a foreach the item
      // index is part of the key, or every iteration would be deduped as the first.
      idempotencyKey: `${context.runId}:${step.id}:${context.stepCount}${
        context.iteration === undefined ? "" : `:${context.iteration}`
      }`,
      ...(userId ? { userId } : {}),
      ...(variables ? { variables } : {}),
      ...(step.params.locale ? { locale: step.params.locale } : {}),
      ...(channel ? { channel } : {}),
    });

    if (result.skipped) {
      // The port's contract requires a reason on every skip; a producer that omits it is broken, and inventing a reason
      // here would hide that. Fail the step with a message that names the defect (and it is a *step* failure, so `catch`
      // can route it and the run records where it died).
      if (!result.reason) {
        return {
          kind: "fail",
          error: "send: the notify port returned a skip without a reason",
        };
      }
      // COMMS-005 §3: a gate skip is recorded and the run continues. It is not a failure. The *reason* is the gate's
      // own word for it, from the one shared vocabulary — and `kind` says whether the person decided, the address is
      // unusable, or the deployment could not honour the request.
      const skip = {
        skipped: true,
        reason: result.reason,
        kind: skipKind(result.reason),
        ...(result.channel ? { channel: result.channel } : {}),
      };
      const expiry = await expireSkippedExport(context);
      return {
        kind: "next",
        next: nextAfter(step, context),
        facts: { [step.id]: skip },
        event: {
          type: "send_skipped",
          payload: {
            trigger: step.params.trigger,
            ...skip,
            ...(expiry ? { exportExpiry: expiry } : {}),
          },
        },
      };
    }
    return {
      kind: "next",
      next: nextAfter(step, context),
      facts: { [step.id]: { ...result, ...(channel ? { channel } : {}) } },
    };
  } catch (cause) {
    return { kind: "fail", error: `send: ${messageOf(cause)}` };
  }
}

/**
 * The reports side of a gate skip (REPORTS-001 §8 rule 3): the file the skipped send was carrying must stop being
 * downloadable. The run can only *name* that file when it produced exactly one export, because `send` variables are
 * static strings (no interpolation), so with two or more exports the honest answer is "undetermined" and no withdrawal
 * — omitting the id would withdraw every ready export of the run, including a link that was already delivered
 * (`reports/export-expiry.ts` says why that is the wrong direction).
 *
 * An unwired seam is **recorded**, not silent: a run that produced an export and skipped the send that carried it must not
 * leave a PII file downloadable with nothing on the timeline saying why nothing happened.
 */
async function expireSkippedExport(
  context: StepContext,
): Promise<
  | { expired: number }
  | { undetermined: string[] }
  | { skipped: "not-configured" }
  | { error: string }
  | null
> {
  const exports = exportRefsIn(context.facts);
  if (exports.length === 0) return null;
  if (!context.exportExpiry) return { skipped: "not-configured" };
  if (exports.length > 1) return { undetermined: exports.map((entry) => entry.stepId) };
  const [only] = exports;
  if (!only) return null;
  try {
    const outcome = await context.exportExpiry({
      orgId: context.orgId,
      workflowRunId: context.runId,
      reason: "send-skipped",
      exportId: only.exportId,
    });
    return { expired: outcome.expired };
  } catch (cause) {
    // The skip already happened and the run must continue, but a file that stays downloadable is a data-protection
    // fact: it goes on the timeline and into the swallowed-error counter rather than disappearing.
    noteSwallowed("workflows.send.export-expiry", cause);
    return { error: messageOf(cause) };
  }
}

async function executeResolve(step: StepOf<"resolve">, context: StepContext): Promise<StepResult> {
  const { fact, from, key } = step.params;

  if (from === "audience") {
    if (!context.ports.audienceMemberships) {
      return { kind: "fail", error: "resolve: the audience membership port is not configured" };
    }
    if (!key) {
      return { kind: "fail", error: "resolve: from audience requires key (the audience key)" };
    }
    const userId = firstString(context.input.userId, context.facts.userId);
    if (!userId) {
      return { kind: "fail", error: "resolve: from audience requires input.userId" };
    }
    try {
      const memberships = await context.ports.audienceMemberships(context.orgId, userId);
      return {
        kind: "next",
        next: nextAfter(step, context),
        facts: { [fact]: { audienceKey: key, member: memberships.includes(key) } },
      };
    } catch (cause) {
      return { kind: "fail", error: `resolve: ${messageOf(cause)}` };
    }
  }

  // Recorded rather than silently returning false, which would send the wrong branch.
  return {
    kind: "fail",
    error: `resolve: source "${from}" is not wired yet (lands with the comms consumer, P3)`,
  };
}

/* -------------------------------------------------------------------------------------------------
 * AR-D1 — the `agent` step
 *
 * The runner never runs the model loop. It delegates to the real agent child (one per
 * `(workflowRunId, stepId, attempt)`), parks the parent with a durable link and no polling, and
 * settles the child's terminal state through the same wake/resume path a nested workflow uses.
 * ---------------------------------------------------------------------------------------------- */

function agentSpanRef(context: StepContext, trace: TraceContext): TraceSpanRef | undefined {
  if (!context.traces) return undefined;
  try {
    return context.traces
      .startSpan({
        orgId: context.orgId,
        context: trace,
        kind: "step",
        name: "agent-step",
      })
      .ref();
  } catch (cause) {
    noteSwallowed("workflows.agent-step.trace-start", cause);
    return undefined;
  }
}

async function endAgentSpan(
  context: StepContext,
  spanRef: TraceSpanRef | undefined,
  input: {
    status: "ok" | "error" | "cancelled";
    result?: Record<string, unknown>;
    error?: string;
  },
): Promise<void> {
  if (!context.traces || !spanRef) return;
  try {
    await context.traces.resumeSpan(spanRef).end({
      status: input.status,
      ...(input.result ? { result: input.result } : {}),
      ...(input.error ? { error: input.error } : {}),
    });
  } catch (cause) {
    // Trace detail is observational; never replace the step's outcome with a trace-store failure.
    noteSwallowed("workflows.agent-step.trace-end", cause);
  }
}

function resolveAgentPrompt(step: StepOf<"agent">, context: StepContext): string | null {
  const prompt = step.params.prompt;
  if (typeof prompt === "string") return prompt;
  const value = resolvePathValue({ input: context.input, facts: context.facts }, prompt.from);
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function resolveAgentInput(
  step: StepOf<"agent">,
  context: StepContext,
): Record<string, unknown> | null {
  let fromReference: Record<string, unknown> = {};
  if (step.params.inputFrom) {
    const value = resolvePathValue(
      { input: context.input, facts: context.facts },
      step.params.inputFrom,
    );
    if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
    fromReference = value as Record<string, unknown>;
  }
  return { ...fromReference, ...(step.params.input ?? {}) };
}

function agentLinkForPark(link: AgentLink): StepResult {
  return {
    kind: "park",
    nextStepAt: link.deadlineAt ? new Date(link.deadlineAt) : null,
    awaitedEvent: null,
    nextStepId: null,
    holdStep: true,
    agentLink: link,
  };
}

function agentPreChildFailure(cause: unknown): StepResult {
  if (cause instanceof DomainError) {
    if (cause.code === "AGENT_PAUSED") {
      return {
        kind: "fail",
        error: `agent_killed: ${cause.message}`,
        details: { code: "agent_killed", reason: cause.message },
        retryable: false,
      };
    }
    if (cause.details?.field === "budget") {
      return {
        kind: "fail",
        error: `agent_budget_exhausted: ${cause.message}`,
        details: { code: "agent_budget_exhausted", reason: cause.message },
        retryable: false,
      };
    }
  }
  return { kind: "fail", error: `agent: ${messageOf(cause)}`, retryable: true };
}

const AGENT_FACT_OUTPUT_MAX_CHARS = 8_192;

/**
 * A workflow fact is a reference/summary, not a transcript or a large payload. A small output is
 * kept as-is; a large one becomes a bounded summary plus the child run id (the child owns detail).
 */
function boundAgentOutput(runId: string, output: unknown): unknown {
  if (output === null || output === undefined) return output ?? null;
  let json: string;
  try {
    json = JSON.stringify(output) ?? "";
  } catch (cause) {
    noteSwallowed("workflows.agent-step.bound-output", cause);
    return { truncated: true, ref: runId, reason: "unserializable" };
  }
  if (json.length <= AGENT_FACT_OUTPUT_MAX_CHARS) return output;
  const summary =
    typeof output === "object" &&
    output !== null &&
    typeof (output as { summary?: unknown }).summary === "string"
      ? (output as { summary: string }).summary.slice(0, 1_000)
      : undefined;
  return {
    truncated: true,
    bytes: json.length,
    ref: runId,
    ...(summary ? { summary } : {}),
  };
}

async function finishAgentChild(
  step: StepOf<"agent">,
  context: StepContext,
  child: AgentStepChild,
  spanRef: TraceSpanRef | undefined,
  startedAttempt: number,
): Promise<StepResult> {
  const runId = child.runId ?? "";
  // The event records the step span reference. With a trace store that is the real span; without
  // one it is still the step context the child run was parented to.
  const traceRef =
    spanRef?.context ??
    (child.trace
      ? { ...child.trace, spanId: child.trace.parentSpanId ?? child.trace.spanId }
      : null);
  const outcome = classifyAgentChildOutcome(child);
  if (outcome.code === "completed") {
    const result = {
      runId,
      output: child.output,
      draftIds: child.draftIds,
    };
    let output: unknown = result.output;
    if (step.params.outputMapping) {
      try {
        const expression = compileTransformExpression(step.params.outputMapping);
        output = await expression.evaluate({
          facts: context.facts,
          input: context.input,
          result,
        });
      } catch (cause) {
        await endAgentSpan(context, spanRef, {
          status: "error",
          error: `output mapping failed: ${messageOf(cause)}`,
        });
        return {
          kind: "fail",
          error: `agent_output_mapping: ${messageOf(cause)}`,
          details: { code: "agent_output_mapping", runId },
          retryable: false,
        };
      }
    }
    output = boundAgentOutput(runId, output);
    await endAgentSpan(context, spanRef, {
      status: "ok",
      result: { runId, status: child.status, draftCount: child.draftIds.length },
    });
    return {
      kind: "next",
      next: nextAfter(step, context),
      facts: { [step.id]: { ...result, output: output === undefined ? null : output } },
      omitFactsInEvent: true,
      details: {
        childRunId: runId,
        childStatus: child.status,
        traceId: traceRef?.traceId,
        spanId: traceRef?.spanId,
      },
    };
  }

  if (
    step.params.continueOnDenial === true &&
    outcome.denial &&
    (outcome.code === "agent_approval_rejected" ||
      outcome.code === "agent_approval_timeout" ||
      outcome.code === "agent_timeout")
  ) {
    await endAgentSpan(context, spanRef, {
      status: "ok",
      result: { runId, status: child.status, outcome: outcome.denial },
    });
    return {
      kind: "next",
      next: nextAfter(step, context),
      facts: {
        [step.id]: {
          runId,
          output: null,
          draftIds: child.draftIds,
          outcome: outcome.denial,
          reason: outcome.reason,
        },
      },
      details: {
        childRunId: runId,
        childStatus: child.status,
        outcome: outcome.denial,
        traceId: traceRef?.traceId,
        spanId: traceRef?.spanId,
      },
      omitFactsInEvent: true,
    };
  }

  await endAgentSpan(context, spanRef, {
    status: outcome.code === "agent_cancelled" ? "cancelled" : "error",
    error: `${outcome.code}: ${outcome.reason}`,
  });
  if (outcome.code === "agent_cancelled" || child.status === "missing") {
    if (child.status === "missing") {
      return {
        kind: "fail",
        error: `agent_failed: linked agent child ${runId || "(unknown)"} is missing`,
        details: { code: "agent_failed", runId },
        retryable: false,
      };
    }
    return {
      kind: "cancel",
      reason: `agent child "${runId}" was cancelled: ${outcome.reason}`,
      childRunId: runId,
    };
  }
  return {
    kind: "fail",
    error: `${outcome.code}: ${outcome.reason}`,
    details: {
      code: outcome.code,
      runId,
      reason: outcome.reason,
      ...(outcome.denial ? { outcome: outcome.denial } : {}),
    },
    // Only an opted-in retry of a started child may create a new child + new reservation; budget,
    // kill, cancellation, step ceilings and approval denials never auto-retry.
    retryable: step.params.retryAfterFailure === true && outcome.code === "agent_failed",
    startedChildAttempt: startedAttempt,
  };
}

async function timeoutAgentChild(
  step: StepOf<"agent">,
  context: StepContext,
  link: AgentLink,
  child: AgentStepChild,
  spanRef: TraceSpanRef | undefined,
): Promise<StepResult> {
  const awaitingApproval = child.status === "awaiting_approval";
  const code = awaitingApproval ? "agent_approval_timeout" : "agent_timeout";
  const reason = awaitingApproval
    ? "the agent child was still awaiting approval at the step deadline"
    : "the agent child was still running at the step deadline";
  const traceRef = spanRef?.context ?? link.trace;
  const error = `${awaitingApproval ? "approval_timeout" : "timeout"}: ${reason}`;
  if (context.agentStep) {
    try {
      await context.agentStep.cancel({
        orgId: context.orgId,
        parentRunId: context.runId,
        stepId: step.id,
        childRunId: link.childRunId,
        error,
      });
    } catch (cause) {
      // Best effort: the parent's typed failure is still the truth; the record says the cancel was not confirmed.
      noteSwallowed("workflows.agent-step.cancel-on-timeout", cause);
    }
  }
  await endAgentSpan(context, spanRef, { status: "error", error: `${code}: ${reason}` });
  if (step.params.continueOnDenial === true) {
    return {
      kind: "next",
      next: nextAfter(step, context),
      facts: {
        [step.id]: {
          runId: link.childRunId,
          output: null,
          draftIds: child.draftIds,
          outcome: "timed_out",
          reason,
        },
      },
      details: {
        childRunId: link.childRunId,
        outcome: "timed_out",
        traceId: traceRef.traceId,
        spanId: traceRef.spanId,
      },
      omitFactsInEvent: true,
    };
  }
  return {
    kind: "fail",
    error: `${code}: ${reason}`,
    details: {
      code,
      runId: link.childRunId,
      reason,
      ...(awaitingApproval ? { outcome: "timed_out" } : {}),
    },
    retryable: false,
  };
}

async function executeAgent(step: StepOf<"agent">, context: StepContext): Promise<StepResult> {
  if (!context.agentStep) {
    return {
      kind: "fail",
      error: "agent: the agent runtime is not configured on this deployment",
      retryable: true,
    };
  }
  const saved = readAgentLink(context.facts, step.id);
  if (saved.state === "corrupt") {
    return {
      kind: "fail",
      error: `agent: saved child link for "${step.id}" is unreadable; refusing to start a second child`,
      retryable: false,
    };
  }

  if (saved.state === "ok") {
    const link = saved.link;
    const expected = agentStepChildRunId(context.orgId, context.runId, step.id, link.attempt);
    if (expected !== link.childRunId) {
      return {
        kind: "fail",
        error: `agent: saved child link for "${step.id}" points at another run's child`,
        retryable: false,
      };
    }
    let child: AgentStepChild;
    try {
      child = await context.agentStep.settle({
        orgId: context.orgId,
        parentRunId: context.runId,
        stepId: step.id,
        childRunId: link.childRunId,
      });
    } catch (cause) {
      // The child was started; re-reading may be transient. Keep the link and let the recovery
      // sweep re-read it instead of starting a second child.
      noteSwallowed("workflows.agent-step.settle-read", cause);
      return agentLinkForPark(link);
    }
    if (child.status === "missing") {
      await endAgentSpan(context, link.spanRef, {
        status: "error",
        error: `agent_failed: linked agent child ${link.childRunId} is missing`,
      });
      return {
        kind: "fail",
        error: `agent_failed: linked agent child ${link.childRunId} is missing`,
        details: { code: "agent_failed", runId: link.childRunId },
        retryable: false,
      };
    }
    const deadline = link.deadlineAt ? new Date(link.deadlineAt) : null;
    const terminal = isTerminalAgentChildStatus(child.status);
    if (terminal && deadline) {
      const finishedAt = child.outcome?.finishedAt
        ? new Date(child.outcome.finishedAt)
        : child.updatedAt
          ? new Date(child.updatedAt)
          : null;
      const late =
        finishedAt !== null
          ? finishedAt.getTime() > deadline.getTime()
          : context.now.getTime() >= deadline.getTime();
      if (late) {
        return timeoutAgentChild(step, context, link, child, link.spanRef);
      }
    }
    if (!terminal) {
      if (
        context.resumeReason === "deadline" &&
        deadline &&
        context.now.getTime() >= deadline.getTime()
      ) {
        return timeoutAgentChild(step, context, link, child, link.spanRef);
      }
      return agentLinkForPark(link);
    }
    return finishAgentChild(step, context, child, link.spanRef, link.attempt);
  }

  const prompt = resolveAgentPrompt(step, context);
  if (!prompt) {
    return {
      kind: "fail",
      error: `agent: prompt reference "${typeof step.params.prompt === "string" ? step.params.prompt : step.params.prompt.from}" resolved to nothing`,
      retryable: true,
    };
  }
  const input = resolveAgentInput(step, context);
  if (!input) {
    return {
      kind: "fail",
      error: `agent: inputFrom "${step.params.inputFrom}" did not resolve to an object`,
      retryable: true,
    };
  }
  const attempt =
    step.params.retryAfterFailure === true && context.agentAttempt !== null
      ? context.agentAttempt + 1
      : 0;
  const childRunId = agentStepChildRunId(context.orgId, context.runId, step.id, attempt);
  const persistedRunTrace = readRunTrace(context.facts);
  const runContext =
    persistedRunTrace?.context ??
    createTraceContext({ runId: context.runId, rootRunId: context.runId });
  const stepTrace = createChildSpanContext(runContext);
  const childTrace = createChildRunContext(stepTrace, childRunId);
  const spanRef = agentSpanRef(context, stepTrace);
  const deadlineAt = step.params.timeout
    ? new Date(context.now.getTime() + durationToMs(step.params.timeout)).toISOString()
    : undefined;

  let child: AgentStepChild;
  try {
    child = await context.agentStep.start({
      orgId: context.orgId,
      parentRunId: context.runId,
      stepId: step.id,
      childRunId,
      attempt,
      agentType: step.params.agentType,
      prompt,
      input,
      actorPermissions: context.actorPermissions,
      trace: childTrace,
    });
  } catch (cause) {
    await endAgentSpan(context, spanRef, { status: "error", error: messageOf(cause) });
    return agentPreChildFailure(cause);
  }

  if (child.status === "missing") {
    await endAgentSpan(context, spanRef, {
      status: "error",
      error: `agent_failed: agent child ${childRunId} could not be created`,
    });
    return {
      kind: "fail",
      error: `agent_failed: agent child ${childRunId} could not be created`,
      details: { code: "agent_failed", runId: childRunId },
      retryable: true,
    };
  }
  if (isTerminalAgentChildStatus(child.status)) {
    const finishedAt = child.outcome?.finishedAt
      ? new Date(child.outcome.finishedAt)
      : child.updatedAt
        ? new Date(child.updatedAt)
        : null;
    if (
      deadlineAt &&
      ((finishedAt !== null && finishedAt.getTime() > new Date(deadlineAt).getTime()) ||
        (finishedAt === null && context.now.getTime() >= new Date(deadlineAt).getTime()))
    ) {
      return timeoutAgentChild(
        step,
        context,
        {
          childRunId,
          agentType: step.params.agentType,
          attempt,
          trace: stepTrace,
          ...(spanRef ? { spanRef } : {}),
          ...(deadlineAt ? { deadlineAt } : {}),
        },
        child,
        spanRef,
      );
    }
    const finished = await finishAgentChild(step, context, child, spanRef, attempt);
    return !persistedRunTrace && finished.kind === "next"
      ? {
          ...finished,
          facts: { ...(finished.facts ?? {}), [RUN_TRACE_FACT]: { context: runContext } },
        }
      : finished;
  }

  const link: AgentLink = {
    childRunId,
    agentType: step.params.agentType,
    attempt,
    trace: stepTrace,
    ...(spanRef ? { spanRef } : {}),
    ...(deadlineAt ? { deadlineAt } : {}),
  };
  const park = agentLinkForPark(link);
  return persistedRunTrace
    ? park
    : park.kind === "park"
      ? { ...park, facts: { [RUN_TRACE_FACT]: { context: runContext } } }
      : park;
}

/**
 * `foreach`: a bounded list, linear nested steps, parking **allowed** (RFC-004 §7 closed the v1 gap).
 *
 * The loop runs inside one step, so a nested `wait` cannot park the enclosing step's successor — it parks the run on
 * the enclosing step and records where the loop was (the per-item cursor in `facts`). A resume re-enters this function
 * with the cursor and continues at the same item and nested step, which is why an interrupted loop produces exactly the
 * same facts as an uninterrupted one. The item is bound in facts as `item` (or `as`), `index` is always available, and
 * each item's nested step outputs are collected under the foreach step's fact as an array.
 */
async function executeForeach(step: StepOf<"foreach">, context: StepContext): Promise<StepResult> {
  const items = resolvePathValue({ input: context.input, facts: context.facts }, step.params.over);
  if (!Array.isArray(items)) {
    return {
      kind: "fail",
      error: `foreach: "${step.params.over}" did not resolve to a list`,
    };
  }
  const max = step.params.max ?? WORKFLOW_LIMITS.maxForeachItems;
  if (items.length > max) {
    return { kind: "fail", error: `foreach: ${items.length} items exceeds max ${max}` };
  }

  const binding = step.params.as ?? "item";
  const nested = step.params.steps;
  // A cursor is present only when an earlier advance parked inside this loop. An unreadable one fails rather than
  // restarting: re-running item 0 would repeat effects that may already have happened.
  const read = readCursor(context.facts, step.id);
  if (read.state === "corrupt") {
    return {
      kind: "fail",
      error: `foreach: the saved cursor for "${step.id}" is unreadable (${JSON.stringify(read.raw)}); refusing to restart the loop`,
    };
  }
  const cursor = read.state === "ok" ? read.cursor : null;
  // The list identity is `total` + fingerprint, not the item index: a rebuilt list of the same length with different
  // items would otherwise resume into the wrong item, and a shorter one would skip the tail silently.
  const listFingerprint = fingerprintOf(items);
  if (cursor && (cursor.total !== items.length || cursor.fingerprint !== listFingerprint)) {
    return {
      kind: "fail",
      error: `foreach: the list changed under the run (${cursor.total} items ${cursor.fingerprint} → ${items.length} items ${listFingerprint})`,
    };
  }
  // The nested-sequence bound the cursor reader cannot check (it does not know the step's shape).
  if (cursor && cursor.next > nested.length) {
    return {
      kind: "fail",
      error: `foreach: the saved cursor points at nested step ${cursor.next} of ${nested.length}; refusing to skip the rest of the item`,
    };
  }

  const baseFacts = publicRunFacts(context.facts);
  const results: Record<string, unknown>[] = cursor ? [...cursor.results] : [];
  const startIndex = cursor?.index ?? 0;

  for (let index = startIndex; index < items.length; index += 1) {
    const inProgress = cursor !== null && index === cursor.index;
    let iterationFacts: Record<string, unknown> = inProgress
      ? { ...cursor.iterationFacts }
      : { ...baseFacts, [binding]: items[index], index };
    const collected: Record<string, unknown> = inProgress ? { ...cursor.collected } : {};

    for (
      let nestedIndex = inProgress ? cursor.next : 0;
      nestedIndex < nested.length;
      nestedIndex += 1
    ) {
      const nestedStep = nested[nestedIndex];
      if (!nestedStep) continue;
      const attempts = nestedStep.retry?.attempts ?? 1;
      const runNested = () =>
        executeStep(nestedStep, {
          ...context,
          facts: iterationFacts,
          iteration: String(index),
          followingStepId: null,
        });

      let outcome = await runNested();
      let used = 1;
      while (outcome.kind === "fail" && used < attempts) {
        used += 1;
        outcome = await runNested();
      }
      if (outcome.kind === "fail") {
        return { kind: "fail", error: `foreach item ${index}: ${outcome.error}` };
      }
      if (outcome.kind === "park") {
        // Park the run on the loop and remember exactly where it stopped. `next` names the nested step to run when the
        // deadline fires, so the wait itself is never re-executed (the same rule as a top-level `wait`).
        return {
          kind: "park",
          nextStepAt: outcome.nextStepAt,
          awaitedEvent: null,
          nextStepId: null,
          holdStep: true,
          cursor: {
            index,
            next: nestedIndex + 1,
            results,
            iterationFacts,
            collected,
            total: items.length,
            fingerprint: listFingerprint,
          },
        };
      }
      if (outcome.kind !== "next") {
        return {
          kind: "fail",
          error: `foreach item ${index}: a nested step tried to ${outcome.kind}; the nested tier cannot finish a run`,
        };
      }
      iterationFacts = { ...iterationFacts, ...(outcome.facts ?? {}) };
      Object.assign(collected, outcome.facts ?? {});
    }

    results.push({ index, item: items[index], facts: collected });
  }

  return {
    kind: "next",
    next: nextAfter(step, context),
    facts: { [step.id]: results },
    details: { items: items.length },
  };
}

function executeSwitch(step: StepOf<"switch">, context: StepContext): StepResult {
  const scope = { ...context.input, ...context.facts };
  for (const branch of step.params) {
    if (branch.when === undefined || matchesCondition(branch.when, scope)) {
      const target = branch.goto;
      return {
        kind: "next",
        next: target === END_TARGET ? null : target,
        // Recorded on the step_completed event: the run shows the facts and the branch taken.
        details: { branch: branch.when ?? "default" },
      };
    }
  }
  // The validator requires a default, so reaching this means a hand-written definition slipped in.
  return { kind: "fail", error: "switch: no case matched and no default" };
}

function nextAfter(step: WorkflowStep, context: StepContext): string | null {
  return step.next ?? context.followingStepId;
}

/* -------------------------------------------------------------------------------------------------
 * Conditions
 * ---------------------------------------------------------------------------------------------- */

type ConditionValue =
  | string
  | number
  | boolean
  | (string | number | boolean)[]
  | Record<string, unknown>;

/** Every entry must hold; a missing path makes its entry false unless the operator is `exists`. */
export function matchesCondition(
  condition: Record<string, ConditionValue>,
  scope: Record<string, unknown>,
): boolean {
  return Object.entries(condition).every(([path, expected]) =>
    matchesValue(resolvePath(scope, path), expected),
  );
}

function matchesValue(actual: unknown, expected: ConditionValue): boolean {
  if (Array.isArray(expected)) {
    return expected.some((candidate) => equalValue(actual, candidate));
  }
  if (isOperator(expected)) {
    return matchesOperator(actual, expected);
  }
  return equalValue(actual, expected);
}

function isOperator(value: ConditionValue): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  return Object.keys(value).some((key) =>
    ["equals", "notEquals", "in", "exists", "gt", "gte", "lt", "lte"].includes(key),
  );
}

function matchesOperator(actual: unknown, operator: Record<string, unknown>): boolean {
  if ("exists" in operator) {
    const shouldExist = operator.exists === true;
    if (shouldExist !== (actual !== undefined)) return false;
  }
  if ("equals" in operator && !equalValue(actual, operator.equals)) return false;
  if ("notEquals" in operator && equalValue(actual, operator.notEquals)) return false;
  if (Array.isArray(operator.in)) {
    if (!operator.in.some((candidate) => equalValue(actual, candidate))) return false;
  }
  if (typeof actual === "number") {
    if (typeof operator.gt === "number" && !(actual > operator.gt)) return false;
    if (typeof operator.gte === "number" && !(actual >= operator.gte)) return false;
    if (typeof operator.lt === "number" && !(actual < operator.lt)) return false;
    if (typeof operator.lte === "number" && !(actual <= operator.lte)) return false;
  } else if (["gt", "gte", "lt", "lte"].some((key) => key in operator)) {
    return false;
  }
  return true;
}

function resolvePath(scope: Record<string, unknown>, path: string): unknown {
  let current: unknown = scope;
  for (const segment of path.split(".")) {
    if (typeof current !== "object" || current === null) return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

/** Public form of the path lookup: event intake and the `await` correlation use the same rule. */
export function resolvePathValue(scope: Record<string, unknown>, path: string): unknown {
  return resolvePath(scope, path);
}

function equalValue(actual: unknown, expected: unknown): boolean {
  if (actual === expected) return true;
  if (typeof actual === "object" && actual !== null && typeof expected === "object") {
    try {
      return JSON.stringify(actual) === JSON.stringify(expected);
    } catch (cause) {
      noteSwallowed("workflows.runner", cause);
      return false;
    }
  }
  return false;
}

function firstString(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

function toStringVariables(
  variables: Record<string, string | number | boolean> | undefined,
): Record<string, string> | null {
  if (!variables) return null;
  return Object.fromEntries(Object.entries(variables).map(([key, value]) => [key, String(value)]));
}

/**
 * The message a failed step reports.
 *
 * `JSONata`'s `$error(message)` throws a **plain object** carrying `{ message, code }` — not an `Error` — so
 * `String(cause)` rendered every rejection as `[object Object]`. A run's `error` is the operator's only explanation of
 * a failed step (and the RFC-006 translator's rejection step produces exactly this shape), so a thrown value's own
 * `message` is read before falling back to its string form. `cause` chains are not consulted: `transform` wraps the
 * value it caught, and a nested message would name the wrong step.
 */
function messageOf(cause: unknown): string {
  if (cause instanceof Error) return cause.message;
  if (typeof cause === "object" && cause !== null) {
    const message = (cause as { message?: unknown }).message;
    if (typeof message === "string" && message.trim().length > 0) return message;
  }
  return String(cause);
}
