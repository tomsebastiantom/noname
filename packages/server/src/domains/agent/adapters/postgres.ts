import {
  and,
  asc,
  desc,
  eq,
  getTableColumns,
  gte,
  inArray,
  isNull,
  lt,
  or,
  sql,
} from "drizzle-orm";
import type { Database } from "../../../drizzle";
import { StorageError } from "../../../kernel/errors/domain-error";
import { APPROVAL_PARK_OUTPUT_KEY } from "../approval-park";
import type { AgentDraftDTO, AgentDraftStorage } from "../draft/ports";
import type { AgentKillSwitchDTO, AgentKillSwitchStorage } from "../kill-switch/ports";
import type {
  AgentTaskDTO,
  AgentTaskOutcome,
  AgentTaskStorage,
  ApprovalParkRecord,
  TaskAuditRecord,
  ToolApprovalDTO,
} from "../ports";
import {
  agentApprovals,
  agentDrafts,
  agentKillSwitches,
  agentTasks,
  registeredAgents,
} from "../schema";

type AgentTaskRow = typeof agentTasks.$inferSelect;
type AgentDraftRow = typeof agentDrafts.$inferSelect;

function taskPatch(patch: Partial<AgentTaskDTO>): Partial<typeof agentTasks.$inferInsert> {
  const set: Partial<typeof agentTasks.$inferInsert> = {
    updated_at: new Date(),
  };
  if (patch.status !== undefined) {
    set.status = patch.status;
    // Starting a run starts its lease: the heartbeat is what a reclaimer reads.
    if (patch.status === "running") set.heartbeatAt = new Date();
  }
  if (patch.output !== undefined) set.output = patch.output as Record<string, unknown> | null;
  if (patch.error !== undefined) set.error = patch.error;
  if (patch.model !== undefined) set.model = patch.model;
  if (patch.tokens !== undefined) set.tokens = patch.tokens;
  if (patch.usageBudgetState !== undefined) set.usageBudgetState = patch.usageBudgetState;
  if (patch.killSwitch !== undefined) set.killSwitch = patch.killSwitch;
  if (patch.approvedBy !== undefined) {
    set.approvedActorType = patch.approvedBy?.actorType ?? null;
    set.approvedActorId = patch.approvedBy?.actorId ?? null;
    set.approvedOnBehalfOf = patch.approvedBy?.onBehalfOf ?? null;
    set.approvedAt = patch.approvedBy?.at ?? null;
  }
  if (patch.rejectedBy !== undefined) {
    set.rejectedActorType = patch.rejectedBy?.actorType ?? null;
    set.rejectedActorId = patch.rejectedBy?.actorId ?? null;
    set.rejectedOnBehalfOf = patch.rejectedBy?.onBehalfOf ?? null;
    set.rejectedAt = patch.rejectedBy?.at ?? null;
  }
  return set;
}

function outcomeOutput(
  existing: Record<string, unknown> | null | undefined,
  outcome: AgentTaskOutcome,
): Record<string, unknown> {
  return {
    ...(existing ?? {}),
    __agentOutcome: outcome,
  };
}

/**
 * The agent domain's Postgres storage: one adapter, three focused ports.
 *
 * The composition root already builds one instance for the agent domain, and the worker needs tasks, drafts and
 * kill switches in the same job. Composing the ports here keeps each interface narrow while the adapter satisfies
 * the union, so `bootstrap.ts` passes one object and no caller holds a database handle.
 */
export type AgentDomainStorage = AgentTaskStorage & AgentDraftStorage & AgentKillSwitchStorage;

export function createPostgresAgentTaskStorage(db: Database): AgentDomainStorage {
  return {
    async create(_orgId, input) {
      const [row] = await db
        .insert(agentTasks)
        .values({
          id: input.id,
          orgId: input.orgId,
          type: input.type,
          status: input.status,
          prompt: input.prompt,
          input: input.input as Record<string, unknown>,
          output: input.output as Record<string, unknown> | null,
          error: input.error,
          model: input.model,
          tokens: input.tokens,
          createdActorType: input.createdBy?.actorType ?? null,
          createdActorId: input.createdBy?.actorId ?? null,
          createdOnBehalfOf: input.createdBy?.onBehalfOf ?? null,
          approvedActorType: input.approvedBy?.actorType ?? null,
          approvedActorId: input.approvedBy?.actorId ?? null,
          approvedOnBehalfOf: input.approvedBy?.onBehalfOf ?? null,
          approvedAt: input.approvedBy?.at ?? null,
          rejectedActorType: input.rejectedBy?.actorType ?? null,
          rejectedActorId: input.rejectedBy?.actorId ?? null,
          rejectedOnBehalfOf: input.rejectedBy?.onBehalfOf ?? null,
          rejectedAt: input.rejectedBy?.at ?? null,
          registeredAgentId: input.registeredAgentId,
          created_at: input.createdAt,
          updated_at: input.updatedAt,
        })
        .returning();
      if (!row) throw new StorageError("Failed to create agent task");
      return mapTask(row);
    },

    async findById(orgId, id) {
      const [row] = await db
        .select()
        .from(agentTasks)
        .where(and(eq(agentTasks.orgId, orgId), eq(agentTasks.id, id)));
      return row ? mapTask(row) : null;
    },

    async list(orgId, filters = {}, page) {
      if (filters.registeredAgentIds?.length === 0) return [];
      const conditions = [eq(agentTasks.orgId, orgId)];
      if (filters.status) conditions.push(eq(agentTasks.status, filters.status));
      if (filters.type) conditions.push(eq(agentTasks.type, filters.type));
      if (filters.registeredAgentIds?.length) {
        conditions.push(inArray(agentTasks.registeredAgentId, filters.registeredAgentIds));
      }
      if (filters.ownerUserId) {
        // Owner scoping is a query predicate, so it runs before the page boundary. The subquery is
        // tenant-scoped too: an agent id from another org must never make its tasks visible.
        conditions.push(
          inArray(
            agentTasks.registeredAgentId,
            db
              .select({ id: registeredAgents.id })
              .from(registeredAgents)
              .where(
                and(
                  eq(registeredAgents.orgId, orgId),
                  eq(registeredAgents.ownerUserId, filters.ownerUserId),
                ),
              ),
          ),
        );
      }
      if (filters.targetLayoutDocumentId) {
        conditions.push(
          sql`${agentTasks.input}->>'targetLayoutDocumentId' = ${filters.targetLayoutDocumentId}`,
        );
      }
      if (page.position) {
        conditions.push(
          sql`(${agentTasks.created_at}, ${agentTasks.id}) < (${page.position[0]}::timestamp, ${page.position[1]}::uuid)`,
        );
      }
      const rows = await db
        .select({
          ...getTableColumns(agentTasks),
          cursorCreatedAt: sql<string>`to_char(${agentTasks.created_at}, 'YYYY-MM-DD"T"HH24:MI:SS.US')`,
        })
        .from(agentTasks)
        .where(and(...conditions))
        .orderBy(desc(agentTasks.created_at), desc(agentTasks.id))
        .limit(page.limit + 1);
      return rows.map((row) => ({ ...mapTask(row), cursorCreatedAt: row.cursorCreatedAt }));
    },

    async update(orgId, id, patch) {
      const [row] = await db
        .update(agentTasks)
        .set(taskPatch(patch))
        .where(and(eq(agentTasks.orgId, orgId), eq(agentTasks.id, id)))
        .returning();
      if (!row) throw new StorageError("Failed to update agent task");
      return mapTask(row);
    },

    async claimPending(orgId, id) {
      const now = new Date();
      const [row] = await db
        .update(agentTasks)
        .set({ status: "running", heartbeatAt: now, updated_at: now })
        .where(
          and(eq(agentTasks.orgId, orgId), eq(agentTasks.id, id), eq(agentTasks.status, "pending")),
        )
        .returning();
      return row ? mapTask(row) : null;
    },

    async updateRunning(orgId, id, patch) {
      const [row] = await db
        .update(agentTasks)
        .set(taskPatch(patch))
        .where(
          and(eq(agentTasks.orgId, orgId), eq(agentTasks.id, id), eq(agentTasks.status, "running")),
        )
        .returning();
      return row ? mapTask(row) : null;
    },

    async failActive(orgId, id, patch) {
      const [row] = await db
        .update(agentTasks)
        .set(taskPatch(patch))
        .where(
          and(
            eq(agentTasks.orgId, orgId),
            eq(agentTasks.id, id),
            inArray(agentTasks.status, ["pending", "running"]),
          ),
        )
        .returning();
      return row ? mapTask(row) : null;
    },

    async heartbeat(orgId, id) {
      await db
        .update(agentTasks)
        .set({ heartbeatAt: new Date(), updated_at: new Date() })
        .where(and(eq(agentTasks.orgId, orgId), eq(agentTasks.id, id)));
    },

    async sumTokensSince(orgId, since) {
      const [row] = await db
        .select({ total: sql<string | null>`sum(${agentTasks.tokens})` })
        .from(agentTasks)
        .where(and(eq(agentTasks.orgId, orgId), gte(agentTasks.created_at, since)));
      // No rows means no spend; sum() answers null and Number(null) is 0.
      return Number(row?.total ?? 0);
    },

    async sumTokensSinceForAgentType(orgId, since, agentType) {
      // The type is the registration's, so the join is the truth: a task row never carries a type of its own and a
      // second copy could disagree. An unregistered/legacy run contributes to no type, which is the honest answer.
      const [row] = await db
        .select({ total: sql<string | null>`sum(${agentTasks.tokens})` })
        .from(agentTasks)
        .innerJoin(registeredAgents, eq(registeredAgents.id, agentTasks.registeredAgentId))
        .where(
          and(
            eq(agentTasks.orgId, orgId),
            gte(agentTasks.created_at, since),
            eq(registeredAgents.orgId, orgId),
            eq(registeredAgents.agentType, agentType),
          ),
        );
      return Number(row?.total ?? 0);
    },

    async parkForApproval(orgId, taskId, tools, park?: ApprovalParkRecord) {
      // The tools are recorded in the error so the admin surface has something to explain the wait with; the status is what makes the run visibly parked.
      // CAS from `running`: a concurrent cancel/timeout wins and no late approval can revive it.
      const rows = await db
        .update(agentTasks)
        .set({
          status: "awaiting_approval",
          error: `Awaiting approval for: ${tools.join(", ")}`,
          updated_at: new Date(),
          // AR-T1: the parked model tool calls + their trace refs live under one reserved output key;
          // merged into the existing output so a progress snapshot and other keys survive the park.
          ...(park
            ? {
                output: sql`jsonb_set(coalesce(${agentTasks.output}, '{}'::jsonb), ARRAY[${APPROVAL_PARK_OUTPUT_KEY}], ${JSON.stringify(park)}::jsonb, true)`,
              }
            : {}),
        })
        .where(
          and(
            eq(agentTasks.orgId, orgId),
            eq(agentTasks.id, taskId),
            eq(agentTasks.status, "running"),
          ),
        )
        .returning({ id: agentTasks.id });
      return rows.length > 0;
    },

    async resumeFromApproval(orgId, taskId) {
      // Only a parked run resumes; a completed one is not revived by a late decision. Returning the row (not void)
      // lets the caller re-enqueue the job exactly when the transition happened.
      const [row] = await db
        .update(agentTasks)
        .set({ status: "pending", error: null, updated_at: new Date() })
        .where(
          and(
            eq(agentTasks.orgId, orgId),
            eq(agentTasks.id, taskId),
            eq(agentTasks.status, "awaiting_approval"),
          ),
        )
        .returning();
      return row ? mapTask(row) : null;
    },

    async cancelActive(orgId, taskId, error, outcome) {
      // One conditional update: a child that already completed/failed is terminal and a late
      // cancel (parent timeout/cancel raced with completion) must not overwrite its outcome.
      const existing = await db
        .select({ output: agentTasks.output })
        .from(agentTasks)
        .where(and(eq(agentTasks.orgId, orgId), eq(agentTasks.id, taskId)))
        .limit(1);
      const currentOutput = (existing[0]?.output ?? null) as Record<string, unknown> | null;
      const set: Partial<typeof agentTasks.$inferInsert> = {
        status: "failed",
        error,
        updated_at: new Date(),
        ...(outcome ? { output: outcomeOutput(currentOutput, outcome) } : {}),
      };
      const [row] = await db
        .update(agentTasks)
        .set(set)
        .where(
          and(
            eq(agentTasks.orgId, orgId),
            eq(agentTasks.id, taskId),
            inArray(agentTasks.status, ["pending", "running", "awaiting_approval"]),
          ),
        )
        .returning();
      return row ? mapTask(row) : null;
    },

    async recordToolApproval(input) {
      // One decision per (task, tool): a later decision replaces an earlier one rather than stacking grants.
      const [row] = await db
        .insert(agentApprovals)
        .values({
          orgId: input.orgId,
          taskId: input.taskId,
          tool: input.tool,
          decision: input.decision,
          reason: input.reason ?? null,
          actorId: input.actorId,
        })
        .onConflictDoUpdate({
          target: [agentApprovals.taskId, agentApprovals.tool],
          set: {
            decision: input.decision,
            reason: input.reason ?? null,
            actorId: input.actorId,
            createdAt: new Date(),
          },
        })
        .returning();
      if (!row) throw new StorageError("Failed to record tool approval");
      return mapApproval(row);
    },

    async findToolApproval(orgId, taskId, tool) {
      const [row] = await db
        .select()
        .from(agentApprovals)
        .where(
          and(
            eq(agentApprovals.orgId, orgId),
            eq(agentApprovals.taskId, taskId),
            eq(agentApprovals.tool, tool),
          ),
        )
        .limit(1);
      return row ? mapApproval(row) : null;
    },

    async approvedTools(orgId, taskId) {
      const rows = await db
        .select()
        .from(agentApprovals)
        .where(
          and(
            eq(agentApprovals.orgId, orgId),
            eq(agentApprovals.taskId, taskId),
            eq(agentApprovals.decision, "approved"),
          ),
        );
      return rows.map((row) => row.tool);
    },

    async listToolApprovals(orgId, taskId, page) {
      const conditions = [eq(agentApprovals.orgId, orgId), eq(agentApprovals.taskId, taskId)];
      if (page.position) {
        conditions.push(
          sql`(${agentApprovals.createdAt}, ${agentApprovals.id}) < (${page.position[0]}::timestamp, ${page.position[1]}::uuid)`,
        );
      }
      const rows = await db
        .select({
          ...getTableColumns(agentApprovals),
          cursorCreatedAt: sql<string>`to_char(${agentApprovals.createdAt}, 'YYYY-MM-DD"T"HH24:MI:SS.US')`,
        })
        .from(agentApprovals)
        .where(and(...conditions))
        .orderBy(desc(agentApprovals.createdAt), desc(agentApprovals.id))
        .limit(page.limit + 1);
      return rows.map((row) => ({ ...mapApproval(row), cursorCreatedAt: row.cursorCreatedAt }));
    },

    async rejectedTools(orgId, taskId, tools) {
      if (tools.length === 0) return [];
      const rows = await db
        .select({ tool: agentApprovals.tool })
        .from(agentApprovals)
        .where(
          and(
            eq(agentApprovals.orgId, orgId),
            eq(agentApprovals.taskId, taskId),
            eq(agentApprovals.decision, "rejected"),
            inArray(agentApprovals.tool, [...tools]),
          ),
        );
      return rows.map((row) => row.tool);
    },

    async reclaimStale(olderThan, limit = 50) {
      // One statement, so two reclaimers racing cannot both win the same row: the `running` condition is evaluated by the database under the row lock.
      const rows = await db
        .update(agentTasks)
        .set({ status: "pending", updated_at: new Date() })
        .where(and(eq(agentTasks.status, "running"), lt(agentTasks.heartbeatAt, olderThan)))
        .returning();
      return rows.slice(0, limit).map(mapTask);
    },

    // ---- Drafts (F1) ----

    async createDraft(_orgId, input) {
      const [row] = await db
        .insert(agentDrafts)
        .values({
          id: input.id,
          orgId: input.orgId,
          taskId: input.taskId,
          registeredAgentId: input.registeredAgentId,
          agentType: input.agentType,
          kind: input.kind,
          status: input.status,
          summary: input.summary,
          payload: input.payload,
          baseHash: input.baseHash,
          appliedRef: input.appliedRef,
          createdActorType: input.createdBy?.actorType ?? null,
          createdActorId: input.createdBy?.actorId ?? null,
          createdOnBehalfOf: input.createdBy?.onBehalfOf ?? null,
          approvedActorType: input.approvedBy?.actorType ?? null,
          approvedActorId: input.approvedBy?.actorId ?? null,
          approvedOnBehalfOf: input.approvedBy?.onBehalfOf ?? null,
          approvedAt: input.approvedBy?.at ?? null,
          appliedActorType: input.appliedBy?.actorType ?? null,
          appliedActorId: input.appliedBy?.actorId ?? null,
          appliedOnBehalfOf: input.appliedBy?.onBehalfOf ?? null,
          appliedAt: input.appliedBy?.at ?? null,
          rejectedActorType: input.rejectedBy?.actorType ?? null,
          rejectedActorId: input.rejectedBy?.actorId ?? null,
          rejectedOnBehalfOf: input.rejectedBy?.onBehalfOf ?? null,
          rejectedAt: input.rejectedBy?.at ?? null,
          createdAt: input.createdAt,
          updatedAt: input.updatedAt,
        })
        .returning();
      if (!row) throw new StorageError("Failed to create agent draft");
      return mapDraft(row);
    },

    async findDraftById(orgId, id) {
      const [row] = await db
        .select()
        .from(agentDrafts)
        .where(and(eq(agentDrafts.orgId, orgId), eq(agentDrafts.id, id)));
      return row ? mapDraft(row) : null;
    },

    async listDrafts(orgId, filters = {}, page) {
      if (filters.registeredAgentIds?.length === 0) return [];
      const conditions = [eq(agentDrafts.orgId, orgId)];
      if (filters.status) conditions.push(eq(agentDrafts.status, filters.status));
      if (filters.kind) conditions.push(eq(agentDrafts.kind, filters.kind));
      if (filters.taskId) conditions.push(eq(agentDrafts.taskId, filters.taskId));
      if (filters.registeredAgentIds?.length) {
        conditions.push(inArray(agentDrafts.registeredAgentId, filters.registeredAgentIds));
      }
      if (filters.ownerUserId) {
        conditions.push(
          inArray(
            agentDrafts.registeredAgentId,
            db
              .select({ id: registeredAgents.id })
              .from(registeredAgents)
              .where(
                and(
                  eq(registeredAgents.orgId, orgId),
                  eq(registeredAgents.ownerUserId, filters.ownerUserId),
                ),
              ),
          ),
        );
      }
      if (page.position) {
        conditions.push(
          sql`(${agentDrafts.createdAt}, ${agentDrafts.id}) < (${page.position[0]}::timestamp, ${page.position[1]}::uuid)`,
        );
      }
      const rows = await db
        .select({
          ...getTableColumns(agentDrafts),
          cursorCreatedAt: sql<string>`to_char(${agentDrafts.createdAt}, 'YYYY-MM-DD"T"HH24:MI:SS.US')`,
        })
        .from(agentDrafts)
        .where(and(...conditions))
        .orderBy(desc(agentDrafts.createdAt), desc(agentDrafts.id))
        .limit(page.limit + 1);
      return rows.map((row) => ({ ...mapDraft(row), cursorCreatedAt: row.cursorCreatedAt }));
    },

    async updateDraft(orgId, id, patch, expected) {
      const set: Partial<typeof agentDrafts.$inferInsert> = { updatedAt: new Date() };
      if (patch.status !== undefined) set.status = patch.status;
      if (patch.appliedRef !== undefined) set.appliedRef = patch.appliedRef;
      if (patch.baseHash !== undefined) set.baseHash = patch.baseHash;
      if (patch.approvedBy !== undefined) {
        set.approvedActorType = patch.approvedBy?.actorType ?? null;
        set.approvedActorId = patch.approvedBy?.actorId ?? null;
        set.approvedOnBehalfOf = patch.approvedBy?.onBehalfOf ?? null;
        set.approvedAt = patch.approvedBy?.at ?? null;
      }
      if (patch.appliedBy !== undefined) {
        set.appliedActorType = patch.appliedBy?.actorType ?? null;
        set.appliedActorId = patch.appliedBy?.actorId ?? null;
        set.appliedOnBehalfOf = patch.appliedBy?.onBehalfOf ?? null;
        set.appliedAt = patch.appliedBy?.at ?? null;
      }
      if (patch.rejectedBy !== undefined) {
        set.rejectedActorType = patch.rejectedBy?.actorType ?? null;
        set.rejectedActorId = patch.rejectedBy?.actorId ?? null;
        set.rejectedOnBehalfOf = patch.rejectedBy?.onBehalfOf ?? null;
        set.rejectedAt = patch.rejectedBy?.at ?? null;
      }
      const conditions = [
        eq(agentDrafts.orgId, orgId),
        eq(agentDrafts.id, id),
        inArray(agentDrafts.status, expected.statuses),
      ];
      if (expected.unclaimed) conditions.push(isNull(agentDrafts.applyClaimId));
      const [row] = await db
        .update(agentDrafts)
        .set(set)
        .where(and(...conditions))
        .returning();
      // Null, not a throw: a lost compare-and-swap is a 409 for the caller, not a storage failure.
      return row ? mapDraft(row) : null;
    },

    async claimDraftApply(orgId, id, claimId, staleBefore) {
      // One statement carries the status gate and the claim rule. Without a stale window only an unclaimed draft
      // matches; with one, only a claim older than the window may be replaced. A live claim can never be stolen.
      const claimable =
        staleBefore === null
          ? isNull(agentDrafts.applyClaimId)
          : or(isNull(agentDrafts.applyClaimId), lt(agentDrafts.applyClaimedAt, staleBefore));
      const [row] = await db
        .update(agentDrafts)
        .set({ applyClaimId: claimId, applyClaimedAt: new Date(), updatedAt: new Date() })
        .where(
          and(
            eq(agentDrafts.orgId, orgId),
            eq(agentDrafts.id, id),
            inArray(agentDrafts.status, ["approved"]),
            claimable,
          ),
        )
        .returning();
      return row ? mapDraft(row) : null;
    },

    async completeDraftApply(orgId, id, claimId, patch) {
      const [row] = await db
        .update(agentDrafts)
        .set({
          status: "applied",
          appliedRef: patch.appliedRef,
          appliedActorType: patch.appliedBy.actorType,
          appliedActorId: patch.appliedBy.actorId,
          appliedOnBehalfOf: patch.appliedBy.onBehalfOf ?? null,
          appliedAt: patch.appliedBy.at,
          applyClaimId: null,
          applyClaimedAt: null,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(agentDrafts.orgId, orgId),
            eq(agentDrafts.id, id),
            eq(agentDrafts.applyClaimId, claimId),
            eq(agentDrafts.status, "approved"),
          ),
        )
        .returning();
      return row ? mapDraft(row) : null;
    },

    async releaseDraftApply(orgId, id, claimId) {
      // Only this caller's claim: a forced reclaim by another attempt must not be released by the loser.
      await db
        .update(agentDrafts)
        .set({ applyClaimId: null, applyClaimedAt: null, updatedAt: new Date() })
        .where(
          and(
            eq(agentDrafts.orgId, orgId),
            eq(agentDrafts.id, id),
            eq(agentDrafts.applyClaimId, claimId),
          ),
        );
    },

    async rejectOpenDraftsForTask(orgId, taskId, rejectedBy) {
      const rows = await db
        .update(agentDrafts)
        .set({
          status: "rejected",
          rejectedActorType: rejectedBy.actorType,
          rejectedActorId: rejectedBy.actorId,
          rejectedOnBehalfOf: rejectedBy.onBehalfOf ?? null,
          rejectedAt: rejectedBy.at,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(agentDrafts.orgId, orgId),
            eq(agentDrafts.taskId, taskId),
            inArray(agentDrafts.status, ["draft", "approved"]),
            isNull(agentDrafts.applyClaimId),
          ),
        )
        .returning();
      return rows.length;
    },

    // ---- Kill switches (F2) ----

    async getKillSwitch(orgId, scope, agentId) {
      const conditions = [eq(agentKillSwitches.orgId, orgId), eq(agentKillSwitches.scope, scope)];
      conditions.push(
        agentId === null
          ? isNull(agentKillSwitches.agentId)
          : eq(agentKillSwitches.agentId, agentId),
      );
      const [row] = await db
        .select()
        .from(agentKillSwitches)
        .where(and(...conditions));
      return row ? mapKillSwitch(row) : null;
    },

    async listKillSwitches(orgId, page) {
      const conditions = [eq(agentKillSwitches.orgId, orgId)];
      if (page.position) {
        conditions.push(
          sql`(${agentKillSwitches.scope} < ${page.position[0]} OR (${agentKillSwitches.scope} = ${page.position[0]} AND (${agentKillSwitches.createdAt}, ${agentKillSwitches.id}) > (${page.position[1]}::timestamp, ${page.position[2]}::uuid)))`,
        );
      }
      const rows = await db
        .select({
          ...getTableColumns(agentKillSwitches),
          cursorCreatedAt: sql<string>`to_char(${agentKillSwitches.createdAt}, 'YYYY-MM-DD"T"HH24:MI:SS.US')`,
        })
        .from(agentKillSwitches)
        .where(and(...conditions))
        .orderBy(
          desc(agentKillSwitches.scope),
          asc(agentKillSwitches.createdAt),
          asc(agentKillSwitches.id),
        )
        .limit(page.limit + 1);
      return rows.map((row) => ({
        ...mapKillSwitch(row),
        id: row.id,
        cursorCreatedAt: row.cursorCreatedAt,
      }));
    },

    async listActiveKillSwitches(orgId, agentIds) {
      if (agentIds.length === 0) return [];
      const rows = await db
        .select()
        .from(agentKillSwitches)
        .where(
          and(
            eq(agentKillSwitches.orgId, orgId),
            eq(agentKillSwitches.enabled, true),
            or(
              eq(agentKillSwitches.scope, "tenant"),
              inArray(agentKillSwitches.agentId, [...agentIds]),
            ),
          ),
        );
      return rows.map(mapKillSwitch);
    },

    async upsertKillSwitch(orgId, input) {
      const values = {
        orgId,
        scope: input.scope,
        agentId: input.scope === "agent" ? (input.agentId ?? null) : null,
        enabled: input.enabled,
        reason: input.reason ?? null,
        actorId: input.actorId,
        updatedAt: new Date(),
      };
      // The unique indexes are partial (Postgres treats NULLs as distinct), so the arbiter carries the same
      // predicate the index does; a plain target would not match a partial index.
      const [row] =
        input.scope === "agent"
          ? await db
              .insert(agentKillSwitches)
              .values(values)
              .onConflictDoUpdate({
                target: [agentKillSwitches.orgId, agentKillSwitches.agentId],
                targetWhere: sql`${agentKillSwitches.scope} = 'agent'`,
                set: {
                  enabled: values.enabled,
                  reason: values.reason,
                  actorId: values.actorId,
                  updatedAt: values.updatedAt,
                },
              })
              .returning()
          : await db
              .insert(agentKillSwitches)
              .values(values)
              .onConflictDoUpdate({
                target: agentKillSwitches.orgId,
                targetWhere: sql`${agentKillSwitches.scope} = 'tenant'`,
                set: {
                  enabled: values.enabled,
                  reason: values.reason,
                  actorId: values.actorId,
                  updatedAt: values.updatedAt,
                },
              })
              .returning();
      if (!row) throw new StorageError("Failed to save agent kill switch");
      return mapKillSwitch(row);
    },
  };
}

function mapAuditRecord(
  actorType: string | null,
  actorId: string | null,
  onBehalfOf: string | null,
  at: Date | null,
): TaskAuditRecord | null {
  if (!actorType || !actorId || !at) return null;
  return {
    actorType: actorType as TaskAuditRecord["actorType"],
    actorId,
    onBehalfOf,
    at,
  };
}

function mapApproval(row: typeof agentApprovals.$inferSelect): ToolApprovalDTO {
  return {
    id: row.id,
    taskId: row.taskId,
    tool: row.tool,
    decision: row.decision,
    reason: row.reason,
    actorId: row.actorId,
    createdAt: row.createdAt,
  };
}

function mapTask(row: AgentTaskRow): AgentTaskDTO {
  return {
    id: row.id,
    orgId: row.orgId,
    type: row.type,
    status: row.status,
    prompt: row.prompt,
    input: row.input as Record<string, unknown>,
    output: row.output as Record<string, unknown> | null,
    error: row.error,
    model: row.model,
    tokens: row.tokens,
    registeredAgentId: row.registeredAgentId,
    createdBy: mapAuditRecord(
      row.createdActorType,
      row.createdActorId,
      row.createdOnBehalfOf,
      row.created_at,
    ),
    approvedBy: mapAuditRecord(
      row.approvedActorType,
      row.approvedActorId,
      row.approvedOnBehalfOf,
      row.approvedAt,
    ),
    rejectedBy: mapAuditRecord(
      row.rejectedActorType,
      row.rejectedActorId,
      row.rejectedOnBehalfOf,
      row.rejectedAt,
    ),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    heartbeatAt: row.heartbeatAt ?? null,
    usageBudgetState: (row.usageBudgetState as AgentTaskDTO["usageBudgetState"]) ?? null,
    killSwitch: (row.killSwitch as AgentTaskDTO["killSwitch"]) ?? null,
  };
}

function mapDraft(row: AgentDraftRow): AgentDraftDTO {
  return {
    id: row.id,
    orgId: row.orgId,
    taskId: row.taskId,
    registeredAgentId: row.registeredAgentId,
    agentType: row.agentType,
    kind: row.kind,
    status: row.status,
    summary: row.summary,
    payload: row.payload as Record<string, unknown>,
    baseHash: row.baseHash,
    appliedRef: row.appliedRef,
    applyClaimedAt: row.applyClaimedAt ?? null,
    createdBy: mapAuditRecord(
      row.createdActorType,
      row.createdActorId,
      row.createdOnBehalfOf,
      row.createdAt,
    ),
    approvedBy: mapAuditRecord(
      row.approvedActorType,
      row.approvedActorId,
      row.approvedOnBehalfOf,
      row.approvedAt,
    ),
    appliedBy: mapAuditRecord(
      row.appliedActorType,
      row.appliedActorId,
      row.appliedOnBehalfOf,
      row.appliedAt,
    ),
    rejectedBy: mapAuditRecord(
      row.rejectedActorType,
      row.rejectedActorId,
      row.rejectedOnBehalfOf,
      row.rejectedAt,
    ),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function mapKillSwitch(row: typeof agentKillSwitches.$inferSelect): AgentKillSwitchDTO {
  return {
    orgId: row.orgId,
    scope: row.scope as AgentKillSwitchDTO["scope"],
    agentId: row.agentId,
    enabled: row.enabled,
    reason: row.reason,
    updatedBy: row.actorId,
    updatedAt: row.updatedAt,
  };
}
