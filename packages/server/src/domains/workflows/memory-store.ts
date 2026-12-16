import { randomUUID } from "node:crypto";
import { StorageError } from "../../kernel/errors/domain-error";
import { isTerminalWorkflowStatus } from "../../kernel/run/status";
import type { WorkflowDocument } from "./document";
import { PUBLISHABLE_DOCUMENT_STATUSES, RETIRABLE_DOCUMENT_STATUSES } from "./lifecycle";
import type {
  CreateDocumentInput,
  CreateRunInput,
  GuardedCreateDocumentInput,
  WorkflowDocumentRow,
  WorkflowRunEventRow,
  WorkflowRunRow,
  WorkflowRunStore,
} from "./ports";
import { readSubWorkflowLink, SUBFLOW_LINK_FACT } from "./runner";

/**
 * In-memory store for runner/service tests. It mirrors the Postgres adapter's contract, including the
 * two behaviours the engine depends on: events get a monotonic `seq`, and a terminal run is immutable.
 */
export function createMemoryWorkflowStore(): WorkflowRunStore {
  const definitions: WorkflowDocumentRow[] = [];
  const runs: WorkflowRunRow[] = [];
  const events: WorkflowRunEventRow[] = [];

  return {
    async createDocument(input: CreateDocumentInput) {
      // Fixture seeding with a caller-chosen version, but the family-origin rule still holds (D2).
      const family = definitions.filter(
        (entry) => entry.orgId === input.orgId && entry.name === input.name,
      );
      if (input.source && family.some((entry) => entry.source === null)) {
        throw new StorageError("workflow family already has a hand-authored version", {
          table: "workflow_documents",
          name: input.name,
        });
      }
      if (!input.source && family.some((entry) => entry.source !== null)) {
        throw new StorageError("workflow family already has a compiled version", {
          table: "workflow_documents",
          name: input.name,
        });
      }
      const row: WorkflowDocumentRow = {
        id: randomUUID(),
        orgId: input.orgId,
        name: input.name,
        version: input.version,
        status: "draft",
        document: input.document as WorkflowDocument,
        createdBy: input.createdBy,
        createdAt: new Date(),
        publishedAt: null,
        source: input.source ?? null,
      };
      definitions.push(row);
      return row;
    },

    async createDocumentGuarded(input: GuardedCreateDocumentInput) {
      // No await between the family read and the push, so this mirrors the Postgres transaction's atomicity for the
      // single-threaded test runtime.
      const family = definitions.filter(
        (entry) => entry.orgId === input.orgId && entry.name === input.name,
      );
      const compiled = family.some((entry) => entry.source !== null);
      const handAuthored = family.some((entry) => entry.source === null);
      if (input.source && handAuthored)
        return { ok: false as const, conflict: "hand-authored" as const };
      if (!input.source && compiled) return { ok: false as const, conflict: "compiled" as const };
      const version = family.reduce((max, entry) => Math.max(max, entry.version), 0) + 1;
      const row: WorkflowDocumentRow = {
        id: randomUUID(),
        orgId: input.orgId,
        name: input.name,
        version,
        status: "draft",
        document: input.document as WorkflowDocument,
        createdBy: input.createdBy,
        createdAt: new Date(),
        publishedAt: null,
        source: input.source ?? null,
      };
      definitions.push(row);
      return { ok: true as const, row };
    },

    async getDocument(orgId, id) {
      // A **copy**: the SQL adapter answers a fresh row, and a test that snapshots a definition to prove immutability
      // would otherwise compare the same reference to itself (RFC-WORKFLOW-005 §D2's test).
      const row = definitions.find((entry) => entry.orgId === orgId && entry.id === id);
      return row ? { ...row } : null;
    },

    async listDocuments(orgId) {
      return definitions.filter((entry) => entry.orgId === orgId).map((entry) => ({ ...entry }));
    },

    async markPublished(orgId, id, at) {
      const row = definitions.find(
        (entry) =>
          entry.orgId === orgId &&
          entry.id === id &&
          // Same derivation as the SQL adapter: the predicate is `WORKFLOW_TRANSITIONS.publish.from`, never a literal.
          PUBLISHABLE_DOCUMENT_STATUSES.includes(entry.status),
      );
      if (!row) return null;
      row.status = "published";
      row.publishedAt = at;
      return row;
    },

    async listDocumentVersions(orgId, name) {
      return (
        definitions
          .filter((entry) => entry.orgId === orgId && entry.name === name)
          .sort((a, b) => b.version - a.version)
          // Copies, and no `document`: the same shape the SQL adapter returns (see the port's comment).
          .map((entry) => ({
            id: entry.id,
            orgId: entry.orgId,
            name: entry.name,
            version: entry.version,
            status: entry.status,
            publishedAt: entry.publishedAt,
          }))
      );
    },

    async markRetired(orgId, id) {
      const row = definitions.find(
        (entry) =>
          entry.orgId === orgId &&
          entry.id === id &&
          RETIRABLE_DOCUMENT_STATUSES.includes(entry.status),
      );
      if (!row) return null;
      // Status only, exactly like the SQL: the document is not touched (RFC-WORKFLOW-005 §D2).
      row.status = "archived";
      return { ...row };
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
          candidate.orgId === orgId &&
          candidate.id === id &&
          (candidate.status === "waiting" || candidate.status === "pending"),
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
        // `lease_expires_at === null` is a row no worker holds: before the first tick took a lease, `startRun` and a
        // `workflow` step's inline child wrote `running` with no lease, and a crash there was invisible to recovery. Every
        // entry point claims before advancing now, so an unleased `running` row is not being worked on and is reclaimed.
        if (
          entry.status === "running" &&
          (entry.leaseExpiresAt === null || entry.leaseExpiresAt < now)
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

    async backlog(orgId, now) {
      const waiting = runs.filter((entry) => entry.orgId === orgId && entry.status === "waiting");
      const due = waiting.filter((entry) => entry.nextStepAt !== null && entry.nextStepAt <= now);
      const oldest = waiting
        .map((entry) => entry.nextStepAt)
        .filter((value): value is Date => value !== null)
        .sort((a, b) => a.getTime() - b.getTime())[0];
      // The same predicate as the SQL: a waiting run with no deadline and no event is a parent parked on a child.
      const parkedOnChild = waiting.filter((entry) => {
        const links = entry.facts[SUBFLOW_LINK_FACT];
        return (
          entry.nextStepAt === null &&
          entry.awaitedEvent === null &&
          typeof links === "object" &&
          links !== null
        );
      }).length;
      return {
        waiting: waiting.length,
        due: due.length,
        oldestWaitingAt: oldest ?? null,
        parkedOnChild,
      };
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

    async listWaitingForEvent(orgId, event, correlationKey, limit, workflow = null) {
      return runs
        .filter(
          (entry) =>
            entry.orgId === orgId &&
            entry.status === "waiting" &&
            entry.awaitedEvent?.event === event &&
            (entry.awaitedEvent?.correlationKey ?? null) === correlationKey &&
            (workflow === null || entry.name === workflow),
        )
        .sort((a, b) => (a.nextStepAt?.getTime() ?? 0) - (b.nextStepAt?.getTime() ?? 0))
        .slice(0, limit);
    },

    /**
     * The memory mirror of the SQL recovery query — same predicate, including the parts a naive filter would drop:
     *
     * - a parent whose link is **unreadable** at `current_step` is included (the entry is present, the join misses, so the
     *   executor fails the step with "refusing to start a second child" instead of creating one);
     * - a parent whose link is **absent at `current_step`** is excluded (the SQL `is not null` predicate): settling it
     *   would re-enter the step in `start` mode, the one path that can create a second child;
     * - a linked child that is **gone** is included, so the parent fails with a named reason;
     * - a linked child that exists but whose parent link does not match this parent/step is included (the join misses);
     * - a matching, still-active child excludes the parent (there is nothing to settle yet).
     */
    async listParkedParentsOfTerminalChildren(limit) {
      const parked: WorkflowRunRow[] = [];
      for (const parent of runs) {
        if (parked.length >= limit) break;
        // A parent parked on a child has no deadline and no awaited event; those two facts are what make it invisible to
        // the due-run scanner, so the recovery query has to name it by its link instead.
        if (parent.status !== "waiting" || parent.nextStepAt !== null) continue;
        if (!parent.currentStep || parent.awaitedEvent !== null) continue;
        const links = parent.facts[SUBFLOW_LINK_FACT];
        // `jsonb_exists(facts, '__subWorkflow')`: a parent with no link key is not a sub-workflow park at all.
        if (typeof links !== "object" || links === null) continue;
        const read = readSubWorkflowLink(parent.facts, parent.currentStep);
        // The SQL's `p.facts-><key>->p.current_step is not null`: a link that is *absent at this step* is not recovered
        // (settling it would re-enter the step in `start` mode, the one path that could create a second child).
        if (read.state === "absent") continue;
        const child =
          read.state === "ok"
            ? (runs.find(
                (candidate) =>
                  candidate.orgId === parent.orgId && candidate.id === read.link.childRunId,
              ) ?? null)
            : null;
        if (!child) {
          parked.push(parent);
          continue;
        }
        // The SQL join also matches on the child's parent link; a child whose link disagrees is not "the child this park
        // waits for", so the join misses and the parent is recovered (and then self-heals through `findChildRun`).
        const matched =
          child.parentRunId === parent.id && child.parentStepId === parent.currentStep;
        if (!matched || isTerminalWorkflowStatus(child.status)) parked.push(parent);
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

    async listEvents(orgId, runId, options = {}) {
      const exists = runs.some((entry) => entry.orgId === orgId && entry.id === runId);
      if (!exists) return [];
      const afterSeq = options.afterSeq ?? 0;
      const matching = events
        .filter((entry) => entry.runId === runId && entry.seq > afterSeq)
        .sort((a, b) => a.seq - b.seq);
      return options.limit === undefined ? matching : matching.slice(0, options.limit);
    },
  };
}
