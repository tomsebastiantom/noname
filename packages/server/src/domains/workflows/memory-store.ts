import { randomUUID } from "node:crypto";
import type { WorkflowDocument } from "./document";
import type {
  CreateDefinitionInput,
  CreateRunInput,
  WorkflowDefinitionRow,
  WorkflowRunEventRow,
  WorkflowRunRow,
  WorkflowRunStore,
} from "./ports";

/**
 * In-memory store for runner/service tests. It mirrors the Postgres adapter's contract, including the
 * two behaviours the engine depends on: events get a monotonic `seq`, and a terminal run is immutable.
 */
export function createMemoryWorkflowStore(): WorkflowRunStore {
  const definitions: WorkflowDefinitionRow[] = [];
  const runs: WorkflowRunRow[] = [];
  const events: WorkflowRunEventRow[] = [];

  return {
    async nextVersion(orgId, name) {
      const versions = definitions
        .filter((entry) => entry.orgId === orgId && entry.name === name)
        .map((entry) => entry.version);
      return (versions.length > 0 ? Math.max(...versions) : 0) + 1;
    },

    async createDefinition(input: CreateDefinitionInput) {
      const row: WorkflowDefinitionRow = {
        id: randomUUID(),
        orgId: input.orgId,
        name: input.name,
        version: input.version,
        status: "draft",
        document: input.document as WorkflowDocument,
        createdBy: input.createdBy,
        createdAt: new Date(),
        publishedAt: null,
      };
      definitions.push(row);
      return row;
    },

    async getDefinition(orgId, id) {
      return definitions.find((entry) => entry.orgId === orgId && entry.id === id) ?? null;
    },

    async listDefinitions(orgId) {
      return definitions.filter((entry) => entry.orgId === orgId);
    },

    async markPublished(orgId, id, at) {
      const row = definitions.find(
        (entry) => entry.orgId === orgId && entry.id === id && entry.status === "draft",
      );
      if (!row) return null;
      row.status = "published";
      row.publishedAt = at;
      return row;
    },

    async findPublishedByName(orgId, name) {
      const rows = definitions
        .filter(
          (entry) => entry.orgId === orgId && entry.name === name && entry.status === "published",
        )
        .sort((a, b) => b.version - a.version);
      return rows[0] ?? null;
    },

    async createRun(input: CreateRunInput) {
      const row: WorkflowRunRow = {
        id: randomUUID(),
        orgId: input.orgId,
        definitionId: input.definitionId,
        name: input.name,
        version: input.version,
        driver: input.driver,
        status: "pending",
        currentStep: input.currentStep,
        facts: {},
        input: input.input,
        nextStepAt: null,
        awaitedEvent: null,
        attempt: 0,
        stepCount: 0,
        startedAt: new Date(),
        finishedAt: null,
        error: null,
      };
      runs.push(row);
      return row;
    },

    async getRun(orgId, id) {
      return runs.find((entry) => entry.orgId === orgId && entry.id === id) ?? null;
    },

    async saveRun(run) {
      const index = runs.findIndex((entry) => entry.id === run.id);
      if (index < 0) return;
      const existing = runs[index];
      if (!existing) return;
      if (
        existing.status === "done" ||
        existing.status === "failed" ||
        existing.status === "cancelled"
      ) {
        return;
      }
      runs[index] = { ...run };
    },

    async listDueRuns(now, limit) {
      return runs
        .filter(
          (entry) =>
            entry.status === "waiting" && entry.nextStepAt !== null && entry.nextStepAt <= now,
        )
        .sort((a, b) => (a.nextStepAt?.getTime() ?? 0) - (b.nextStepAt?.getTime() ?? 0))
        .slice(0, limit);
    },

    async listWaitingForEvent(orgId, event, limit) {
      return runs
        .filter(
          (entry) =>
            entry.orgId === orgId &&
            entry.status === "waiting" &&
            entry.awaitedEvent?.event === event,
        )
        .sort((a, b) => (a.nextStepAt?.getTime() ?? 0) - (b.nextStepAt?.getTime() ?? 0))
        .slice(0, limit);
    },

    async appendEvent(runId, event) {
      const seq = events.filter((entry) => entry.runId === runId).length + 1;
      events.push({
        id: randomUUID(),
        runId,
        seq,
        stepId: event.stepId,
        type: event.type,
        payload: event.payload,
        createdAt: new Date(),
      });
    },

    async listEvents(orgId, runId) {
      const exists = runs.some((entry) => entry.orgId === orgId && entry.id === runId);
      if (!exists) return [];
      return events.filter((entry) => entry.runId === runId).sort((a, b) => a.seq - b.seq);
    },
  };
}
