import { randomUUID } from "node:crypto";
import { isPermissionKey, type PermissionName } from "@noname/auth";
import { and, asc, desc, eq, gt, inArray, lte, notInArray, sql } from "drizzle-orm";
import type { Database } from "../../drizzle";
import { StorageError } from "../../kernel/errors/domain-error";
import { WORKFLOW_TERMINAL_STATUSES } from "../../kernel/run/status";
import type { WorkflowDocument } from "./document";
import { PUBLISHABLE_DOCUMENT_STATUSES, RETIRABLE_DOCUMENT_STATUSES } from "./lifecycle";
import type {
  CreateDocumentInput,
  CreateRunInput,
  GuardedCreateDocumentInput,
  GuardedCreateDocumentResult,
  WorkflowDocumentRow,
  WorkflowDocumentStatus,
  WorkflowRunEventRow,
  WorkflowRunRow,
  WorkflowRunStatus,
  WorkflowRunStore,
} from "./ports";
import { SUBFLOW_LINK_FACT } from "./runner";
import { workflowDocuments, workflowRunEvents, workflowRuns } from "./schema";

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
/**
 * The terminal workflow statuses as a SQL literal list, quoted — derived from the shared union (SRV-EX-01) rather than repeated in each query.
 *
 * Safe as `sql.raw`: the values come from a closed union in this repository, never from input.
 */
function quotedTerminalStatuses(): string {
  return WORKFLOW_TERMINAL_STATUSES.map((status) => `'${status}'`).join(", ");
}

export function createWorkflowPostgresStore(db: Database): WorkflowRunStore {
  return {
    async createDocument(input: CreateDocumentInput) {
      // Fixture seeding with a caller-chosen version, but the family-origin rule still holds: the raw write cannot
      // mix a manual and a compiled row in one family either (DECISION-WORKFLOW-AUTHORING-UX D2).
      return db.transaction(async (tx) => {
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtext(${input.orgId}), hashtext(${input.name}))`,
        );
        const family = await tx
          .select({ sourceStateMachine: workflowDocuments.sourceStateMachine })
          .from(workflowDocuments)
          .where(
            and(eq(workflowDocuments.orgId, input.orgId), eq(workflowDocuments.name, input.name)),
          );
        const compiled = family.some((row) => row.sourceStateMachine !== null);
        const handAuthored = family.some((row) => row.sourceStateMachine === null);
        if (input.source && handAuthored) {
          throw new StorageError("workflow family already has a hand-authored version", {
            table: "workflow_documents",
            name: input.name,
          });
        }
        if (!input.source && compiled) {
          throw new StorageError("workflow family already has a compiled version", {
            table: "workflow_documents",
            name: input.name,
          });
        }
        const [row] = await tx
          .insert(workflowDocuments)
          .values({
            orgId: input.orgId,
            name: input.name,
            version: input.version,
            status: "draft",
            document: input.document,
            createdBy: input.createdBy,
            sourceStateMachine: input.source?.stateMachine ?? null,
            sourceStateMachineVersion: input.source?.stateMachineVersion ?? null,
            sourceEvent: input.source?.event ?? null,
          })
          .returning();
        if (!row)
          throw new StorageError("workflow definition insert returned no row", {
            table: "workflow_documents",
          });
        return toDefinition(row);
      });
    },

    async createDocumentGuarded(
      input: GuardedCreateDocumentInput,
    ): Promise<GuardedCreateDocumentResult> {
      // The family check and the next-version read happen under one transaction-scoped lock for this (org, name):
      // a concurrent manual/compiled create cannot both observe an empty family and then write different origins
      // (DECISION-WORKFLOW-AUTHORING-UX D2). The unique (org, name, version) index stays the last-resort guard.
      return db.transaction(async (tx) => {
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtext(${input.orgId}), hashtext(${input.name}))`,
        );
        const family = await tx
          .select({
            sourceStateMachine: workflowDocuments.sourceStateMachine,
            version: workflowDocuments.version,
          })
          .from(workflowDocuments)
          .where(
            and(eq(workflowDocuments.orgId, input.orgId), eq(workflowDocuments.name, input.name)),
          );
        const compiled = family.some((row) => row.sourceStateMachine !== null);
        const handAuthored = family.some((row) => row.sourceStateMachine === null);
        if (input.source && handAuthored) return { ok: false, conflict: "hand-authored" };
        if (!input.source && compiled) return { ok: false, conflict: "compiled" };
        const version = family.reduce((max, row) => Math.max(max, row.version), 0) + 1;
        const [row] = await tx
          .insert(workflowDocuments)
          .values({
            orgId: input.orgId,
            name: input.name,
            version,
            status: "draft",
            document: input.document,
            createdBy: input.createdBy,
            sourceStateMachine: input.source?.stateMachine ?? null,
            sourceStateMachineVersion: input.source?.stateMachineVersion ?? null,
            sourceEvent: input.source?.event ?? null,
          })
          .returning();
        if (!row) {
          throw new StorageError("workflow definition insert returned no row", {
            table: "workflow_documents",
          });
        }
        return { ok: true, row: toDefinition(row) };
      });
    },

    async getDocument(orgId, id) {
      const [row] = await db
        .select()
        .from(workflowDocuments)
        .where(and(eq(workflowDocuments.orgId, orgId), eq(workflowDocuments.id, id)))
        .limit(1);
      return row ? toDefinition(row) : null;
    },

    async listDocuments(orgId) {
      const rows = await db
        .select()
        .from(workflowDocuments)
        .where(eq(workflowDocuments.orgId, orgId))
        .orderBy(desc(workflowDocuments.createdAt));
      return rows.map(toDefinition);
    },

    async markPublished(orgId, id, at) {
      const [row] = await db
        .update(workflowDocuments)
        .set({ status: "published", publishedAt: at })
        .where(
          and(
            eq(workflowDocuments.orgId, orgId),
            eq(workflowDocuments.id, id),
            // Derived, not restated: the states a publish may start from are `WORKFLOW_TRANSITIONS.publish.from`.
            // `lifecycle.test.ts` pins the derivation and `store-lifecycle.integration.test.ts` pins this statement.
            inArray(workflowDocuments.status, [...PUBLISHABLE_DOCUMENT_STATUSES]),
          ),
        )
        .returning();
      return row ? toDefinition(row) : null;
    },

    async listDocumentVersions(orgId, name) {
      // The document is not selected: resolution needs the state and the version number, and the winner's document is one
      // `getDocument` away (RFC-WORKFLOW-005 §D3 / the port's comment).
      const rows = await db
        .select({
          id: workflowDocuments.id,
          orgId: workflowDocuments.orgId,
          name: workflowDocuments.name,
          version: workflowDocuments.version,
          status: workflowDocuments.status,
          publishedAt: workflowDocuments.publishedAt,
        })
        .from(workflowDocuments)
        .where(and(eq(workflowDocuments.orgId, orgId), eq(workflowDocuments.name, name)))
        .orderBy(desc(workflowDocuments.version));
      return rows.map((row) => ({
        ...row,
        status: row.status as WorkflowDocumentStatus,
      }));
    },

    async markRetired(orgId, id) {
      // A retire touches the **status only**. The document is not read and not written: a published version's bytes are
      // immutable (RFC-WORKFLOW-005 §D2), and a statement that never names the column cannot break that by accident.
      const [row] = await db
        .update(workflowDocuments)
        .set({ status: "archived" })
        .where(
          and(
            eq(workflowDocuments.orgId, orgId),
            eq(workflowDocuments.id, id),
            // Derived from `WORKFLOW_TRANSITIONS.retire.from`: the CAS moves a live (draft or published) version only, so
            // a second retire is a no-op rather than a silent re-archive. The list lives in `lifecycle.ts` so this
            // statement cannot disagree with the service's own check.
            inArray(workflowDocuments.status, [...RETIRABLE_DOCUMENT_STATUSES]),
          ),
        )
        .returning();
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
          parentRunId: input.parentRunId ?? null,
          parentStepId: input.parentStepId ?? null,
          actorPermissions: [...(input.actorPermissions ?? [])],
        })
        .returning();
      if (!row)
        throw new StorageError("workflow run insert returned no row", { table: "workflow_runs" });
      return toRun(row);
    },

    async listRuns(orgId, filter) {
      const where = and(
        eq(workflowRuns.orgId, orgId),
        filter.name ? eq(workflowRuns.name, filter.name) : undefined,
        filter.status ? eq(workflowRuns.status, filter.status) : undefined,
      );
      const [rows, [counted]] = await Promise.all([
        db
          .select({
            id: workflowRuns.id,
            orgId: workflowRuns.orgId,
            definitionId: workflowRuns.definitionId,
            name: workflowRuns.name,
            version: workflowRuns.version,
            driver: workflowRuns.driver,
            status: workflowRuns.status,
            currentStep: workflowRuns.currentStep,
            nextStepAt: workflowRuns.nextStepAt,
            attempt: workflowRuns.attempt,
            stepCount: workflowRuns.stepCount,
            startedAt: workflowRuns.startedAt,
            finishedAt: workflowRuns.finishedAt,
            error: workflowRuns.error,
          })
          .from(workflowRuns)
          .where(where)
          .orderBy(desc(workflowRuns.startedAt), desc(workflowRuns.id))
          .limit(filter.limit)
          .offset(filter.offset),
        db.select({ count: sql<number>`count(*)::int` }).from(workflowRuns).where(where),
      ]);
      return { runs: rows, total: counted?.count ?? 0 };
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
            notInArray(workflowRuns.status, [...WORKFLOW_TERMINAL_STATUSES]),
            // A claimed run is writable only by its lease holder; after a reclaim the stale worker's
            // token no longer matches, so its late save is dropped instead of overwriting the resumer.
            run.leaseToken ? sql`${workflowRuns.leaseToken} = ${run.leaseToken}` : sql`true`,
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

    async claimDueRuns(now, limit, leaseMs, perTenantCap = 20) {
      const token = randomUUID();
      // Raw SQL parameters go over the wire as-is, so timestamps are ISO strings (Postgres casts them).
      const nowIso = now.toISOString();
      const leaseIso = new Date(now.getTime() + leaseMs).toISOString();
      // One statement, so the claim is atomic: SKIP LOCKED lets N workers take disjoint batches.
      // The window ranks each tenant's due runs, so one tenant's backfill cannot own the batch; the
      // outer select locks base rows (Postgres refuses FOR UPDATE on a windowed query).
      const result = await db.execute(sql`
        update workflow_runs set
          status = 'running',
          lease_token = ${token},
          lease_expires_at = ${leaseIso}
        where id in (
          select id from workflow_runs
          where status = 'waiting' and next_step_at is not null and next_step_at <= ${nowIso}
            and id in (
              select id from (
                select id,
                       row_number() over (
                         partition by org_id order by next_step_at asc, started_at asc
                       ) as tenant_rank
                from workflow_runs
                where status = 'waiting' and next_step_at is not null and next_step_at <= ${nowIso}
              ) ranked
              where ranked.tenant_rank <= ${perTenantCap}
            )
          order by next_step_at asc
          limit ${limit}
          for update skip locked
        )
        returning *
      `);
      return rawRows(result).map(toRunFromRaw);
    },

    async claimRun(orgId, id, now, leaseMs) {
      const token = randomUUID();
      const leaseIso = new Date(now.getTime() + leaseMs).toISOString();
      // `pending` is the first inline tick (`startRun`, a `workflow` step's child): taking the lease before the first
      // advance is what makes a crash mid-tick leave a reclaimable `running` row rather than an unleased one.
      const result = await db.execute(sql`
        update workflow_runs set
          status = 'running',
          lease_token = ${token},
          lease_expires_at = ${leaseIso}
        where id = ${id} and org_id = ${orgId} and status in ('pending', 'waiting')
        returning *
      `);
      const rows = rawRows(result);
      return rows[0] ? toRunFromRaw(rows[0]) : null;
    },

    async findChildRun(orgId, parentRunId, parentStepId) {
      const [row] = await db
        .select()
        .from(workflowRuns)
        .where(
          and(
            eq(workflowRuns.orgId, orgId),
            eq(workflowRuns.parentRunId, parentRunId),
            eq(workflowRuns.parentStepId, parentStepId),
          ),
        )
        .orderBy(desc(workflowRuns.startedAt))
        .limit(1);
      return row ? toRunFromRaw(row) : null;
    },
    async cancelRun(orgId, id, at) {
      const result = await db.execute(sql`
        update workflow_runs set
          status = 'cancelled',
          current_step = null,
          next_step_at = null,
          awaited_event = null,
          lease_token = null,
          lease_expires_at = null,
          finished_at = ${at.toISOString()}
        where id = ${id} and org_id = ${orgId} and status not in (${sql.raw(quotedTerminalStatuses())})
        returning *
      `);
      const rows = rawRows(result);
      const row = rows[0];
      return row ? toRunFromRaw(row) : null;
    },
    async reclaimExpiredLeases(now) {
      const nowIso = now.toISOString();
      const result = await db.execute(sql`
        update workflow_runs set
          status = 'waiting',
          lease_token = null,
          lease_expires_at = null,
          -- A claimed run has next_step_at cleared; without a deadline it would never be due again, so a crashed worker
          -- would strand it forever. Reclaiming makes it immediately due (the same rule as the memory adapter).
          next_step_at = coalesce(next_step_at, ${nowIso})
        -- A running row with no lease is held by nobody: every entry point claims before advancing, so it is a row
        -- left by a crash between creation and the first tick (or by an older deploy). Reclaim it too.
        where status = 'running' and (lease_expires_at is null or lease_expires_at < ${nowIso})
      `);
      return result.count ?? 0;
    },

    async backlog(orgId, now) {
      const nowIso = now.toISOString();
      const [row] = await db
        .select({
          waiting: sql<number>`count(*)::int`,
          due: sql<number>`count(*) filter (where ${workflowRuns.nextStepAt} <= ${nowIso})::int`,
          oldest: sql<string | null>`min(${workflowRuns.nextStepAt})::text`,
          // A parent parked on a `workflow` step has no deadline, so the due count cannot see it: the honest backlog says
          // how many waiting runs are child-driven. One predicate, the same fact key the recovery query uses.
          parkedOnChild: sql<number>`count(*) filter (
            where ${workflowRuns.nextStepAt} is null
              and ${workflowRuns.awaitedEvent} is null
              and jsonb_exists(${workflowRuns.facts}, ${SUBFLOW_LINK_FACT})
          )::int`,
        })
        .from(workflowRuns)
        .where(and(eq(workflowRuns.orgId, orgId), eq(workflowRuns.status, "waiting")));
      const oldest = row?.oldest ? new Date(row.oldest) : null;
      return {
        waiting: row?.waiting ?? 0,
        due: row?.due ?? 0,
        oldestWaitingAt: oldest,
        parkedOnChild: row?.parkedOnChild ?? 0,
      };
    },

    async purgeFinishedBefore(cutoff, limit) {
      const cutoffIso = cutoff.toISOString();
      return db.transaction(async (tx) => {
        // Events first: they reference the run by id, and a run deleted first would orphan them.
        const events = await tx.execute(sql`
          delete from workflow_run_events where run_id in (
            select id from workflow_runs
            where status in (${sql.raw(quotedTerminalStatuses())})
              and finished_at is not null and finished_at < ${cutoffIso}
            order by finished_at asc
            limit ${limit}
          )
        `);
        // Postgres has no `DELETE … ORDER BY … LIMIT`; select the bounded set by ctid instead.
        const runs = await tx.execute(sql`
          delete from workflow_runs
          where ctid in (
            select ctid from workflow_runs
            where status in (${sql.raw(quotedTerminalStatuses())})
              and finished_at is not null and finished_at < ${cutoffIso}
            order by finished_at asc
            limit ${limit}
          )
        `);
        return { runs: runs.count ?? 0, events: events.count ?? 0 };
      });
    },

    async listWaitingForEvent(orgId, event, correlationKey, limit, workflow = null) {
      const rows = await db
        .select()
        .from(workflowRuns)
        .where(
          and(
            eq(workflowRuns.orgId, orgId),
            eq(workflowRuns.status, "waiting"),
            sql`${workflowRuns.awaitedEvent}->>'event' = ${event}`,
            correlationKey === null
              ? sql`(${workflowRuns.awaitedEvent}->>'correlationKey') is null`
              : sql`${workflowRuns.awaitedEvent}->>'correlationKey' = ${correlationKey}`,
            // A scoped token's delivery names one workflow (A3); a session's delivery is tenant-wide (the null arm).
            workflow === null ? sql`true` : eq(workflowRuns.name, workflow),
          ),
        )
        .orderBy(asc(workflowRuns.nextStepAt))
        .limit(limit);
      return rows.map(toRun);
    },

    async listParkedParentsOfTerminalChildren(limit) {
      // The child link is the parent's reserved `__subWorkflow[stepId]` fact; the join starts from the child's indexed
      // `parent_run_id`, and the text comparison avoids a malformed jsonb pointer failing the whole sweep. The LEFT JOIN
      // keeps a parent whose child row is **gone** (purged/deleted) discoverable: it must fail with a named reason rather
      // than wait forever on a run that no longer exists. The `is not null` predicate keeps a parent whose link is absent
      // at its current step out: settling it would re-enter the step in `start` mode, the one path that can create a
      // second child. A link that is present but unreadable is returned — the executor fails that step safely.
      const result = await db.execute(sql`
        select p.* from workflow_runs p
        left join workflow_runs c
          on c.parent_run_id = p.id
         and c.parent_step_id = p.current_step
         and c.id::text = p.facts->${SUBFLOW_LINK_FACT}->p.current_step->>'childRunId'
        where p.status = 'waiting'
          and p.next_step_at is null
          and p.awaited_event is null
          and p.current_step is not null
          and jsonb_exists(p.facts, ${SUBFLOW_LINK_FACT})
          and p.facts->${SUBFLOW_LINK_FACT}->p.current_step is not null
          and (c.id is null or c.status in (${sql.raw(quotedTerminalStatuses())}))
        order by p.started_at asc
        limit ${limit}
      `);
      return rawRows(result).map(toRunFromRaw);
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

    async listEvents(orgId, runId, options = {}) {
      const [run] = await db
        .select({ id: workflowRuns.id })
        .from(workflowRuns)
        .where(and(eq(workflowRuns.orgId, orgId), eq(workflowRuns.id, runId)))
        .limit(1);
      if (!run) return [];
      const afterSeq = options.afterSeq ?? 0;
      const query = db
        .select()
        .from(workflowRunEvents)
        .where(
          and(
            eq(workflowRunEvents.runId, runId),
            // The cursor is exclusive and in SQL, so an incremental poll reads only the new page.
            gt(workflowRunEvents.seq, afterSeq),
          ),
        )
        .orderBy(asc(workflowRunEvents.seq));
      const rows = options.limit === undefined ? await query : await query.limit(options.limit);
      return rows.map(toEvent);
    },
  };
}

type DefinitionRow = typeof workflowDocuments.$inferSelect;
type RunRow = typeof workflowRuns.$inferSelect;
type EventRow = typeof workflowRunEvents.$inferSelect;

/** postgres-js returns a RowList (array-like); drizzle's `execute` surfaces it directly. */
function rawRows(result: unknown): Record<string, unknown>[] {
  if (Array.isArray(result)) return result as Record<string, unknown>[];
  const rows = (result as { rows?: unknown }).rows;
  return Array.isArray(rows) ? (rows as Record<string, unknown>[]) : [];
}

/**
 * The shape a vertical declares for its own permission names (`<vertical>:<name>`, RFC-VERTICAL-PERMISSIONS §3).
 *
 * Deliberately the same rule the kernel uses to tell the two vocabularies apart, and deliberately **not**
 * `isKnownPermission`: the registry is populated at boot, so a vertical name recorded by a run would be dropped on a
 * read that happens before registration (a unit test, a worker that boots a narrower composition) — silently, which is
 * exactly the bug this replaces (`isPermissionKey` alone dropped `commerce:orders_view` on every read).
 */
const VERTICAL_PERMISSION_SHAPE = /^[a-z][a-z0-9_]*:[a-z0-9_]+$/;

/**
 * Keep every permission name the run recorded, in either vocabulary (C2/SRV-DO-05).
 *
 * The old filter kept kernel keys only, so a run that recorded `commerce:orders_view` read back as a run that held
 * nothing — and `commerce.orders` exports failed closed for the wrong reason. Junk is still dropped; the shape decides,
 * which is the same rule `reports/ports.ts` documents for its `ExportAuthority`.
 */
export function recordedPermissions(values: unknown): PermissionName[] {
  if (!Array.isArray(values)) return [];
  return values.filter(
    (value): value is PermissionName =>
      typeof value === "string" &&
      (isPermissionKey(value) || VERTICAL_PERMISSION_SHAPE.test(value)),
  );
}

function toDateOrNull(value: unknown): Date | null {
  if (value instanceof Date) return value;
  if (typeof value === "string" && value) return new Date(value);
  return null;
}

/** `update … returning *` is raw SQL, so this maps snake_case once and keeps one row shape. */
function toRunFromRaw(row: Record<string, unknown>): WorkflowRunRow {
  return {
    id: String(row.id),
    orgId: String(row.org_id),
    definitionId: String(row.definition_id),
    name: String(row.name),
    version: Number(row.version),
    driver: row.driver as WorkflowRunRow["driver"],
    status: row.status as WorkflowRunStatus,
    currentStep: (row.current_step as string | null) ?? null,
    facts: (row.facts ?? {}) as Record<string, unknown>,
    input: (row.input ?? {}) as Record<string, unknown>,
    nextStepAt: toDateOrNull(row.next_step_at),
    awaitedEvent: (row.awaited_event ?? null) as WorkflowRunRow["awaitedEvent"],
    attempt: Number(row.attempt ?? 0),
    stepCount: Number(row.step_count ?? 0),
    actorPermissions: recordedPermissions(row.actor_permissions),
    parentRunId: (row.parent_run_id as string | null) ?? null,
    parentStepId: (row.parent_step_id as string | null) ?? null,
    leaseToken: (row.lease_token as string | null) ?? null,
    leaseExpiresAt: toDateOrNull(row.lease_expires_at),
    startedAt: toDateOrNull(row.started_at) ?? new Date(),
    finishedAt: toDateOrNull(row.finished_at),
    error: (row.error as string | null) ?? null,
  };
}

function toDefinition(row: DefinitionRow): WorkflowDocumentRow {
  // The three source columns are one fact (DECISION-WORKFLOW-AUTHORING-UX): all set, or all null. A row with a
  // partial triple is malformed storage and is not silently turned into "hand-authored" or "compiled".
  const hasSource =
    row.sourceStateMachine !== null ||
    row.sourceStateMachineVersion !== null ||
    row.sourceEvent !== null;
  if (
    hasSource &&
    (row.sourceStateMachine === null ||
      row.sourceStateMachineVersion === null ||
      row.sourceEvent === null)
  ) {
    throw new StorageError("workflow document has a partial compiled source", {
      table: "workflow_documents",
      id: row.id,
    });
  }
  return {
    id: row.id,
    orgId: row.orgId,
    name: row.name,
    version: row.version,
    status: row.status as WorkflowDocumentRow["status"],
    document: row.document as WorkflowDocument,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    publishedAt: row.publishedAt,
    source: hasSource
      ? {
          stateMachine: row.sourceStateMachine as string,
          stateMachineVersion: row.sourceStateMachineVersion as number,
          event: row.sourceEvent as string,
        }
      : null,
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
    actorPermissions: recordedPermissions(row.actorPermissions),
    parentRunId: row.parentRunId,
    parentStepId: row.parentStepId,
    leaseToken: row.leaseToken,
    leaseExpiresAt: row.leaseExpiresAt,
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
