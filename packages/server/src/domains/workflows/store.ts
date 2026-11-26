import { and, asc, desc, eq, lte, sql } from "drizzle-orm";
import type { Database } from "../../drizzle";
import type { WorkflowDocument } from "./document";
import type {
  CreateDefinitionInput,
  CreateRunInput,
  WorkflowDefinitionRow,
  WorkflowRunEventRow,
  WorkflowRunRow,
  WorkflowRunStatus,
  WorkflowRunStore,
} from "./ports";
import { workflowDefinitions, workflowRunEvents, workflowRuns } from "./schema";

/**
 * Postgres adapter for the run record (RFC-WORKFLOW-002 §2).
 *
 * The only non-obvious choices:
 *
 * - `saveRun` updates **only** the mutable columns and never resurrects a terminal run: a late writer
 *   cannot move `done` back to `running`, which is what keeps the timeline append-only in practice.
 * - `appendEvent` assigns `seq` inside a subquery so two writers cannot pick the same number; the
 *   unique index on `(run_id, seq)` then makes a collision a failed insert, not a silent overwrite.
 */
export function createWorkflowPostgresStore(db: Database): WorkflowRunStore {
  return {
    async nextVersion(orgId, name) {
      const [row] = await db
        .select({ version: workflowDefinitions.version })
        .from(workflowDefinitions)
        .where(and(eq(workflowDefinitions.orgId, orgId), eq(workflowDefinitions.name, name)))
        .orderBy(desc(workflowDefinitions.version))
        .limit(1);
      return (row?.version ?? 0) + 1;
    },

    async createDefinition(input: CreateDefinitionInput) {
      const [row] = await db
        .insert(workflowDefinitions)
        .values({
          orgId: input.orgId,
          name: input.name,
          version: input.version,
          status: "draft",
          document: input.document,
          createdBy: input.createdBy,
        })
        .returning();
      if (!row) throw new Error("workflow definition insert returned no row");
      return toDefinition(row);
    },

    async getDefinition(orgId, id) {
      const [row] = await db
        .select()
        .from(workflowDefinitions)
        .where(and(eq(workflowDefinitions.orgId, orgId), eq(workflowDefinitions.id, id)))
        .limit(1);
      return row ? toDefinition(row) : null;
    },

    async listDefinitions(orgId) {
      const rows = await db
        .select()
        .from(workflowDefinitions)
        .where(eq(workflowDefinitions.orgId, orgId))
        .orderBy(desc(workflowDefinitions.createdAt));
      return rows.map(toDefinition);
    },

    async markPublished(orgId, id, at) {
      const [row] = await db
        .update(workflowDefinitions)
        .set({ status: "published", publishedAt: at })
        .where(
          and(
            eq(workflowDefinitions.orgId, orgId),
            eq(workflowDefinitions.id, id),
            eq(workflowDefinitions.status, "draft"),
          ),
        )
        .returning();
      return row ? toDefinition(row) : null;
    },

    async findPublishedByName(orgId, name) {
      const [row] = await db
        .select()
        .from(workflowDefinitions)
        .where(
          and(
            eq(workflowDefinitions.orgId, orgId),
            eq(workflowDefinitions.name, name),
            eq(workflowDefinitions.status, "published"),
          ),
        )
        .orderBy(desc(workflowDefinitions.version))
        .limit(1);
      return row ? toDefinition(row) : null;
    },

    async createRun(input: CreateRunInput) {
      const [row] = await db
        .insert(workflowRuns)
        .values({
          orgId: input.orgId,
          definitionId: input.definitionId,
          name: input.name,
          version: input.version,
          driver: input.driver,
          status: "pending",
          currentStep: input.currentStep,
          facts: {},
          input: input.input,
        })
        .returning();
      if (!row) throw new Error("workflow run insert returned no row");
      return toRun(row);
    },

    async getRun(orgId, id) {
      const [row] = await db
        .select()
        .from(workflowRuns)
        .where(and(eq(workflowRuns.orgId, orgId), eq(workflowRuns.id, id)))
        .limit(1);
      return row ? toRun(row) : null;
    },

    async saveRun(run) {
      await db
        .update(workflowRuns)
        .set({
          status: run.status,
          currentStep: run.currentStep,
          facts: run.facts,
          nextStepAt: run.nextStepAt,
          awaitedEvent: run.awaitedEvent,
          attempt: run.attempt,
          stepCount: run.stepCount,
          finishedAt: run.finishedAt,
          error: run.error,
        })
        .where(
          and(
            eq(workflowRuns.id, run.id),
            // A terminal run is immutable: a late writer cannot revive it.
            sql`${workflowRuns.status} not in ('done', 'failed', 'cancelled')`,
          ),
        );
    },

    async listDueRuns(now, limit) {
      const rows = await db
        .select()
        .from(workflowRuns)
        .where(and(eq(workflowRuns.status, "waiting"), lte(workflowRuns.nextStepAt, now)))
        .orderBy(asc(workflowRuns.nextStepAt))
        .limit(limit);
      return rows.map(toRun);
    },

    async listWaitingForEvent(orgId, event, limit) {
      const rows = await db
        .select()
        .from(workflowRuns)
        .where(
          and(
            eq(workflowRuns.orgId, orgId),
            eq(workflowRuns.status, "waiting"),
            sql`${workflowRuns.awaitedEvent}->>'event' = ${event}`,
          ),
        )
        .orderBy(asc(workflowRuns.nextStepAt))
        .limit(limit);
      return rows.map(toRun);
    },

    async appendEvent(runId, event) {
      await db.insert(workflowRunEvents).values({
        runId,
        seq: sql`(select coalesce(max(${workflowRunEvents.seq}), 0) + 1 from ${workflowRunEvents} where ${workflowRunEvents.runId} = ${runId})`,
        stepId: event.stepId,
        type: event.type,
        payload: event.payload,
      });
    },

    async listEvents(orgId, runId) {
      const [run] = await db
        .select({ id: workflowRuns.id })
        .from(workflowRuns)
        .where(and(eq(workflowRuns.orgId, orgId), eq(workflowRuns.id, runId)))
        .limit(1);
      if (!run) return [];
      const rows = await db
        .select()
        .from(workflowRunEvents)
        .where(eq(workflowRunEvents.runId, runId))
        .orderBy(asc(workflowRunEvents.seq));
      return rows.map(toEvent);
    },
  };
}

type DefinitionRow = typeof workflowDefinitions.$inferSelect;
type RunRow = typeof workflowRuns.$inferSelect;
type EventRow = typeof workflowRunEvents.$inferSelect;

function toDefinition(row: DefinitionRow): WorkflowDefinitionRow {
  return {
    id: row.id,
    orgId: row.orgId,
    name: row.name,
    version: row.version,
    status: row.status as WorkflowDefinitionRow["status"],
    document: row.document as WorkflowDocument,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    publishedAt: row.publishedAt,
  };
}

function toRun(row: RunRow): WorkflowRunRow {
  return {
    id: row.id,
    orgId: row.orgId,
    definitionId: row.definitionId,
    name: row.name,
    version: row.version,
    driver: row.driver as WorkflowRunRow["driver"],
    status: row.status as WorkflowRunStatus,
    currentStep: row.currentStep,
    facts: (row.facts ?? {}) as Record<string, unknown>,
    input: (row.input ?? {}) as Record<string, unknown>,
    nextStepAt: row.nextStepAt,
    awaitedEvent: (row.awaitedEvent ?? null) as WorkflowRunRow["awaitedEvent"],
    attempt: row.attempt,
    stepCount: row.stepCount,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    error: row.error,
  };
}

function toEvent(row: EventRow): WorkflowRunEventRow {
  return {
    id: row.id,
    runId: row.runId,
    seq: row.seq,
    stepId: row.stepId,
    type: row.type as WorkflowRunEventRow["type"],
    payload: (row.payload ?? {}) as Record<string, unknown>,
    createdAt: row.createdAt,
  };
}
