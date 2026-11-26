import {
  validateWorkflowDocument,
  WORKFLOW_LIMITS,
  type WorkflowDriver,
  type WorkflowIssue,
} from "./document";
import type {
  WorkflowDefinitionRow,
  WorkflowRunEventRow,
  WorkflowRunnerPorts,
  WorkflowRunRow,
  WorkflowRunStore,
} from "./ports";
import { advance } from "./runner";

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
  startRun(
    orgId: string,
    actorId: string,
    input: StartRunInput,
  ): Promise<WorkflowOperation<WorkflowRunView>>;
  getRun(orgId: string, runId: string): Promise<WorkflowRunView | null>;
  resumeRun(orgId: string, runId: string): Promise<WorkflowOperation<WorkflowRunView>>;
  resumeDue(limit?: number): Promise<{ resumed: number; failed: number }>;
  /** Resolve every waiting run parked on this event (event intake; bounded per call). */
  deliverEvent(
    orgId: string,
    event: string,
    payload: unknown,
    limit?: number,
  ): Promise<{ delivered: number; failed: number }>;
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
}

const TERMINAL = new Set(["done", "failed", "cancelled"]);

export function createWorkflowService(deps: WorkflowServiceDeps): WorkflowService {
  const now = () => deps.now?.() ?? new Date();

  async function runView(orgId: string, run: WorkflowRunRow): Promise<WorkflowRunView> {
    return { run, events: await deps.store.listEvents(orgId, run.id) };
  }

  async function advanceAndView(
    orgId: string,
    run: WorkflowRunRow,
    resume?: { reason: "deadline" | "event"; payload?: unknown },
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
      ...(resume ? { resume } : {}),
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

    async startRun(orgId, _actorId, input) {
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
      const run = await deps.store.getRun(orgId, runId);
      if (!run) return { ok: false, status: 404, error: "Workflow run not found" };
      if (TERMINAL.has(run.status)) {
        return { ok: false, status: 409, error: `Run is ${run.status}` };
      }
      if (run.status !== "waiting") {
        return {
          ok: false,
          status: 409,
          error: `Run is ${run.status}; only a waiting run resumes`,
        };
      }
      // A manual resume is the deadline path: it never pretends an awaited event arrived.
      return { ok: true, value: await advanceAndView(orgId, run, { reason: "deadline" }) };
    },

    async resumeDue(limit = 50) {
      const due = await deps.store.listDueRuns(now(), limit);
      let resumed = 0;
      let failed = 0;
      for (const run of due) {
        // Per-run isolation: one bad definition must not stop the sweep.
        try {
          const view = await advanceAndView(run.orgId, run, { reason: "deadline" });
          if (view.run.status === "failed") failed += 1;
          else resumed += 1;
        } catch (cause) {
          failed += 1;
          console.error(`[workflows] resume failed for run ${run.id}: ${String(cause)}`);
        }
      }
      return { resumed, failed };
    },

    async deliverEvent(orgId, event, payload, limit = 50) {
      const waiting = await deps.store.listWaitingForEvent(orgId, event, limit);
      let delivered = 0;
      let failed = 0;
      for (const run of waiting) {
        try {
          const view = await advanceAndView(run.orgId, run, { reason: "event", payload });
          if (view.run.status === "failed") failed += 1;
          else delivered += 1;
        } catch (cause) {
          failed += 1;
          console.error(`[workflows] event delivery failed for run ${run.id}: ${String(cause)}`);
        }
      }
      return { delivered, failed };
    },

    async cancelRun(orgId, _actorId, runId) {
      const run = await deps.store.getRun(orgId, runId);
      if (!run) return { ok: false, status: 404, error: "Workflow run not found" };
      if (TERMINAL.has(run.status)) {
        return { ok: false, status: 409, error: `Run is ${run.status}` };
      }
      const cancelled: WorkflowRunRow = {
        ...run,
        status: "cancelled",
        currentStep: null,
        nextStepAt: null,
        awaitedEvent: null,
        finishedAt: now(),
        // A cancelled run sends nothing further; the reason is in the timeline.
        error: run.error ?? null,
      };
      await deps.store.appendEvent(cancelled.id, {
        type: "cancelled",
        stepId: run.currentStep,
        payload: { stepCount: run.stepCount },
      });
      await deps.store.saveRun(cancelled);
      return { ok: true, value: await runView(orgId, cancelled) };
    },
  };
}

/** The limits the manifest publishes, re-exported so a caller need not import the grammar. */
export { WORKFLOW_LIMITS };

/** A run may be resumed by an awaited event only when it is waiting for that exact name. */
export function awaitsEvent(run: WorkflowRunRow, event: string): boolean {
  return run.status === "waiting" && run.awaitedEvent?.event === event;
}
