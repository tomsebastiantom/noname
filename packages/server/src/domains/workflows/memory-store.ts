import { randomUUID } from "node:crypto";
import { StorageError } from "../../kernel/errors/domain-error";
import { isTerminalWorkflowStatus } from "../../kernel/run/status";
import { AGENT_LINK_FACT } from "./agent-step";
import type { WorkflowDocument } from "./document";
import { PUBLISHABLE_DOCUMENT_STATUSES, RETIRABLE_DOCUMENT_STATUSES } from "./lifecycle";
import type {
  CreateDocumentInput,
  CreateRunInput,
  WorkflowDocumentRow,
  WorkflowRow,
  WorkflowRunEventRow,
  WorkflowRunRow,
  WorkflowRunStore,
} from "./ports";
import { detachWorkflowRunSpan } from "./run-trace";
import { readSubWorkflowLink, SUBFLOW_LINK_FACT } from "./runner";

/**
 * In-memory store for runner/service tests. It mirrors the Postgres adapter's contract, including the
 * two behaviours the engine depends on: events get a monotonic `seq`, and a terminal run is immutable.
 */
export function createMemoryWorkflowStore(options: { now?: () => Date } = {}): WorkflowRunStore {
  const clock = options.now ?? (() => new Date());
  const workflows: WorkflowRow[] = [];
  const definitions: WorkflowDocumentRow[] = [];
  const runs: WorkflowRunRow[] = [];
  const events: WorkflowRunEventRow[] = [];

  return {
    async createDocument(input: CreateDocumentInput) {
      // Raw fixture seeding: the owning workflow must already exist. Family origin is enforced by workflowId, never by name.
      const owner = workflows.find(
        (entry) => entry.orgId === input.orgId && entry.id === input.workflowId,
      );
      if (!owner)
        throw new StorageError("workflow not found for document", { table: "workflow_documents" });
      const family = definitions.filter(
        (entry) => entry.orgId === input.orgId && entry.workflowId === input.workflowId,
      );
      const compiled = family.some((entry) => entry.source !== null);
      const handAuthored = family.some((entry) => entry.source === null);
      if (input.source && handAuthored)
        throw new StorageError("workflow family already has a hand-authored version", {
          table: "workflow_documents",
          id: input.workflowId,
        });
      if (!input.source && compiled)
        throw new StorageError("workflow family already has a compiled version", {
          table: "workflow_documents",
          id: input.workflowId,
        });
      if (family.some((entry) => entry.version === input.version))
        throw new StorageError("workflow version already exists", { table: "workflow_documents" });
      const row: WorkflowDocumentRow = {
        id: randomUUID(),
        orgId: input.orgId,
        workflowId: input.workflowId,
        name: input.name,
        version: input.version,
        status: "draft",
        document: input.document as WorkflowDocument,
        createdBy: input.createdBy,
        createdAt: clock(),
        updatedAt: clock(),
        publishedAt: null,
        source: input.source ?? null,
      };
      definitions.push(row);
      return { ...row };
    },

    async listWorkflows(orgId) {
      return workflows
        .filter((entry) => entry.orgId === orgId)
        .sort(
          (a, b) =>
            b.updatedAt.getTime() - a.updatedAt.getTime() ||
            (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
        )
        .map((entry) => ({ ...entry }));
    },

    async listWorkflowPage(orgId, page) {
      const position = page.position;
      return workflows
        .filter((entry) => entry.orgId === orgId)
        .map((entry) => {
          const cursorUpdatedAt = String(entry.updatedAt.getTime() * 1000);
          return { entry, cursorUpdatedAt };
        })
        .filter(({ entry, cursorUpdatedAt }) => {
          if (!position) return true;
          const boundary = BigInt(position[0]);
          const own = BigInt(cursorUpdatedAt);
          return own < boundary || (own === boundary && entry.id < position[1]);
        })
        .sort(
          (a, b) =>
            b.entry.updatedAt.getTime() - a.entry.updatedAt.getTime() ||
            (a.entry.id < b.entry.id ? 1 : a.entry.id > b.entry.id ? -1 : 0),
        )
        .slice(0, page.limit + 1)
        .map(({ entry, cursorUpdatedAt }) => ({ ...entry, cursorUpdatedAt }));
    },

    async getWorkflow(orgId, workflowId) {
      const row = workflows.find((entry) => entry.orgId === orgId && entry.id === workflowId);
      return row ? { ...row } : null;
    },

    async findWorkflowByOrigin(orgId, origin) {
      const row = workflows.find(
        (entry) =>
          entry.orgId === orgId &&
          entry.source?.stateMachine === origin.stateMachine &&
          entry.source?.event === origin.event,
      );
      return row ? { ...row } : null;
    },

    async getWorkflowView(orgId, workflowId) {
      const workflow = workflows.find((entry) => entry.orgId === orgId && entry.id === workflowId);
      if (!workflow) return null;
      return {
        ...workflow,
        versions: definitions
          .filter((entry) => entry.orgId === orgId && entry.workflowId === workflowId)
          .sort((a, b) => b.version - a.version)
          .map((entry) => ({ ...entry })),
      };
    },

    async createWorkflow(input) {
      const origin = input.source ?? null;
      if (input.seedKey) {
        const taken = workflows.find(
          (entry) => entry.orgId === input.orgId && entry.seedKey === input.seedKey,
        );
        if (taken)
          throw new StorageError("workflow seed key already exists", {
            table: "workflows",
            id: taken.id,
          });
      }
      if (origin) {
        const existing = workflows.find(
          (entry) =>
            entry.orgId === input.orgId &&
            entry.source?.stateMachine === origin.stateMachine &&
            entry.source?.event === origin.event,
        );
        if (existing)
          throw new StorageError("generated workflow already exists for this origin", {
            table: "workflows",
            id: existing.id,
          });
      }
      const at = clock();
      const workflow: WorkflowRow = {
        id: randomUUID(),
        orgId: input.orgId,
        name: input.name,
        createdBy: input.createdBy,
        createdAt: at,
        updatedAt: at,
        source:
          input.source && input.source !== null
            ? { stateMachine: input.source.stateMachine, event: input.source.event }
            : null,
        seedKey: input.seedKey ?? null,
      };
      workflows.push(workflow);
      const draft: WorkflowDocumentRow = {
        id: randomUUID(),
        orgId: input.orgId,
        workflowId: workflow.id,
        name: input.name,
        version: 1,
        status: "draft",
        document: input.document,
        createdBy: input.createdBy,
        createdAt: at,
        updatedAt: at,
        publishedAt: null,
        source: input.source ?? null,
      };
      definitions.push(draft);
      return { ...workflow, versions: [{ ...draft }] };
    },

    async saveDraft(orgId, workflowId, input) {
      const workflow = workflows.find((entry) => entry.orgId === orgId && entry.id === workflowId);
      if (!workflow) return null;
      const at = clock();
      const draft = definitions.find(
        (entry) =>
          entry.orgId === orgId && entry.workflowId === workflowId && entry.status === "draft",
      );
      if (draft) {
        draft.document = input.document;
        draft.name = input.name;
        draft.updatedAt = at;
        if (input.source) draft.source = input.source;
      } else {
        const max = definitions
          .filter((entry) => entry.orgId === orgId && entry.workflowId === workflowId)
          .reduce((value, entry) => Math.max(value, entry.version), 0);
        definitions.push({
          id: randomUUID(),
          orgId,
          workflowId,
          name: input.name,
          version: max + 1,
          status: "draft",
          document: input.document,
          createdBy: input.createdBy,
          createdAt: at,
          updatedAt: at,
          publishedAt: null,
          source: input.source ?? null,
        });
      }
      workflow.name = input.name;
      workflow.updatedAt = at;
      return this.getWorkflowView(orgId, workflowId);
    },

    async getDocument(orgId, id) {
      // A **copy**: the SQL adapter answers a fresh row, and a test that snapshots a definition to prove immutability
      // would otherwise compare the same reference to itself.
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
          PUBLISHABLE_DOCUMENT_STATUSES.includes(entry.status),
      );
      if (!row) return null;
      row.status = "published";
      row.publishedAt = at;
      return { ...row };
    },

    async listDocumentVersions(orgId, workflowId) {
      return definitions
        .filter((entry) => entry.orgId === orgId && entry.workflowId === workflowId)
        .sort((a, b) => b.version - a.version)
        .map((entry) => ({
          id: entry.id,
          orgId: entry.orgId,
          workflowId: entry.workflowId,
          name: entry.name,
          version: entry.version,
          status: entry.status,
          publishedAt: entry.publishedAt,
        }));
    },

    async markRetired(orgId, id) {
      const row = definitions.find(
        (entry) =>
          entry.orgId === orgId &&
          entry.id === id &&
          RETIRABLE_DOCUMENT_STATUSES.includes(entry.status),
      );
      if (!row) return null;
      row.status = "archived";
      return { ...row };
    },
    async createRun(input: CreateRunInput) {
      const row: WorkflowRunRow = {
        id: input.id ?? randomUUID(),
        orgId: input.orgId,
        workflowId: input.workflowId,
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

    async listRuns(orgId, filter, page) {
      // Mirror the Postgres order `startedAt DESC, id DESC` exactly. UUIDs are compared by code
      // unit (hex digits only), which is the same byte order PostgreSQL's uuid type uses; the
      // earlier `localeCompare` could disagree with the database on the id tie-breaker.
      const boundary = page.position;
      const boundaryMicros = boundary ? BigInt(boundary[0]) : null;
      const matching = runs
        .filter((entry) => {
          if (entry.orgId !== orgId) return false;
          if (filter.workflowId && entry.workflowId !== filter.workflowId) return false;
          if (filter.status && entry.status !== filter.status) return false;
          if (!boundary || boundaryMicros === null) return true;
          const micros = BigInt(entry.startedAt.getTime()) * 1000n;
          // Descending row-value keyset over (startedAt, id): keep rows strictly after the position.
          return micros < boundaryMicros || (micros === boundaryMicros && entry.id < boundary[1]);
        })
        .sort(
          (a, b) =>
            b.startedAt.getTime() - a.startedAt.getTime() ||
            (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
        )
        .slice(0, page.limit + 1);
      return matching.map((entry) => ({
        id: entry.id,
        orgId: entry.orgId,
        workflowId: entry.workflowId,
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
        // Memory timestamps only have millisecond precision; encode them in the same microsecond
        // unit as the Postgres adapter so both positions are one typed shape.
        cursorStartedAt: (BigInt(entry.startedAt.getTime()) * 1000n).toString(),
      }));
    },

    async countRuns(orgId, filter) {
      return runs.filter(
        (entry) =>
          entry.orgId === orgId &&
          (!filter.workflowId || entry.workflowId === filter.workflowId) &&
          (!filter.status || entry.status === filter.status),
      ).length;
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

    async saveTerminalRun(run) {
      const index = runs.findIndex((entry) => entry.id === run.id);
      const existing = index >= 0 ? runs[index] : undefined;
      if (!existing || isTerminalWorkflowStatus(existing.status)) return { written: false };
      // A claimed run is writable only by its lease holder; a reclaimed run rejects the stale writer.
      if (run.leaseToken && existing.leaseToken !== run.leaseToken) return { written: false };
      const detachedExisting = detachWorkflowRunSpan(existing.facts);
      const detachedWritten = detachWorkflowRunSpan(run.facts);
      const row = { ...run, facts: detachedWritten.facts };
      runs[index] = row;
      const spanRef = detachedExisting.spanRef ?? detachedWritten.spanRef;
      return { written: true, row, ...(spanRef ? { spanRef } : {}) };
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
      // Rank due runs per org (oldest due first) and take rank 1 from every org, then rank 2, ...
      // The same round-robin order the Postgres claim uses, so one tenant's backfill cannot own
      // the batch while another tenant has due work.
      const byOrg = new Map<string, WorkflowRunRow[]>();
      for (const entry of runs) {
        if (entry.status !== "waiting" || entry.nextStepAt === null || entry.nextStepAt > now) {
          continue;
        }
        const list = byOrg.get(entry.orgId) ?? [];
        list.push(entry);
        byOrg.set(entry.orgId, list);
      }
      const orgs = [...byOrg.keys()].sort();
      for (const list of byOrg.values()) {
        list.sort(
          (a, b) =>
            (a.nextStepAt?.getTime() ?? 0) - (b.nextStepAt?.getTime() ?? 0) ||
            a.startedAt.getTime() - b.startedAt.getTime(),
        );
      }
      for (let rank = 0; rank < perTenantCap && claimed.length < limit; rank += 1) {
        const batch = orgs
          .map((orgId) => byOrg.get(orgId)?.[rank])
          .filter((entry): entry is WorkflowRunRow => entry !== undefined);
        // Match the Postgres order inside one rank: due time, start time, org, id.
        batch.sort(
          (a, b) =>
            (a.nextStepAt?.getTime() ?? 0) - (b.nextStepAt?.getTime() ?? 0) ||
            a.startedAt.getTime() - b.startedAt.getTime() ||
            a.orgId.localeCompare(b.orgId) ||
            a.id.localeCompare(b.id),
        );
        for (const entry of batch) {
          if (claimed.length >= limit) break;
          entry.status = "running";
          entry.leaseToken = randomUUID();
          entry.leaseExpiresAt = new Date(now.getTime() + leaseMs);
          claimed.push(entry);
        }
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

    async releaseClaim(orgId, id, leaseToken, resumeAt) {
      const entry = runs.find(
        (candidate) =>
          candidate.orgId === orgId &&
          candidate.id === id &&
          candidate.status === "running" &&
          candidate.leaseToken === leaseToken,
      );
      if (!entry) return false;
      entry.status = "waiting";
      entry.leaseToken = null;
      entry.leaseExpiresAt = null;
      entry.nextStepAt = resumeAt;
      return true;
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
      if (!entry || isTerminalWorkflowStatus(entry.status)) return { written: false };
      const detached = detachWorkflowRunSpan(entry.facts);
      entry.status = "cancelled";
      entry.currentStep = null;
      entry.nextStepAt = null;
      entry.awaitedEvent = null;
      entry.leaseToken = null;
      entry.leaseExpiresAt = null;
      entry.finishedAt = at;
      entry.facts = detached.facts;
      return {
        written: true,
        row: entry,
        ...(detached.spanRef ? { spanRef: detached.spanRef } : {}),
      };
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
      const parkedOnAgent = waiting.filter((entry) => {
        const links = entry.facts[AGENT_LINK_FACT];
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
        parkedOnAgent,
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

    async listWaitingForEvent(orgId, event, correlationKey, limit, workflowId = null) {
      return runs
        .filter(
          (entry) =>
            entry.orgId === orgId &&
            entry.status === "waiting" &&
            entry.awaitedEvent?.event === event &&
            (entry.awaitedEvent?.correlationKey ?? null) === correlationKey &&
            (workflowId === null || entry.workflowId === workflowId),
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

    async listParkedAgentParents(limit) {
      const parked: WorkflowRunRow[] = [];
      for (const parent of runs) {
        if (parked.length >= limit) break;
        // Timed parents are included too: a lost wake must recover before the deadline, not wait
        // for the due-run sweep to notice the timeout.
        if (parent.status !== "waiting") continue;
        if (!parent.currentStep || parent.awaitedEvent !== null) continue;
        const links = parent.facts[AGENT_LINK_FACT];
        if (typeof links !== "object" || links === null) continue;
        // The SQL's `facts->'__agent'->current_step is not null`: an absent link at this step is
        // not an agent park and must not be settled in start mode.
        if ((links as Record<string, unknown>)[parent.currentStep] === undefined) continue;
        parked.push(parent);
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
