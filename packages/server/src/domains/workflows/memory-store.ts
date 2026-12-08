import { randomUUID } from "node:crypto";
import { WORKFLOW_TERMINAL_STATUSES } from "../../kernel/run/status";
import type { WorkflowDocument } from "./document";
import type {
  CreateDefinitionInput,
  CreateRunInput,
  WorkflowDefinitionRow,
  WorkflowRunEventRow,
  WorkflowRunRow,
  WorkflowRunStore,
} from "./ports";
import { readSubWorkflowLink } from "./runner";

/** Whether a workflow status means "this run has finished" (the mirror of the store's SQL terminal list). */
function isTerminalStatus(status: WorkflowRunRow["status"]): boolean {
  return (WORKFLOW_TERMINAL_STATUSES as readonly string[]).includes(status);
}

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
        actorPermissions: input.actorPermissions ?? [],
        parentRunId: input.parentRunId ?? null,
        parentStepId: input.parentStepId ?? null,
        leaseToken: null,
        leaseExpiresAt: null,
        startedAt: new Date(),
        finishedAt: null,
        error: null,
      };
      runs.push(row);
      return row;
    },

    async listRuns(orgId, filter) {
      const matching = runs
        .filter(
          (entry) =>
            entry.orgId === orgId &&
            (!filter.name || entry.name === filter.name) &&
            (!filter.status || entry.status === filter.status),
        )
        .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime() || b.id.localeCompare(a.id));
      return {
        runs: matching.slice(filter.offset, filter.offset + filter.limit).map((entry) => ({
          id: entry.id,
          orgId: entry.orgId,
          definitionId: entry.definitionId,
          name: entry.name,
          version: entry.version,
          driver: entry.driver,
          status: entry.status,
          currentStep: entry.currentStep,
          nextStepAt: entry.nextStepAt,
          attempt: entry.attempt,
          stepCount: entry.stepCount,
          startedAt: entry.startedAt,
          finishedAt: entry.finishedAt,
          error: entry.error,
        })),
        total: matching.length,
      };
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
      // A claimed run is writable only by its lease holder; a reclaimed run rejects the stale writer.
      if (run.leaseToken && existing.leaseToken !== run.leaseToken) return;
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

    async claimDueRuns(now, limit, leaseMs, perTenantCap = 20) {
      const claimed: WorkflowRunRow[] = [];
      const perOrg = new Map<string, number>();
      for (const entry of runs) {
        if (claimed.length >= limit) break;
        if (entry.status !== "waiting" || entry.nextStepAt === null || entry.nextStepAt > now) {
          continue;
        }
        const taken = perOrg.get(entry.orgId) ?? 0;
        if (taken >= perTenantCap) continue;
        perOrg.set(entry.orgId, taken + 1);
        entry.status = "running";
        entry.leaseToken = randomUUID();
        entry.leaseExpiresAt = new Date(now.getTime() + leaseMs);
        claimed.push(entry);
      }
      return claimed;
    },

    async claimRun(orgId, id, now, leaseMs) {
      const entry = runs.find(
        (candidate) =>
          candidate.orgId === orgId && candidate.id === id && candidate.status === "waiting",
      );
      if (!entry) return null;
      entry.status = "running";
      entry.leaseToken = randomUUID();
      entry.leaseExpiresAt = new Date(now.getTime() + leaseMs);
      return entry;
    },

    async findChildRun(orgId, parentRunId, parentStepId) {
      return (
        [...runs]
          .reverse()
          .find(
            (candidate) =>
              candidate.orgId === orgId &&
              candidate.parentRunId === parentRunId &&
              candidate.parentStepId === parentStepId,
          ) ?? null
      );
    },
    async cancelRun(orgId, id, at) {
      const entry = runs.find((candidate) => candidate.orgId === orgId && candidate.id === id);
      if (!entry || ["done", "failed", "cancelled"].includes(entry.status)) return null;
      entry.status = "cancelled";
      entry.currentStep = null;
      entry.nextStepAt = null;
      entry.awaitedEvent = null;
      entry.leaseToken = null;
      entry.leaseExpiresAt = null;
      entry.finishedAt = at;
      return entry;
    },
    async reclaimExpiredLeases(now) {
      let reclaimed = 0;
      for (const entry of runs) {
        if (
          entry.status === "running" &&
          entry.leaseExpiresAt !== null &&
          entry.leaseExpiresAt < now
        ) {
          entry.status = "waiting";
          entry.leaseToken = null;
          entry.leaseExpiresAt = null;
          // A run claimed mid-advance has `next_step_at` cleared; without a deadline it would never be due again, so a
          // crashed worker would strand it forever. Reclaiming makes it immediately due (the crash-recovery rule).
          entry.nextStepAt = entry.nextStepAt ?? now;
          reclaimed += 1;
        }
      }
      return reclaimed;
    },

    async backlog(now) {
      const waiting = runs.filter((entry) => entry.status === "waiting");
      const due = waiting.filter((entry) => entry.nextStepAt !== null && entry.nextStepAt <= now);
      const oldest = waiting
        .map((entry) => entry.nextStepAt)
        .filter((value): value is Date => value !== null)
        .sort((a, b) => a.getTime() - b.getTime())[0];
      return { waiting: waiting.length, due: due.length, oldestWaitingAt: oldest ?? null };
    },

    async purgeFinishedBefore(cutoff, limit) {
      const removable = runs
        .filter(
          (entry) =>
            (entry.status === "done" ||
              entry.status === "failed" ||
              entry.status === "cancelled") &&
            entry.finishedAt !== null &&
            entry.finishedAt < cutoff,
        )
        .slice(0, limit);
      const ids = new Set(removable.map((entry) => entry.id));
      let removedEvents = 0;
      for (let index = events.length - 1; index >= 0; index -= 1) {
        const event = events[index];
        if (event && ids.has(event.runId)) {
          events.splice(index, 1);
          removedEvents += 1;
        }
      }
      for (let index = runs.length - 1; index >= 0; index -= 1) {
        const entry = runs[index];
        if (entry && ids.has(entry.id)) runs.splice(index, 1);
      }
      return { runs: removable.length, events: removedEvents };
    },

    async listWaitingForEvent(orgId, event, correlationKey, limit) {
      return runs
        .filter(
          (entry) =>
            entry.orgId === orgId &&
            entry.status === "waiting" &&
            entry.awaitedEvent?.event === event &&
            (entry.awaitedEvent?.correlationKey ?? null) === correlationKey,
        )
        .sort((a, b) => (a.nextStepAt?.getTime() ?? 0) - (b.nextStepAt?.getTime() ?? 0))
        .slice(0, limit);
    },

    async listParkedParentsOfTerminalChildren(limit) {
      const parked: WorkflowRunRow[] = [];
      for (const parent of runs) {
        if (parked.length >= limit) break;
        // A parent parked on a child has no deadline and no awaited event: those two facts are what make it invisible to
        // the due-run scanner, so the recovery query has to name it by its link instead.
        if (parent.status !== "waiting" || parent.nextStepAt !== null) continue;
        if (!parent.currentStep || parent.awaitedEvent !== null) continue;
        const read = readSubWorkflowLink(parent.facts, parent.currentStep);
        if (read.state !== "ok") continue;
        const child = runs.find(
          (candidate) => candidate.orgId === parent.orgId && candidate.id === read.link.childRunId,
        );
        // A purged/deleted child is included too: the parent must fail with a named reason, not wait forever.
        if (!child || isTerminalStatus(child.status)) parked.push(parent);
      }
      return parked;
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
