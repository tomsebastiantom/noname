import type { PermissionKey } from "@noname/auth";
import { DEFAULT_RETRY_POLICY, retryDelayMs } from "@noname/retry";
import { DomainError } from "../../kernel/errors/domain-error";
import { noteSwallowed } from "../../platform/swallowed";
import {
  durationToMs,
  END_TARGET,
  WORKFLOW_LIMITS,
  type WorkflowStep,
  type WorkflowStepType,
} from "./document";
import { compileTransformExpression } from "./expressions";
import type {
  AwaitedEvent,
  ExportHandler,
  SubWorkflowHandler,
  WorkflowDefinitionRow,
  WorkflowRunEventType,
  WorkflowRunnerPorts,
  WorkflowRunRow,
  WorkflowRunStore,
} from "./ports";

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
  /** Set by the service: how an `export` step creates a report and mints its link. */
  export?: ExportHandler;
  /**
   * Cooperative cancellation (SRV-EX-04): a timed-out advance must stop calling effects, not merely stop being awaited. Checked at every step boundary, so a
   * cancelled run stops between steps instead of mid-write.
   */
  signal?: AbortSignal;
  /**
   * Why a parked run is advancing. `event` completes the `await` with an external fact and follows its
   * normal continuation; `deadline` (the default, and what a manual resume means) takes `onTimeout`.
   */
  resume?: { reason: "deadline" | "event"; payload?: unknown };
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
  const merged = { ...rest, ...(extra ?? {}) };
  if (Object.keys(carried).length > 0) merged[stepId] = carried;
  return merged;
}

type StepResult =
  | {
      kind: "next";
      next: string | null;
      facts?: Record<string, unknown>;
      /** Extra fields recorded on the `step_completed` event (e.g. the branch taken). */
      details?: Record<string, unknown>;
      event?: { type: WorkflowRunEventType; payload: Record<string, unknown> };
    }
  | {
      kind: "park";
      nextStepAt: Date;
      awaitedEvent: AwaitedEvent | null;
      /** The step the run continues with once the deadline fires — a wait completes by elapsing. */
      nextStepId: string | null;
      /** `await` keeps `current_step` on itself: the resume must know which step it is completing. */
      holdStep?: boolean;
    }
  | { kind: "finish"; reason?: string }
  | { kind: "fail"; error: string };

interface StepContext {
  orgId: string;
  runId: string;
  attempt: number;
  /** Steps completed so far — the stable half of the send idempotency key (see executeSend). */
  stepCount: number;
  /** The run actor's permissions, recorded at start so an export step can be authorised after a restart. */
  actorPermissions: readonly PermissionKey[];
  /** Set inside a `foreach`: the item index, so two sends in one loop cannot share an idempotency key. */
  iteration?: string;
  input: Record<string, unknown>;
  facts: Record<string, unknown>;
  ports: WorkflowRunnerPorts;
  now: Date;
  followingStepId: string | null;
  subWorkflow?: SubWorkflowHandler;
  export?: ExportHandler;
}

export async function advance(
  run: WorkflowRunRow,
  definition: WorkflowDefinitionRow,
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
  const resumeReason: "deadline" | "event" | null = awaited
    ? (deps.resume?.reason ?? "deadline")
    : null;

  const started = run.status === "pending" || run.status === "waiting";
  run = {
    ...run,
    status: "running",
    attempt: run.attempt + 1,
    nextStepAt: null,
    awaitedEvent: null,
  };
  await deps.store.saveRun(run);
  await deps.store.appendEvent(run.id, {
    type: started && run.attempt === 1 ? "run_started" : "resumed",
    stepId: run.currentStep,
    payload: { attempt: run.attempt, driver: run.driver },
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
      ...(deps.export ? { export: deps.export } : {}),
    };

    // A failed step with attempts left parks until `nextStepAt` rather than retrying inside this tick: the due-run sweep already exists for `park`,
    // and retrying without a delay both hammers a downstream that is down and holds the worker. The count persists in `facts[step.id].retries` so the
    // resume knows which attempt it is; `catch` still routes an exhausted step instead of failing the run.
    const maxAttempts = step.retry?.attempts ?? 1;
    const retryPolicy = { ...DEFAULT_RETRY_POLICY, attempts: maxAttempts };
    const priorRetries = Number(
      (run.facts[step.id] as { retries?: number } | undefined)?.retries ?? 0,
    );
    const attempts = priorRetries + 1;
    const result = await executeStep(step, stepContext);

    if (result.kind === "fail" && attempts < maxAttempts && maxAttempts > 1) {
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
          [step.id]: { ...(run.facts[step.id] as object | undefined), retries: attempts },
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
        facts: { ...run.facts, [step.id]: { error: result.error } },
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
        await deps.store.saveRun(done);
        return done;
      }
      current = target;
      continue;
    }

    if (result.kind === "fail") return fail(run, deps, result.error);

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
      await deps.store.saveRun(done);
      return done;
    }

    if (result.kind === "park") {
      const waiting: WorkflowRunRow = {
        ...run,
        status: "waiting",
        // A `wait` completes by elapsing, so the run continues at the following step; an `await`
        // stays on itself until an event or its deadline resolves the park.
        currentStep: result.holdStep ? step.id : result.nextStepId,
        nextStepAt: result.nextStepAt,
        awaitedEvent: result.awaitedEvent,
      };
      await deps.store.appendEvent(waiting.id, {
        type: "parked",
        stepId: step.id,
        payload: {
          nextStepAt: result.nextStepAt.toISOString(),
          nextStepId: result.nextStepId,
          ...(result.awaitedEvent ? { await: result.awaitedEvent } : {}),
        },
      });
      await deps.store.saveRun(waiting);
      return waiting;
    }

    // `next`: the effect completed, so it may be recorded.
    run = {
      ...run,
      facts: clearRetryCount(run.facts, step.id, result.facts),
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
        ...(result.facts ? { facts: result.facts } : {}),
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
      await deps.store.saveRun(done);
      return done;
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
  await deps.store.saveRun(done);
  return done;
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
  await deps.store.saveRun(failed);
  return failed;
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
    try {
      const result = await context.subWorkflow({
        orgId: context.orgId,
        name: step.params.name,
        input: step.params.input ?? {},
        parentRunId: context.runId,
        parentStepId: step.id,
      });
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
      if (result.status === "waiting") {
        // Honest refusal: a parent that must wait on a child is a run-state design not in v1.
        return {
          kind: "fail",
          error: `workflow: "${step.params.name}" parks; a blocking sub-workflow is not supported yet`,
        };
      }
      return {
        kind: "fail",
        error: `workflow: "${step.params.name}" ${result.status}${result.error ? `: ${result.error}` : ""}`,
      };
    } catch (cause) {
      return { kind: "fail", error: `workflow: ${messageOf(cause)}` };
    }
  },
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
        // Failing is the safe answer: a null key would match every run waiting on this event.
        return Promise.resolve({
          kind: "fail",
          error: `await: correlationKey "${step.params.correlationKey}" resolved to nothing`,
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

  const userId = firstString(context.input.userId, context.facts.userId);
  const variables = toStringVariables(step.params.variables);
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
    });

    if (result.skipped) {
      // COMMS-005 §3: a gate skip is recorded and the run continues. It is not a failure.
      return {
        kind: "next",
        next: nextAfter(step, context),
        facts: { [step.id]: result },
        event: { type: "send_skipped", payload: { trigger: step.params.trigger, ...result } },
      };
    }
    return { kind: "next", next: nextAfter(step, context), facts: { [step.id]: result } };
  } catch (cause) {
    return { kind: "fail", error: `send: ${messageOf(cause)}` };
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

/**
 * `foreach`: a bounded list, linear nested steps, no parking (the grammar refuses waits inside).
 * The item is bound in facts as `item` (or `as`), `index` is always available, and each item's
 * nested step outputs are collected under the foreach step's fact as an array.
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
  const results: Record<string, unknown>[] = [];

  for (let index = 0; index < items.length; index += 1) {
    let iterationFacts: Record<string, unknown> = {
      ...context.facts,
      [binding]: items[index],
      index,
    };
    const collected: Record<string, unknown> = {};

    for (const nestedStep of step.params.steps) {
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
      if (outcome.kind !== "next") {
        return {
          kind: "fail",
          error: `foreach item ${index}: a nested step tried to ${outcome.kind}; only linear steps are allowed`,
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

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
