import { randomUUID } from "node:crypto";
import { isTerminalWorkflowStatus } from "../../kernel/run/status";
import type { WorkflowDocument } from "./document";
import { PUBLISHABLE_DEFINITION_STATUSES, RETIRABLE_DEFINITION_STATUSES } from "./lifecycle";
import type {
  CreateDefinitionInput,
  CreateRunInput,
  WorkflowDefinitionRow,
  WorkflowRunEventRow,
  WorkflowRunRow,
  WorkflowRunStore,
} from "./ports";
import { SHADOW_RUN_MARKER } from "./ports";
import { readSubWorkflowLink, SUBFLOW_LINK_FACT } from "./runner";

/**
 * In-memory store for runner/service tests. It mirrors the Postgres adapter's contract, including the
 * two behaviours the engine depends on: events get a monotonic `seq`, and a terminal run is immutable.
 *
 * It also mirrors the **shadow-run** rules (L30 round 2, P1-12): a run stamped with {@link SHADOW_RUN_MARKER} is never
 * reclaimed, never due, and is purged by `purgeShadowRuns`, exactly like the SQL predicates. A double that disagreed with the
 * adapter on this would let the suite prove effects could not fire from a shadow while production's recovery path did it.
 */
export function createMemoryWorkflowStore(): WorkflowRunStore {
  const definitions: WorkflowDefinitionRow[] = [];
  const runs: WorkflowRunRow[] = [];
  const events: WorkflowRunEventRow[] = [];

  const isShadow = (run: WorkflowRunRow): boolean => SHADOW_RUN_MARKER in run.input;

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
      // A **copy**: the SQL adapter answers a fresh row, and a test that snapshots a definition to prove immutability
      // would otherwise compare the same reference to itself (RFC-WORKFLOW-005 §D2's test).
      const row = definitions.find((entry) => entry.orgId === orgId && entry.id === id);
      return row ? { ...row } : null;
    },

    async listDefinitions(orgId) {
      return definitions.filter((entry) => entry.orgId === orgId).map((entry) => ({ ...entry }));
    },

    async markPublished(orgId, id, at) {
      const row = definitions.find(
        (entry) =>
          entry.orgId === orgId &&
          entry.id === id &&
          // Same derivation as the SQL adapter: the predicate is `WORKFLOW_TRANSITIONS.publish.from`, never a literal.
          PUBLISHABLE_DEFINITION_STATUSES.includes(entry.status),
      );
      if (!row) return null;
      row.status = "published";
      row.publishedAt = at;
      return row;
    },

    async listDefinitionVersions(orgId, name) {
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
          RETIRABLE_DEFINITION_STATUSES.includes(entry.status),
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
            entry.status === "waiting" &&
            entry.nextStepAt !== null &&
            entry.nextStepAt <= now &&
            // A shadow run is a comparison, not work: the sweep never drives one (the SQL predicate's mirror).
            !isShadow(entry),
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
        if (isShadow(entry)) continue;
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
          (entry.leaseExpiresAt === null || entry.leaseExpiresAt < now) &&
          // A crashed shadow run is dead weight, not work: reclaiming it would re-advance a comparison through production
          // ports (the SQL predicate's mirror).
          !isShadow(entry)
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

    async purgeShadowRuns(cutoff, limit) {
      const removable = runs
        .filter(
          (entry) =>
            (entry.status === "done" ||
              entry.status === "failed" ||
              entry.status === "cancelled") &&
            entry.finishedAt !== null &&
            entry.finishedAt < cutoff &&
            isShadow(entry),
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
