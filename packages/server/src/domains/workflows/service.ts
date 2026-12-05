import type { PermissionName } from "@noname/auth";
import { ConflictError, NotFoundError, ValidationError } from "../../kernel/errors/domain-error";
import { validateWorkflowDocument, type WorkflowDriver, type WorkflowIssue } from "./document";
import type {
  ExportExpiryHandler,
  ExportHandler,
  SubWorkflowRequest,
  SubWorkflowResult,
  WorkflowDefinitionRow,
  WorkflowRunEventRow,
  WorkflowRunnerPorts,
  WorkflowRunRow,
  WorkflowRunStatus,
  WorkflowRunStore,
  WorkflowRunSummary,
} from "./ports";
import { advance, publicRunFacts } from "./runner";

/**
 * WORKFLOW P1 — the service around `advance()`.
 *
 * Three rules shape it:
 *
 * 1. **A run pins a published version.** `startRun` resolves the latest published definition and copies
 *    its version onto the run; a later publish cannot change a run in flight.
 * 2. **Publishing validates with the same function the route exposes.** There is no second gate.
 * 3. **A run is started by creating it, then advancing it.** The create is what makes it durable; the
 *    advance is what makes it useful.
 */

export type WorkflowOperation<T> =
  | { ok: true; value: T }
  | { ok: false; status: number; error: string; issues?: WorkflowIssue[] };

export interface WorkflowRunView {
  run: WorkflowRunRow;
  events: WorkflowRunEventRow[];
}

export interface StartRunInput {
  name: string;
  input?: Record<string, unknown>;
  driver?: WorkflowDriver;
}

export interface WorkflowService {
  createDraft(
    orgId: string,
    actorId: string,
    document: unknown,
  ): Promise<WorkflowOperation<WorkflowDefinitionRow>>;
  publish(
    orgId: string,
    actorId: string,
    definitionId: string,
  ): Promise<WorkflowOperation<WorkflowDefinitionRow>>;
  listDefinitions(orgId: string): Promise<WorkflowDefinitionRow[]>;
  /** Operator run list (the A2 history half): a summary projection, newest first. */
  listRuns(
    orgId: string,
    filter: { name?: string; status?: WorkflowRunStatus; limit: number; offset: number },
  ): Promise<{ runs: WorkflowRunSummary[]; total: number }>;
  startRun(
    orgId: string,
    actorId: string,
    input: StartRunInput,
    /**
     * The actor's permissions, recorded on the run so a later `export` step can be authorised (SRV-DO-05). Required: a run started
     * without them can never export, so forgetting one is a caller bug rather than a silent default.
     */
    actorPermissions: readonly PermissionName[],
  ): Promise<WorkflowOperation<WorkflowRunView>>;
  getRun(orgId: string, runId: string): Promise<WorkflowRunView | null>;
  resumeRun(orgId: string, runId: string): Promise<WorkflowOperation<WorkflowRunView>>;
  resumeDue(limit?: number, concurrency?: number): Promise<{ resumed: number; failed: number }>;
  /** Resolve every waiting run parked on this event (event intake; bounded per call). */
  deliverEvent(
    orgId: string,
    event: string,
    payload: unknown,
    correlationKey?: string | null,
    limit?: number,
  ): Promise<{ delivered: number; failed: number }>;
  /** Delete terminal runs (and their timeline) older than `olderThanDays`. Bounded per call. */
  purgeHistory(
    olderThanDays?: number,
    limit?: number,
  ): Promise<{ runs: number; events: number; cutoff: string }>;
  /** Waiting-run backlog: waiting count, due count, and the oldest deadline. */
  backlog(): Promise<{ waiting: number; due: number; oldestWaitingAt: Date | null }>;
  cancelRun(
    orgId: string,
    actorId: string,
    runId: string,
  ): Promise<WorkflowOperation<WorkflowRunView>>;
}

export interface WorkflowServiceDeps {
  store: WorkflowRunStore;
  ports: WorkflowRunnerPorts;
  now?: () => Date;
  /** Injected by composition: the reports domain's export + link. Absent means the step refuses. */
  export?: ExportHandler;
  /** Injected by composition: the reports withdrawal seam a gate skip calls (REPORTS-001 §8 rule 3). */
  exportExpiry?: ExportExpiryHandler;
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
 * What a retried `workflow` step should do with a child it may already have.
 *
 * Reuse a finished one (a parent crash after the child completed must not start a second child); refuse to
 * duplicate one that is still running; create a fresh child after a failure, because a failed child is a
 * deliberate retry rather than an idempotency violation.
 */
export function decideChildRun(
  existing: WorkflowRunRow | null,
): { kind: "create" } | { kind: "reuse"; run: WorkflowRunRow } | { kind: "refuse" } {
  if (!existing) return { kind: "create" };
  if (existing.status === "done") return { kind: "reuse", run: existing };
  if (existing.status === "running") return { kind: "refuse" };
  return { kind: "create" };
}

export function createWorkflowService(deps: WorkflowServiceDeps): WorkflowService {
  const now = () => deps.now?.() ?? new Date();

  async function runView(orgId: string, run: WorkflowRunRow): Promise<WorkflowRunView> {
    return {
      // The cursor and any future runner bookkeeping is not part of what the run *recorded*; `GET /runs/:id` shows facts,
      // not the engine's state. The timeline already explains a park (`parked.foreach`).
      run: { ...run, facts: publicRunFacts(run.facts) },
      events: await deps.store.listEvents(orgId, run.id),
    };
  }

  /**
   * A `workflow` step calls this: resolve the callee's latest **published** version, pin it onto a
   * child run linked to the parent, and advance it inline. v1 refuses a callee that parks — a parent
   * waiting on a child is a run-state design, and a half-built one would strand runs.
   */
  async function runSubWorkflow(request: SubWorkflowRequest): Promise<SubWorkflowResult> {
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

    const callee = await deps.store.findPublishedByName(request.orgId, request.name);
    if (!callee) throw new NotFoundError("Published workflow", request.name);

    // The inline driver excludes parking steps, which is exactly the v1 restriction.
    const validated = validateWorkflowDocument(callee.document, { driver: "inline" });
    if (!validated.valid) {
      const first = validated.issues[0];
      throw new ValidationError(
        "workflow",
        `"${request.name}" cannot run as a sub-workflow: ${first?.message ?? "invalid definition"}`,
      );
    }
    const first = validated.document.steps[0];
    if (!first) throw new ValidationError("workflow", `"${request.name}" has no steps`);

    // A child run has no request of its own: it inherits the parent run's recorded permissions (SRV-DO-05).
    const parentRun = await deps.store.getRun(request.orgId, request.parentRunId);

    const existing = await deps.store.findChildRun(
      request.orgId,
      request.parentRunId,
      request.parentStepId,
    );
    const decision = decideChildRun(existing);
    if (decision.kind === "reuse") {
      return { runId: decision.run.id, status: "done", facts: decision.run.facts };
    }
    if (decision.kind === "refuse") {
      throw new ConflictError(
        `sub-workflow step ${request.parentStepId} already has a running child run`,
      );
    }

    const child = await deps.store.createRun({
      orgId: request.orgId,
      definitionId: callee.id,
      name: callee.name,
      version: callee.version,
      driver: "inline",
      currentStep: first.id,
      input: request.input,
      parentRunId: request.parentRunId,
      parentStepId: request.parentStepId,
      actorPermissions: parentRun?.actorPermissions ?? [],
    });
    const view = await advanceAndView(request.orgId, child);
    return {
      runId: child.id,
      status: view.run.status,
      facts: view.run.facts,
      ...(view.run.error ? { error: view.run.error } : {}),
    };
  }

  async function advanceAndView(
    orgId: string,
    run: WorkflowRunRow,
    resume?: { reason: "deadline" | "event"; payload?: unknown },
    signal?: AbortSignal,
  ): Promise<WorkflowRunView> {
    const definition = await deps.store.getDefinition(orgId, run.definitionId);
    if (!definition) {
      const failed: WorkflowRunRow = {
        ...run,
        status: "failed",
        error: "pinned definition is missing",
        finishedAt: now(),
      };
      await deps.store.saveRun(failed);
      return runView(orgId, failed);
    }
    const advanced = await advance(run, definition, {
      store: deps.store,
      ports: deps.ports,
      now,
      subWorkflow: runSubWorkflow,
      ...(deps.export ? { export: deps.export } : {}),
      ...(deps.exportExpiry ? { exportExpiry: deps.exportExpiry } : {}),
      ...(resume ? { resume } : {}),
      ...(signal ? { signal } : {}),
    });
    return runView(orgId, advanced);
  }

  return {
    async createDraft(orgId, actorId, document) {
      const validated = validateWorkflowDocument(document, { driver: "durable" });
      if (!validated.valid) {
        return {
          ok: false,
          status: 422,
          error: "Workflow document is not publishable",
          issues: validated.issues,
        };
      }
      const name = validated.document.name;
      const version = await deps.store.nextVersion(orgId, name);
      const created = await deps.store.createDefinition({
        orgId,
        name,
        version,
        document: validated.document,
        createdBy: actorId,
      });
      return { ok: true, value: created };
    },

    async publish(orgId, _actorId, definitionId) {
      const definition = await deps.store.getDefinition(orgId, definitionId);
      if (!definition) return { ok: false, status: 404, error: "Workflow definition not found" };
      if (definition.status !== "draft") {
        return { ok: false, status: 409, error: `Definition is ${definition.status}` };
      }
      // Re-validate the pinned document: this is the same gate as `POST /validate`, not a second one.
      const validated = validateWorkflowDocument(definition.document, { driver: "durable" });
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
        return { ok: false, status: 409, error: "Definition was published concurrently" };
      }
      return { ok: true, value: published };
    },

    listDefinitions(orgId) {
      return deps.store.listDefinitions(orgId);
    },

    listRuns(orgId, filter) {
      return deps.store.listRuns(orgId, filter);
    },

    async startRun(orgId, _actorId, input, actorPermissions) {
      const definition = await deps.store.findPublishedByName(orgId, input.name);
      if (!definition) {
        return { ok: false, status: 404, error: `No published workflow named "${input.name}"` };
      }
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
      if (!first) {
        return { ok: false, status: 422, error: "Workflow has no steps" };
      }
      const run = await deps.store.createRun({
        orgId,
        actorPermissions,
        definitionId: definition.id,
        name: definition.name,
        version: definition.version,
        driver,
        currentStep: first.id,
        input: input.input ?? {},
      });
      return { ok: true, value: await advanceAndView(orgId, run) };
    },

    getRun(orgId, runId) {
      return (async () => {
        const run = await deps.store.getRun(orgId, runId);
        return run ? runView(orgId, run) : null;
      })();
    },

    async resumeRun(orgId, runId) {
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
      return { ok: true, value: await advanceAndView(orgId, run, { reason: "deadline" }) };
    },

    /**
     * Drain due runs until the batch or `limit` is exhausted. Each batch is **claimed atomically**
     * (`FOR UPDATE SKIP LOCKED`), so this function can run on N workers and they will take disjoint
     * runs — which is what makes "add more workers" a real scaling answer.
     */
    async resumeDue(limit = WORKFLOW_SWEEP_LIMIT, concurrency = SWEEP_CONCURRENCY) {
      await deps.store.reclaimExpiredLeases(now());
      let resumed = 0;
      let failed = 0;
      let processed = 0;

      while (processed < limit) {
        const batch = await deps.store.claimDueRuns(
          now(),
          Math.min(SWEEP_BATCH, limit - processed),
          RUN_LEASE_MS,
        );
        if (batch.length === 0) break;
        processed += batch.length;

        const outcomes = await mapWithConcurrency(batch, concurrency, async (run) => {
          // Per-run isolation: one bad definition must not stop the sweep.
          try {
            const view = await withTimeout(
              (signal) => advanceAndView(run.orgId, run, { reason: "deadline" }, signal),
              SWEEP_ITEM_TIMEOUT_MS,
            );
            if (view === "timeout") {
              // The lease is left in place; when it expires, reclaim + another tick retries the run.
              console.error(`[workflows] advance timed out for run ${run.id}`);
              return "failed";
            }
            return view.run.status === "failed" ? "failed" : "resumed";
          } catch (cause) {
            console.error(`[workflows] resume failed for run ${run.id}: ${String(cause)}`);
            return "failed";
          }
        });
        for (const outcome of outcomes) {
          if (outcome === "failed") failed += 1;
          else resumed += 1;
        }
      }
      return { resumed, failed };
    },

    async deliverEvent(orgId, event, payload, correlationKey = null, limit = 50) {
      // A keyed wait is never resolved by an unkeyed event, and vice versa: that is the difference
      // between "this customer paid" and "someone paid".
      const waiting = await deps.store.listWaitingForEvent(orgId, event, correlationKey, limit);
      let delivered = 0;
      let failed = 0;
      for (const candidate of waiting) {
        const run = await deps.store.claimRun(orgId, candidate.id, now(), RUN_LEASE_MS);
        if (!run) continue; // another worker took it first
        try {
          const view = await advanceAndView(orgId, run, { reason: "event", payload });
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

    async backlog() {
      return deps.store.backlog(now());
    },

    async cancelRun(orgId, _actorId, runId) {
      // One conditional UPDATE: the run is cancelled only if it is still non-terminal, so a cancel racing
      // an advance cannot read an old row and then overwrite the advance (its save is dropped by the
      // terminal-status guard, and this statement is the authority on the outcome).
      const cancelled = await deps.store.cancelRun(orgId, runId, now());
      if (!cancelled) {
        const existing = await deps.store.getRun(orgId, runId);
        if (!existing) return { ok: false, status: 404, error: "Workflow run not found" };
        return { ok: false, status: 409, error: `Run is ${existing.status}` };
      }
      await deps.store.appendEvent(cancelled.id, {
        type: "cancelled",
        stepId: cancelled.currentStep,
        payload: { stepCount: cancelled.stepCount },
      });
      return { ok: true, value: await runView(orgId, cancelled) };
    },
  };
}

/** A run may be resumed by an awaited event only when it is waiting for that exact name. */
export function awaitsEvent(run: WorkflowRunRow, event: string): boolean {
  return run.status === "waiting" && run.awaitedEvent?.event === event;
}
