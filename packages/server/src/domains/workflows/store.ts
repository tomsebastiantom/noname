import { randomUUID } from "node:crypto";
import { isPermissionKey, type PermissionName } from "@noname/auth";
import {
  and,
  asc,
  desc,
  eq,
  getTableColumns,
  gt,
  inArray,
  lte,
  notInArray,
  sql,
} from "drizzle-orm";
import type { Database } from "../../drizzle";
import { StorageError } from "../../kernel/errors/domain-error";
import { WORKFLOW_TERMINAL_STATUSES } from "../../kernel/run/status";
import { AGENT_LINK_FACT } from "./agent-step";
import type { WorkflowDocument } from "./document";
import { PUBLISHABLE_DOCUMENT_STATUSES, RETIRABLE_DOCUMENT_STATUSES } from "./lifecycle";
import type {
  CreateDocumentInput,
  CreateRunInput,
  WorkflowDocumentRow,
  WorkflowDocumentStatus,
  WorkflowRow,
  WorkflowRunEventRow,
  WorkflowRunRow,
  WorkflowRunStatus,
  WorkflowRunStore,
} from "./ports";
import { detachWorkflowRunSpan, parseStoredRunSpanRef } from "./run-trace";
import { SUBFLOW_LINK_FACT } from "./runner";
import { workflowDocuments, workflowRunEvents, workflowRuns, workflows } from "./schema";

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
      return db.transaction(async (tx) => {
        // The owner and the one-origin rule are the port's contract (memory-store enforces both): the database's FK
        // covers "owner exists", but only this check refuses a hand-authored version inside a generated workflow (or the
        // reverse) — an invariant that must hold for every adapter, not just the one unit tests use.
        const [owner] = await tx
          .select({
            id: workflows.id,
            sourceStateMachine: workflows.sourceStateMachine,
            sourceEvent: workflows.sourceEvent,
          })
          .from(workflows)
          .where(and(eq(workflows.orgId, input.orgId), eq(workflows.id, input.workflowId)))
          .limit(1);
        if (!owner)
          throw new StorageError("workflow not found for document", {
            table: "workflow_documents",
            id: input.workflowId,
          });
        const ownerIsGenerated = owner.sourceStateMachine !== null && owner.sourceEvent !== null;
        if (input.source && !ownerIsGenerated)
          throw new StorageError("workflow family already has a hand-authored version", {
            table: "workflow_documents",
            id: input.workflowId,
          });
        if (!input.source && ownerIsGenerated)
          throw new StorageError("workflow family already has a compiled version", {
            table: "workflow_documents",
            id: input.workflowId,
          });
        const [row] = await tx
          .insert(workflowDocuments)
          .values({
            orgId: input.orgId,
            workflowId: input.workflowId,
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

    async listWorkflows(orgId) {
      const rows = await db
        .select()
        .from(workflows)
        .where(eq(workflows.orgId, orgId))
        .orderBy(desc(workflows.updatedAt), desc(workflows.id));
      return rows.map(toWorkflow);
    },

    async listWorkflowPage(orgId, page) {
      const where = and(
        eq(workflows.orgId, orgId),
        page.position
          ? sql`(${workflows.updatedAt}, ${workflows.id}) < (timestamptz 'epoch' + (${page.position[0]}::bigint * interval '1 microsecond'), ${page.position[1]}::uuid)`
          : undefined,
      );
      const rows = await db
        .select({
          ...getTableColumns(workflows),
          cursorUpdatedAt: sql<string>`((extract(epoch from ${workflows.updatedAt}) * 1000000)::bigint)::text`,
        })
        .from(workflows)
        .where(where)
        .orderBy(desc(workflows.updatedAt), desc(workflows.id))
        .limit(page.limit + 1);
      return rows.map(({ cursorUpdatedAt, ...row }) => ({
        ...toWorkflow(row),
        cursorUpdatedAt,
      }));
    },

    async getWorkflow(orgId, workflowId) {
      const [row] = await db
        .select()
        .from(workflows)
        .where(and(eq(workflows.orgId, orgId), eq(workflows.id, workflowId)))
        .limit(1);
      return row ? toWorkflow(row) : null;
    },

    async findWorkflowByOrigin(orgId, origin) {
      const [row] = await db
        .select()
        .from(workflows)
        .where(
          and(
            eq(workflows.orgId, orgId),
            eq(workflows.sourceStateMachine, origin.stateMachine),
            eq(workflows.sourceEvent, origin.event),
          ),
        )
        .limit(1);
      return row ? toWorkflow(row) : null;
    },

    async getWorkflowView(orgId, workflowId) {
      const [workflow] = await db
        .select()
        .from(workflows)
        .where(and(eq(workflows.orgId, orgId), eq(workflows.id, workflowId)))
        .limit(1);
      if (!workflow) return null;
      const versions = await db
        .select()
        .from(workflowDocuments)
        .where(
          and(eq(workflowDocuments.orgId, orgId), eq(workflowDocuments.workflowId, workflowId)),
        )
        .orderBy(desc(workflowDocuments.version));
      return { ...toWorkflow(workflow), versions: versions.map(toDefinition) };
    },

    async createWorkflow(input) {
      return db.transaction(async (tx) => {
        // The origin guard is per generated (machine, event) identity, under a lock on that key — never on a name:
        // display names repeat freely, so a name lock would serialize unrelated workflows and could not guard anything.
        if (input.source) {
          // The lock key is posted back to Postgres as a text parameter: NUL is not valid UTF-8 there, so the
          // composite key is JSON (injective and printable) rather than a \u0000-joined string.
          const originKey = JSON.stringify([input.source.stateMachine, input.source.event]);
          await tx.execute(
            sql`select pg_advisory_xact_lock(hashtext(${input.orgId}), hashtext(${originKey}))`,
          );
          const [existing] = await tx
            .select({ id: workflows.id })
            .from(workflows)
            .where(
              and(
                eq(workflows.orgId, input.orgId),
                eq(workflows.sourceStateMachine, input.source.stateMachine),
                eq(workflows.sourceEvent, input.source.event),
              ),
            )
            .limit(1);
          if (existing)
            throw new StorageError("generated workflow already exists for this origin", {
              table: "workflows",
              id: existing.id,
            });
        }
        const [workflow] = await tx
          .insert(workflows)
          .values({
            orgId: input.orgId,
            name: input.name,
            createdBy: input.createdBy,
            sourceStateMachine: input.source?.stateMachine ?? null,
            sourceEvent: input.source?.event ?? null,
            seedKey: input.seedKey ?? null,
          })
          .returning();
        if (!workflow)
          throw new StorageError("workflow insert returned no row", { table: "workflows" });
        const [draft] = await tx
          .insert(workflowDocuments)
          .values({
            orgId: input.orgId,
            workflowId: workflow.id,
            name: input.name,
            version: 1,
            status: "draft",
            document: input.document,
            createdBy: input.createdBy,
            sourceStateMachine: input.source?.stateMachine ?? null,
            sourceStateMachineVersion: input.source?.stateMachineVersion ?? null,
            sourceEvent: input.source?.event ?? null,
          })
          .returning();
        if (!draft)
          throw new StorageError("workflow draft insert returned no row", {
            table: "workflow_documents",
          });
        return { ...toWorkflow(workflow), versions: [toDefinition(draft)] };
      });
    },

    async saveDraft(orgId, workflowId, input) {
      return db.transaction(async (tx) => {
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtext(${orgId}), hashtext(${workflowId}))`,
        );
        const [workflow] = await tx
          .select()
          .from(workflows)
          .where(and(eq(workflows.orgId, orgId), eq(workflows.id, workflowId)))
          .limit(2);
        if (!workflow) return null;
        const nowAt = new Date();
        const found = await tx
          .select()
          .from(workflowDocuments)
          .where(
            and(
              eq(workflowDocuments.orgId, orgId),
              eq(workflowDocuments.workflowId, workflowId),
              eq(workflowDocuments.status, "draft"),
            ),
          )
          .limit(1);
        let draft = found[0];
        if (draft) {
          // S1: the single editable row is updated in place. A published row an old run pinned is never touched.
          const changed = await tx
            .update(workflowDocuments)
            .set({
              document: input.document,
              name: input.name,
              updatedAt: nowAt,
              ...(input.source
                ? {
                    sourceStateMachine: input.source.stateMachine,
                    sourceStateMachineVersion: input.source.stateMachineVersion,
                    sourceEvent: input.source.event,
                  }
                : {}),
            })
            .where(and(eq(workflowDocuments.id, draft.id), eq(workflowDocuments.status, "draft")))
            .returning({ id: workflowDocuments.id });
          // A concurrent publish froze the draft between the read and this update (it does not take the lock):
          // zero rows changed. The save is not lost — fall through and allocate a fresh working draft instead.
          if (changed.length === 0) draft = undefined;
        }
        if (!draft) {
          const [max] = await tx
            .select({ value: sql<number>`coalesce(max(${workflowDocuments.version}), 0)::int` })
            .from(workflowDocuments)
            .where(
              and(eq(workflowDocuments.orgId, orgId), eq(workflowDocuments.workflowId, workflowId)),
            );
          await tx.insert(workflowDocuments).values({
            orgId,
            workflowId,
            name: input.name,
            version: (max?.value ?? 0) + 1,
            status: "draft",
            document: input.document,
            createdBy: input.createdBy,
            sourceStateMachine: input.source?.stateMachine ?? null,
            sourceStateMachineVersion: input.source?.stateMachineVersion ?? null,
            sourceEvent: input.source?.event ?? null,
          });
        }
        await tx
          .update(workflows)
          .set({ name: input.name, updatedAt: nowAt })
          .where(eq(workflows.id, workflowId));
        const [updated] = await tx
          .select()
          .from(workflows)
          .where(eq(workflows.id, workflowId))
          .limit(1);
        const versions = await tx
          .select()
          .from(workflowDocuments)
          .where(eq(workflowDocuments.workflowId, workflowId))
          .orderBy(desc(workflowDocuments.version));
        return updated ? { ...toWorkflow(updated), versions: versions.map(toDefinition) } : null;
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
        .orderBy(desc(workflowDocuments.updatedAt));
      return rows.map(toDefinition);
    },

    async markPublished(orgId, id, at) {
      return db.transaction(async (tx) => {
        const [owner] = await tx
          .select({ workflowId: workflowDocuments.workflowId })
          .from(workflowDocuments)
          .where(and(eq(workflowDocuments.orgId, orgId), eq(workflowDocuments.id, id)))
          .limit(1);
        if (!owner) return null;
        // The same (org, workflow) lock saveDraft takes: a publish and a save of the same workflow cannot interleave,
        // so the row frozen is a row a save finished writing, and a save after the freeze starts a new draft.
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtext(${orgId}), hashtext(${owner.workflowId}))`,
        );
        const [row] = await tx
          .update(workflowDocuments)
          .set({ status: "published", publishedAt: at, updatedAt: at })
          .where(
            and(
              eq(workflowDocuments.orgId, orgId),
              eq(workflowDocuments.id, id),
              inArray(workflowDocuments.status, [...PUBLISHABLE_DOCUMENT_STATUSES]),
            ),
          )
          .returning();
        return row ? toDefinition(row) : null;
      });
    },

    async listDocumentVersions(orgId, workflowId) {
      const rows = await db
        .select({
          id: workflowDocuments.id,
          orgId: workflowDocuments.orgId,
          workflowId: workflowDocuments.workflowId,
          name: workflowDocuments.name,
          version: workflowDocuments.version,
          status: workflowDocuments.status,
          publishedAt: workflowDocuments.publishedAt,
        })
        .from(workflowDocuments)
        .where(
          and(eq(workflowDocuments.orgId, orgId), eq(workflowDocuments.workflowId, workflowId)),
        )
        .orderBy(desc(workflowDocuments.version));
      return rows.map((row) => ({
        ...row,
        status: row.status as WorkflowDocumentStatus,
      }));
    },

    async markRetired(orgId, id) {
      const [row] = await db
        .update(workflowDocuments)
        .set({ status: "archived" })
        .where(
          and(
            eq(workflowDocuments.orgId, orgId),
            eq(workflowDocuments.id, id),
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
          ...(input.id ? { id: input.id } : {}),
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
          parentRunId: input.parentRunId ?? null,
          parentStepId: input.parentStepId ?? null,
          actorPermissions: [...(input.actorPermissions ?? [])],
        })
        .returning();
      if (!row)
        throw new StorageError("workflow run insert returned no row", { table: "workflow_runs" });
      return toRun(row);
    },

    async listRuns(orgId, filter, page) {
      const position = page.position;
      const where = and(
        eq(workflowRuns.orgId, orgId),
        filter.workflowId ? eq(workflowRuns.workflowId, filter.workflowId) : undefined,
        filter.status ? eq(workflowRuns.status, filter.status) : undefined,
        // Row-value keyset over the exact same order as `orderBy` below. The boundary values come
        // from the cursor position, so deleting/changing the boundary row cannot break the next
        // page, and PostgreSQL's microsecond `started_at` precision is preserved.
        position
          ? sql`(${workflowRuns.startedAt}, ${workflowRuns.id}) < (timestamptz 'epoch' + (${position[0]}::bigint * interval '1 microsecond'), ${position[1]}::uuid)`
          : undefined,
      );
      const rows = await db
        .select({
          id: workflowRuns.id,
          orgId: workflowRuns.orgId,
          workflowId: workflowRuns.workflowId,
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
          cursorMicros: sql<string>`((extract(epoch from ${workflowRuns.startedAt}) * 1000000)::bigint)::text`,
        })
        .from(workflowRuns)
        .where(where)
        .orderBy(desc(workflowRuns.startedAt), desc(workflowRuns.id))
        // The extra row is what makes `nextCursor` factual: only the service slices to `limit`.
        .limit(page.limit + 1);
      return rows.map(({ cursorMicros, ...row }) => ({ ...row, cursorStartedAt: cursorMicros }));
    },

    async countRuns(orgId, filter) {
      const [counted] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(workflowRuns)
        .where(
          and(
            eq(workflowRuns.orgId, orgId),
            filter.workflowId ? eq(workflowRuns.workflowId, filter.workflowId) : undefined,
            filter.status ? eq(workflowRuns.status, filter.status) : undefined,
          ),
        );
      return counted?.count ?? 0;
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

    async saveTerminalRun(run) {
      const detached = detachWorkflowRunSpan(run.facts);
      // One conditional UPDATE from non-terminal: the CTE captures the span ref this write removes
      // from the stored row, the update writes the stripped facts, and only a returned row (this
      // writer won the terminal transition) reports the ref to close.
      const result = await db.execute(sql`
        with target as (
          select id, facts->'__trace'->'spanRef' as span_ref
          from workflow_runs
          where id = ${run.id}
            and org_id = ${run.orgId}
            and status not in (${sql.raw(quotedTerminalStatuses())})
            and (${run.leaseToken}::text is null or lease_token = ${run.leaseToken})
          for update
        )
        update workflow_runs r set
          status = ${run.status},
          current_step = ${run.currentStep},
          facts = ${JSON.stringify(detached.facts)}::jsonb,
          next_step_at = ${run.nextStepAt ? run.nextStepAt.toISOString() : null},
          awaited_event = ${run.awaitedEvent ? JSON.stringify(run.awaitedEvent) : null}::jsonb,
          attempt = ${run.attempt},
          step_count = ${run.stepCount},
          finished_at = ${run.finishedAt ? run.finishedAt.toISOString() : null},
          error = ${run.error}
        from target
        where r.id = target.id
        returning r.*, target.span_ref as _span_ref
      `);
      const rows = rawRows(result);
      const row = rows[0];
      if (!row) return { written: false };
      const spanRef = parseStoredRunSpanRef(row._span_ref) ?? detached.spanRef;
      return {
        written: true,
        row: toRunFromRaw(row),
        ...(spanRef ? { spanRef } : {}),
      };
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
      // One statement, so the claim is atomic. The window ranks each tenant's due runs (oldest-due
      // within a tenant); the locking select joins the base rows, orders by rank then due time,
      // then applies LIMIT with FOR UPDATE SKIP LOCKED. Locking in the same select is what lets a
      // second worker skip rows the first worker holds and still take the next ones — a LIMIT
      // inside a nested id-list would make both workers skip the same top-N and miss that work.
      const result = await db.execute(sql`
        update workflow_runs set
          status = 'running',
          lease_token = ${token},
          lease_expires_at = ${leaseIso}
        where id in (
          select r.id
          from (
            select id,
                   org_id,
                   row_number() over (
                     partition by org_id order by next_step_at asc, started_at asc
                   ) as tenant_rank
            from workflow_runs
            where status = 'waiting' and next_step_at is not null and next_step_at <= ${nowIso}
          ) ranked
          join workflow_runs r on r.id = ranked.id
          where ranked.tenant_rank <= ${perTenantCap}
            -- Recheck the base row at lock time: under READ COMMITTED another sweeper may have
            -- committed waiting -> running after the rank snapshot. Without these predicates
            -- EvalPlanQual can accept the stale join and overwrite that worker's lease.
            and r.status = 'waiting'
            and r.next_step_at is not null
            and r.next_step_at <= ${nowIso}
          order by ranked.tenant_rank asc,
                   r.next_step_at asc,
                   r.started_at asc,
                   ranked.org_id asc,
                   r.id asc
          limit ${limit}
          for update of r skip locked
        )
        returning *
      `);
      return rawRows(result).map(toRunFromRaw);
    },

    async releaseClaim(orgId, id, leaseToken, resumeAt) {
      const result = await db.execute(sql`
        update workflow_runs set
          status = 'waiting',
          lease_token = null,
          lease_expires_at = null,
          next_step_at = ${resumeAt.toISOString()}
        where id = ${id} and org_id = ${orgId}
          and status = 'running' and lease_token = ${leaseToken}
        returning id
      `);
      return rawRows(result).length > 0;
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
        with target as (
          select id, facts->'__trace'->'spanRef' as span_ref
          from workflow_runs
          where id = ${id} and org_id = ${orgId} and status not in (${sql.raw(quotedTerminalStatuses())})
          for update
        )
        update workflow_runs r set
          status = 'cancelled',
          current_step = null,
          next_step_at = null,
          awaited_event = null,
          lease_token = null,
          lease_expires_at = null,
          finished_at = ${at.toISOString()},
          facts = case
            when jsonb_exists(r.facts, '__trace') and jsonb_typeof(r.facts->'__trace') = 'object'
              then jsonb_set(r.facts, '{__trace}', (r.facts->'__trace') - 'spanRef', true)
            else r.facts
          end
        from target
        where r.id = target.id
        returning r.*, target.span_ref as _span_ref
      `);
      const rows = rawRows(result);
      const row = rows[0];
      if (!row) return { written: false };
      const spanRef = parseStoredRunSpanRef(row._span_ref);
      return {
        written: true,
        row: toRunFromRaw(row),
        ...(spanRef ? { spanRef } : {}),
      };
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
          parkedOnAgent: sql<number>`count(*) filter (
            where ${workflowRuns.nextStepAt} is null
              and ${workflowRuns.awaitedEvent} is null
              and jsonb_exists(${workflowRuns.facts}, ${AGENT_LINK_FACT})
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
        parkedOnAgent: row?.parkedOnAgent ?? 0,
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

    async listWaitingForEvent(orgId, event, correlationKey, limit, workflowId = null) {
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
            workflowId === null ? sql`true` : eq(workflowRuns.workflowId, workflowId),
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

    async listParkedAgentParents(limit) {
      // The parent side of an agent park is the reserved `__agent[stepId]` link; the child is an
      // `agent_tasks` row the workflow store cannot join. The service re-reads it through the
      // agent-step port and settles only terminal/gone children.
      const result = await db.execute(sql`
        select p.* from workflow_runs p
        where p.status = 'waiting'
          and p.awaited_event is null
          and p.current_step is not null
          and jsonb_exists(p.facts, ${AGENT_LINK_FACT})
          and p.facts->${AGENT_LINK_FACT}->p.current_step is not null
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
    workflowId: String(row.workflow_id),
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

type WorkflowDbRow = typeof workflows.$inferSelect;

/** The workflow item row (display name free, duplicates allowed; id is the identity). */
function toWorkflow(row: WorkflowDbRow): WorkflowRow {
  return {
    id: row.id,
    orgId: row.orgId,
    name: row.name,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    source:
      row.sourceStateMachine !== null && row.sourceEvent !== null
        ? { stateMachine: row.sourceStateMachine, event: row.sourceEvent }
        : null,
    seedKey: row.seedKey ?? null,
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
    workflowId: row.workflowId,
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
    workflowId: row.workflowId,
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
