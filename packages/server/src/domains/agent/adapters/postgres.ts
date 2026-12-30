import {
  and,
  asc,
  desc,
  eq,
  getTableColumns,
  inArray,
  isNull,
  lt,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import type { Database } from "../../../drizzle";
import {
  ConflictError,
  DomainError,
  NotFoundError,
  StorageError,
} from "../../../kernel/errors/domain-error";
import type { AgentDraftDTO, AgentDraftStorage } from "../draft/ports";
import type { AgentKillSwitchDTO, AgentKillSwitchStorage } from "../kill-switch/ports";
import type {
  AgentApprovalItemDTO,
  AgentApprovalRequestDTO,
  AgentReviewRequestDTO,
  AgentReviewQueueClassifiedEntry,
  AgentReviewQueueScope,
  AgentTaskDTO,
  AgentTaskOutcome,
  AgentTaskStorage,
  ApprovalParkInput,
  ApprovalResumeClaim,
  DecideApprovalRequestInput,
  DecideApprovalRequestResult,
  TaskAuditRecord,
} from "../ports";
import {
  agentApprovalItems,
  agentApprovalRequests,
  agentDrafts,
  agentKillSwitches,
  agentReviewRequests,
  agentTasks,
  registeredAgents,
} from "../schema";

type AgentTaskRow = typeof agentTasks.$inferSelect;
type AgentDraftRow = typeof agentDrafts.$inferSelect;

function rawRows<T>(result: unknown): T[] {
  if (
    result &&
    typeof result === "object" &&
    "rows" in result &&
    Array.isArray((result as { rows?: unknown }).rows)
  ) {
    return (result as { rows: T[] }).rows;
  }
  return Array.isArray(result) ? (result as T[]) : [];
}

/**
 * The one SQL classification projection for the reviewer queue. It decides viewer visibility,
 * resolved-in-substance exclusion and the section from the same draft-service-derived allowed-kind
 * set the page's per-draft projection uses. `position` is applied in the base request scan (raw
 * timestamptz/id columns) so keyset pages seek the review-request index; counts omit it and
 * aggregate the same CTE in SQL.
 */
function reviewQueueClassificationCte(
  scope: AgentReviewQueueScope,
  position: readonly [requestedAt: string, id: string] | null,
): SQL {
  const allowedKindsJson = JSON.stringify(scope.allowedDraftKinds);
  const keyset = position
    ? sql`AND (r.requested_at, r.id) < ((${position[0]}::timestamp AT TIME ZONE 'UTC'), ${position[1]}::uuid)`
    : sql``;
  return sql`
    WITH base AS (
      SELECT
        r.id,
        r.org_id,
        r.run_id,
        r.draft_ids,
        r.requested_by,
        r.requested_at,
        r.status,
        r.note,
        COALESCE(
          ${scope.canManage}::boolean OR (
            t.registered_agent_id IS NOT NULL AND a.owner_user_id = ${scope.viewerUserId}
          ),
          false
        ) AS can_review,
        COALESCE(
          t.created_actor_type = 'human' AND t.created_actor_id = ${scope.viewerUserId},
          false
        ) AS is_starter,
        sd.open_count,
        sd.draft_count,
        sd.approved_count,
        sd.disallowed_count
      FROM agent_review_requests r
      JOIN agent_tasks t ON t.id = r.run_id AND t.org_id = r.org_id
      LEFT JOIN registered_agents a ON a.id = t.registered_agent_id AND a.org_id = t.org_id
      CROSS JOIN LATERAL (
        SELECT
          count(*) FILTER (WHERE d.status IN ('draft', 'approved'))::int AS open_count,
          count(*) FILTER (WHERE d.status = 'draft')::int AS draft_count,
          count(*) FILTER (WHERE d.status = 'approved')::int AS approved_count,
          count(*) FILTER (
            WHERE d.status IN ('draft', 'approved')
              AND d.kind::text NOT IN (
                SELECT jsonb_array_elements_text(${allowedKindsJson}::jsonb)
              )
          )::int AS disallowed_count
        FROM agent_drafts d
        WHERE d.org_id = r.org_id
          AND d.task_id = r.run_id
          AND d.id::text IN (SELECT jsonb_array_elements_text(r.draft_ids))
      ) sd
      WHERE r.org_id = ${scope.orgId}
        AND r.status = 'open'
        ${keyset}
    ),
    classified AS (
      SELECT
        b.*,
        CASE
          WHEN b.can_review AND b.draft_count > 0 THEN 'needs_my_review'
          WHEN b.can_review
            AND b.open_count > 0
            AND b.approved_count = b.open_count
            AND b.disallowed_count = 0
            THEN 'ready_to_apply'
          ELSE 'waiting_on_someone_else'
        END AS section
      FROM base b
      WHERE (b.can_review OR b.is_starter) AND b.open_count > 0
    )
  `;
}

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
  if (patch.providerId !== undefined) set.providerId = patch.providerId;
  if (patch.credentialId !== undefined) set.credentialId = patch.credentialId;
  if (patch.funding !== undefined) set.funding = patch.funding;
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
          providerId: input.providerId,
          credentialId: input.credentialId,
          funding: input.funding,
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

    async parkForApproval(orgId, taskId, park: ApprovalParkInput) {
      const tools = [...new Set(park.items.map((item) => item.tool))];
      // One transaction: CAS `running → awaiting_approval`, then persist the request + its items.
      // A concurrent cancel/timeout wins the CAS and no request is written.
      return db.transaction(async (tx) => {
        const rows = await tx
          .update(agentTasks)
          .set({
            status: "awaiting_approval",
            error: `Awaiting approval for: ${tools.join(", ")}`,
            updated_at: new Date(),
          })
          .where(
            and(
              eq(agentTasks.orgId, orgId),
              eq(agentTasks.id, taskId),
              eq(agentTasks.status, "running"),
            ),
          )
          .returning({ id: agentTasks.id });
        if (rows.length === 0) return false;
        const [request] = await tx
          .insert(agentApprovalRequests)
          .values({
            orgId,
            taskId,
            runId: taskId,
            status: "pending",
            ...(park.expiresAt ? { expiresAt: park.expiresAt } : {}),
            traceId: park.traceContext?.traceId ?? null,
            spanId: park.traceContext?.spanId ?? null,
            traceRootRunId: park.traceContext?.rootRunId ?? null,
            traceParentRunId: park.traceContext?.parentRunId ?? null,
            createdBy: park.createdBy ?? null,
            // Existing jsonb column carries the resume state: transcript messages + cumulative
            // tool-call usage (no schema change for the action-ceiling continuity).
            transcript:
              park.transcript != null || park.toolCallsUsed !== undefined
                ? {
                    messages: park.transcript ?? [],
                    toolCallsUsed: Math.max(0, Math.floor(park.toolCallsUsed ?? 0)),
                  }
                : null,
          })
          .returning();
        if (!request) throw new StorageError("Failed to create approval request");
        const itemBase = Date.now();
        await tx.insert(agentApprovalItems).values(
          park.items.map((item, index) => ({
            requestId: request.id,
            orgId,
            taskId,
            tool: item.tool,
            toolCallId: item.toolCallId,
            argsHash: item.argsHash,
            args: item.args,
            argsPreview: item.argsPreview,
            effect: item.effect,
            decision: "pending" as const,
            // Explicit monotonic order: items are a batch, but the decision UI/read must be stable.
            createdAt: new Date(itemBase + index),
          })),
        );
        return true;
      });
    },

    async cancelActive(orgId, taskId, error, outcome) {
      // One conditional update: a child that already completed/failed is terminal and a late
      // cancel (parent timeout/cancel raced with completion) must not overwrite its outcome.
      return db.transaction(async (tx) => {
        const existing = await tx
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
        const [row] = await tx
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
        if (!row) return null;
        // A timeout/cancel while awaiting a decision expires/cancels the open request with the
        // task. Undecided items become `expired` (denied); no fabricated approval ids or spans.
        const terminal: "expired" | "cancelled" = error.startsWith("approval_timeout:")
          ? "expired"
          : "cancelled";
        const open = await tx
          .select({ id: agentApprovalRequests.id })
          .from(agentApprovalRequests)
          .where(
            and(
              eq(agentApprovalRequests.orgId, orgId),
              eq(agentApprovalRequests.taskId, taskId),
              inArray(agentApprovalRequests.status, ["pending", "partially_decided"]),
            ),
          )
          .for("update");
        if (open.length > 0) {
          const ids = open.map((entry) => entry.id);
          await tx
            .update(agentApprovalItems)
            .set({ decision: "expired" })
            .where(
              and(
                inArray(agentApprovalItems.requestId, ids),
                eq(agentApprovalItems.decision, "pending"),
              ),
            );
          await tx
            .update(agentApprovalRequests)
            .set({ status: terminal, resolvedAt: new Date() })
            .where(inArray(agentApprovalRequests.id, ids));
        }
        return mapTask(row);
      });
    },

    async listApprovalRequests(orgId, taskId) {
      const requests = await db
        .select()
        .from(agentApprovalRequests)
        .where(
          and(eq(agentApprovalRequests.orgId, orgId), eq(agentApprovalRequests.taskId, taskId)),
        )
        .orderBy(desc(agentApprovalRequests.createdAt), desc(agentApprovalRequests.id));
      if (requests.length === 0) return [];
      const items = await db
        .select()
        .from(agentApprovalItems)
        .where(and(eq(agentApprovalItems.orgId, orgId), eq(agentApprovalItems.taskId, taskId)))
        .orderBy(asc(agentApprovalItems.createdAt), asc(agentApprovalItems.id));
      const byRequest = new Map<string, typeof items>();
      for (const item of items) {
        const list = byRequest.get(item.requestId) ?? [];
        list.push(item);
        byRequest.set(item.requestId, list);
      }
      return requests.map((request) =>
        mapApprovalRequest(request, byRequest.get(request.id) ?? []),
      );
    },

    async findApprovalRequest(orgId, taskId, requestId) {
      const [request] = await db
        .select()
        .from(agentApprovalRequests)
        .where(
          and(
            eq(agentApprovalRequests.orgId, orgId),
            eq(agentApprovalRequests.taskId, taskId),
            eq(agentApprovalRequests.id, requestId),
          ),
        )
        .limit(1);
      if (!request) return null;
      const items = await db
        .select()
        .from(agentApprovalItems)
        .where(eq(agentApprovalItems.requestId, requestId))
        .orderBy(asc(agentApprovalItems.createdAt), asc(agentApprovalItems.id));
      return mapApprovalRequest(request, items);
    },

    async decideApprovalRequest(
      input: DecideApprovalRequestInput,
    ): Promise<DecideApprovalRequestResult> {
      const now = input.now ?? new Date();
      const outcome = await db.transaction(async (tx) => {
        // Lock order: task → request → items. parkForApproval and cancelActive also touch the
        // task first; locking the request first here could deadlock with a concurrent cancel.
        await tx
          .select({ id: agentTasks.id })
          .from(agentTasks)
          .where(and(eq(agentTasks.orgId, input.orgId), eq(agentTasks.id, input.taskId)))
          .for("update");
        const [request] = await tx
          .select()
          .from(agentApprovalRequests)
          .where(
            and(
              eq(agentApprovalRequests.orgId, input.orgId),
              eq(agentApprovalRequests.taskId, input.taskId),
              eq(agentApprovalRequests.id, input.requestId),
            ),
          )
          .for("update");
        if (!request) throw new NotFoundError("Approval request", input.requestId);
        const items = await tx
          .select()
          .from(agentApprovalItems)
          .where(eq(agentApprovalItems.requestId, request.id))
          .orderBy(asc(agentApprovalItems.createdAt), asc(agentApprovalItems.id))
          .for("update");
        // A request past its expiry is expired on first touch: pending items are denied and a
        // decision is refused (409), never turned into an approval.
        if (
          (request.status === "pending" || request.status === "partially_decided") &&
          request.expiresAt &&
          request.expiresAt.getTime() <= now.getTime()
        ) {
          await tx
            .update(agentApprovalItems)
            .set({ decision: "expired" })
            .where(
              and(
                eq(agentApprovalItems.requestId, request.id),
                eq(agentApprovalItems.decision, "pending"),
              ),
            );
          const [expired] = await tx
            .update(agentApprovalRequests)
            .set({ status: "expired", resolvedAt: now })
            .where(eq(agentApprovalRequests.id, request.id))
            .returning();
          void expired;
          // The parked run cannot wait forever for a request that expired on its own: fail it
          // with the existing timeout outcome (typed approval_timeout), never leave it parked.
          const [taskRow] = await tx
            .select({ output: agentTasks.output })
            .from(agentTasks)
            .where(and(eq(agentTasks.orgId, input.orgId), eq(agentTasks.id, input.taskId)))
            .limit(1);
          const outcome: AgentTaskOutcome = {
            status: "failed",
            code: "approval_timeout",
            reason: "approval_timeout: approval request expired",
            finishedAt: now.toISOString(),
          };
          await tx
            .update(agentTasks)
            .set({
              status: "failed",
              error: outcome.reason ?? "approval_timeout: approval request expired",
              updated_at: now,
              output: outcomeOutput(
                (taskRow?.output ?? null) as Record<string, unknown> | null,
                outcome,
              ),
            })
            .where(
              and(
                eq(agentTasks.orgId, input.orgId),
                eq(agentTasks.id, input.taskId),
                eq(agentTasks.status, "awaiting_approval"),
              ),
            );
          // Return (commit) the expiry state; the typed error is thrown AFTER the transaction so
          // the persisted expired/cancelled items are not rolled back.
          return { outcome: "expired" as const };
        }
        if (request.status === "expired" || request.status === "cancelled") {
          // A timeout/cancel closed the request: its undecided items are denied and no late
          // decision may fabricate an approval for them.
          throw new ConflictError(
            request.status === "expired"
              ? "This approval request has expired"
              : "This approval request was cancelled",
            {
              code:
                request.status === "expired"
                  ? "AGENT_APPROVAL_REQUEST_EXPIRED"
                  : "AGENT_APPROVAL_REQUEST_CANCELLED",
              status: request.status,
            },
          );
        }
        const itemById = new Map(items.map((item) => [item.id, item]));
        const mode = input.mode ?? "explicit";
        const requested: Array<{
          itemId: string;
          decision: "approved" | "rejected";
          reason: string | null;
          item: (typeof items)[number];
        }> = [];
        if (mode === "explicit") {
          const seen = new Set<string>();
          for (const decision of input.decisions) {
            if (seen.has(decision.itemId)) {
              throw new ConflictError("An item was decided twice in one request", {
                code: "AGENT_APPROVAL_DUPLICATE_DECISION",
                itemId: decision.itemId,
              });
            }
            seen.add(decision.itemId);
            const item = itemById.get(decision.itemId);
            if (!item) throw new NotFoundError("Approval item", decision.itemId);
            requested.push({
              itemId: item.id,
              decision: decision.decision,
              reason: decision.reason ?? null,
              item,
            });
          }
          if (requested.length === 0) {
            throw new DomainError("At least one decision is required", "VALIDATION_ERROR", 400, {
              field: "decisions",
            });
          }
        } else {
          const decision = mode === "approveAll" ? "approved" : "rejected";
          for (const item of items) {
            if (item.decision === "pending") {
              requested.push({ itemId: item.id, decision, reason: null, item });
            }
          }
          if (requested.length === 0) {
            // All-or-nothing replay: idempotent only if every item already has the same decision.
            const matches = items.every((item) => item.decision === decision);
            if (!matches) {
              throw new ConflictError(
                "The approval request is already resolved with different decisions",
                {
                  code: "AGENT_APPROVAL_REQUEST_RESOLVED",
                  status: request.status,
                },
              );
            }
            const ranked = await tx
              .select()
              .from(agentApprovalItems)
              .where(eq(agentApprovalItems.requestId, request.id))
              .orderBy(asc(agentApprovalItems.createdAt), asc(agentApprovalItems.id));
            const [pendingTask] = await tx
              .select()
              .from(agentTasks)
              .where(and(eq(agentTasks.orgId, input.orgId), eq(agentTasks.id, input.taskId)))
              .limit(1);
            return {
              outcome: "result" as const,
              result: {
                request: mapApprovalRequest(request, ranked),
                resumed: false,
                // A pending task means an earlier enqueue was lost: let the caller re-enqueue
                // (idempotent job id) instead of leaving it pending with no job.
                resumedTask: pendingTask?.status === "pending" ? mapTask(pendingTask) : null,
                decidedItemIds: [],
                idempotent: true,
              },
            };
          }
        }
        const openStatus = request.status === "pending" || request.status === "partially_decided";
        if (!openStatus) {
          // Duplicate/late decision on a terminal request: idempotent only when every requested
          // item already carries the same decision; a conflict otherwise.
          const matches = requested.every((entry) => entry.item.decision === entry.decision);
          if (!matches) {
            throw new ConflictError("The approval request is already decided", {
              code: "AGENT_APPROVAL_REQUEST_RESOLVED",
              status: request.status,
            });
          }
          const [pendingTask] = await tx
            .select()
            .from(agentTasks)
            .where(and(eq(agentTasks.orgId, input.orgId), eq(agentTasks.id, input.taskId)))
            .limit(1);
          return {
            outcome: "result" as const,
            result: {
              request: mapApprovalRequest(request, items),
              resumed: false,
              resumedTask: pendingTask?.status === "pending" ? mapTask(pendingTask) : null,
              decidedItemIds: [],
              idempotent: true,
            },
          };
        }
        const toApply: typeof requested = [];
        for (const entry of requested) {
          if (entry.item.decision === "pending") {
            toApply.push(entry);
          } else if (entry.item.decision === entry.decision) {
            // Same decision replayed while the request is still open: idempotent no-op.
          } else {
            throw new ConflictError("This approval item was already decided differently", {
              code: "AGENT_APPROVAL_ITEM_CONFLICT",
              itemId: entry.item.id,
              status: entry.item.decision,
            });
          }
        }
        const decidedItemIds: string[] = [];
        for (const entry of toApply) {
          const updated = await tx
            .update(agentApprovalItems)
            .set({
              decision: entry.decision,
              decidedBy: input.actorId,
              decidedAt: now,
              reason: entry.reason,
            })
            .where(
              and(
                eq(agentApprovalItems.id, entry.itemId),
                eq(agentApprovalItems.decision, "pending"),
              ),
            )
            .returning({ id: agentApprovalItems.id });
          if (updated.length === 0) {
            throw new ConflictError("This approval item was decided concurrently", {
              code: "AGENT_APPROVAL_ITEM_CONFLICT",
              itemId: entry.itemId,
            });
          }
          decidedItemIds.push(entry.itemId);
        }
        const remaining = items.filter(
          (item) => item.decision === "pending" && !decidedItemIds.includes(item.id),
        );
        const fullyDecided = remaining.length === 0;
        let resumed = false;
        let resumedTask: AgentTaskDTO | null = null;
        const nextStatus = fullyDecided ? "resolved" : "partially_decided";
        await tx
          .update(agentApprovalRequests)
          .set({
            status: nextStatus,
            ...(fullyDecided ? { resolvedAt: now } : {}),
          })
          .where(eq(agentApprovalRequests.id, request.id));
        if (fullyDecided) {
          // The ONE resume CAS, in the same transaction as the final decision. A cancelled/failed
          // task is not revived; the request still resolves (no second resume).
          const [row] = await tx
            .update(agentTasks)
            .set({ status: "pending", error: null, updated_at: now })
            .where(
              and(
                eq(agentTasks.orgId, input.orgId),
                eq(agentTasks.id, input.taskId),
                eq(agentTasks.status, "awaiting_approval"),
              ),
            )
            .returning();
          resumed = row !== undefined;
          resumedTask = row ? mapTask(row) : null;
          if (!row) {
            const [currentTask] = await tx
              .select()
              .from(agentTasks)
              .where(and(eq(agentTasks.orgId, input.orgId), eq(agentTasks.id, input.taskId)))
              .limit(1);
            // Already pending (e.g. a replayed final decision after a lost enqueue): hand it back
            // for an idempotent re-enqueue.
            if (currentTask?.status === "pending") resumedTask = mapTask(currentTask);
          }
        }
        const updatedItems = await tx
          .select()
          .from(agentApprovalItems)
          .where(eq(agentApprovalItems.requestId, request.id))
          .orderBy(asc(agentApprovalItems.createdAt), asc(agentApprovalItems.id));
        const [updatedRequest] = await tx
          .select()
          .from(agentApprovalRequests)
          .where(eq(agentApprovalRequests.id, request.id));
        if (!updatedRequest) throw new StorageError("Failed to read approval request");
        return {
          outcome: "result" as const,
          result: {
            request: mapApprovalRequest(updatedRequest, updatedItems),
            resumed,
            resumedTask,
            decidedItemIds,
            idempotent: decidedItemIds.length === 0,
          },
        };
      });
      if (outcome.outcome === "expired") {
        throw new ConflictError("This approval request has expired", {
          code: "AGENT_APPROVAL_REQUEST_EXPIRED",
          status: "expired",
        });
      }
      return outcome.result;
    },

    async expireApprovalRequestsForTask(orgId, taskId, status) {
      return db.transaction(async (tx) => {
        // Same lock order as decideApprovalRequest: task → request → items.
        const [taskRow] = await tx
          .select({ output: agentTasks.output })
          .from(agentTasks)
          .where(and(eq(agentTasks.orgId, orgId), eq(agentTasks.id, taskId)))
          .for("update");
        const open = await tx
          .select({ id: agentApprovalRequests.id })
          .from(agentApprovalRequests)
          .where(
            and(
              eq(agentApprovalRequests.orgId, orgId),
              eq(agentApprovalRequests.taskId, taskId),
              inArray(agentApprovalRequests.status, ["pending", "partially_decided"]),
            ),
          )
          .for("update");
        if (open.length === 0) return 0;
        const ids = open.map((entry) => entry.id);
        await tx
          .update(agentApprovalItems)
          .set({ decision: "expired" })
          .where(
            and(
              inArray(agentApprovalItems.requestId, ids),
              eq(agentApprovalItems.decision, "pending"),
            ),
          );
        await tx
          .update(agentApprovalRequests)
          .set({ status, resolvedAt: new Date() })
          .where(inArray(agentApprovalRequests.id, ids));
        if (status === "expired") {
          const now = new Date();
          const outcome: AgentTaskOutcome = {
            status: "failed",
            code: "approval_timeout",
            reason: "approval_timeout: approval request expired",
            finishedAt: now.toISOString(),
          };
          await tx
            .update(agentTasks)
            .set({
              status: "failed",
              error: outcome.reason ?? "approval_timeout: approval request expired",
              updated_at: now,
              output: outcomeOutput(
                (taskRow?.output ?? null) as Record<string, unknown> | null,
                outcome,
              ),
            })
            .where(
              and(
                eq(agentTasks.orgId, orgId),
                eq(agentTasks.id, taskId),
                eq(agentTasks.status, "awaiting_approval"),
              ),
            );
        }
        return ids.length;
      });
    },

    async claimApprovalResume(orgId, taskId): Promise<ApprovalResumeClaim | null> {
      return db.transaction(async (tx) => {
        // Latest resolved request that still has durable resume state and was not consumed. A
        // row lock + conditional UPDATE is the atomic consumption: only one execution can claim
        // it; a stale reclaim/retry or a replayed decision sees consumed_at set and gets null.
        const [candidate] = await tx
          .select({ id: agentApprovalRequests.id, transcript: agentApprovalRequests.transcript })
          .from(agentApprovalRequests)
          .where(
            and(
              eq(agentApprovalRequests.orgId, orgId),
              eq(agentApprovalRequests.taskId, taskId),
              eq(agentApprovalRequests.status, "resolved"),
              isNull(agentApprovalRequests.consumedAt),
              sql`${agentApprovalRequests.transcript} IS NOT NULL`,
            ),
          )
          .orderBy(desc(agentApprovalRequests.createdAt), desc(agentApprovalRequests.id))
          .limit(1)
          .for("update");
        if (!candidate) return null;
        const [claimed] = await tx
          .update(agentApprovalRequests)
          .set({ consumedAt: new Date() })
          .where(
            and(
              eq(agentApprovalRequests.id, candidate.id),
              isNull(agentApprovalRequests.consumedAt),
            ),
          )
          .returning({ id: agentApprovalRequests.id });
        if (!claimed) return null;
        const rows = await tx
          .select()
          .from(agentApprovalItems)
          .where(
            and(
              eq(agentApprovalItems.requestId, candidate.id),
              inArray(agentApprovalItems.decision, ["approved", "rejected", "expired"]),
            ),
          )
          .orderBy(asc(agentApprovalItems.createdAt), asc(agentApprovalItems.id));
        const raw = candidate.transcript;
        const messages = Array.isArray(raw)
          ? (raw as ApprovalResumeClaim["transcript"])
          : raw &&
              typeof raw === "object" &&
              Array.isArray((raw as { messages?: unknown }).messages)
            ? (raw as { messages: ApprovalResumeClaim["transcript"] }).messages
            : null;
        const toolCallsUsed =
          raw && typeof raw === "object" && !Array.isArray(raw)
            ? Math.max(
                0,
                Math.floor(Number((raw as { toolCallsUsed?: unknown }).toolCallsUsed ?? 0)),
              )
            : 0;
        if (!messages) return null;
        return {
          requestId: candidate.id,
          transcript: messages,
          toolCallsUsed: Number.isFinite(toolCallsUsed) ? toolCallsUsed : 0,
          items: rows.map((row) => mapApprovalItem(row)),
        };
      });
    },

    async findOpenReviewRequest(orgId, runId) {
      const [row] = await db
        .select()
        .from(agentReviewRequests)
        .where(
          and(
            eq(agentReviewRequests.orgId, orgId),
            eq(agentReviewRequests.runId, runId),
            eq(agentReviewRequests.status, "open"),
          ),
        )
        .orderBy(desc(agentReviewRequests.requestedAt), desc(agentReviewRequests.id))
        .limit(1);
      return row ? mapReviewRequest(row) : null;
    },

    async listReviewQueuePage(scope, page): Promise<AgentReviewQueueClassifiedEntry[]> {
      const result = await db.execute(sql`
        ${reviewQueueClassificationCte(scope, page.position)}
        SELECT
          c.id,
          c.org_id,
          c.run_id,
          c.draft_ids,
          c.requested_by,
          c.requested_at,
          c.status,
          c.note,
          c.can_review,
          c.section,
          to_char(
            c.requested_at AT TIME ZONE 'UTC',
            'YYYY-MM-DD"T"HH24:MI:SS.US'
          ) AS cursor_requested_at
        FROM classified c
        ORDER BY c.requested_at DESC, c.id DESC
        LIMIT ${page.limit + 1}
      `);
      return rawRows<Record<string, unknown>>(result).map((row) => ({
        request: {
          id: String(row.id),
          orgId: String(row.org_id),
          runId: String(row.run_id),
          draftIds: Array.isArray(row.draft_ids) ? (row.draft_ids as unknown[]).map(String) : [],
          requestedBy: String(row.requested_by),
          requestedAt: new Date(row.requested_at as string | Date),
          status: row.status as AgentReviewRequestDTO["status"],
          note: row.note === null || row.note === undefined ? null : String(row.note),
        },
        cursorRequestedAt: String(row.cursor_requested_at),
        canReview: row.can_review === true,
        section: row.section as AgentReviewQueueClassifiedEntry["section"],
      }));
    },

    async countReviewQueueSections(scope) {
      const result = await db.execute(sql`
        ${reviewQueueClassificationCte(scope, null)}
        SELECT
          count(*) FILTER (WHERE c.section = 'needs_my_review')::int AS "needsMyReview",
          count(*) FILTER (WHERE c.section = 'waiting_on_someone_else')::int AS "waitingOnSomeoneElse",
          count(*) FILTER (WHERE c.section = 'ready_to_apply')::int AS "readyToApply"
        FROM classified c
      `);
      const row = rawRows<Record<string, unknown>>(result)[0];
      const needsMyReview = Number(row?.needsMyReview ?? 0);
      const waitingOnSomeoneElse = Number(row?.waitingOnSomeoneElse ?? 0);
      const readyToApply = Number(row?.readyToApply ?? 0);
      return {
        needsMyReview,
        waitingOnSomeoneElse,
        readyToApply,
        actionable: needsMyReview + readyToApply,
      };
    },

    async createReviewRequest(orgId, input) {
      const [row] = await db
        .insert(agentReviewRequests)
        .values({
          orgId,
          runId: input.runId,
          draftIds: input.draftIds,
          requestedBy: input.requestedBy,
          ...(input.requestedAt ? { requestedAt: input.requestedAt } : {}),
          status: "open",
          note: input.note ?? null,
        })
        .onConflictDoUpdate({
          target: [agentReviewRequests.orgId, agentReviewRequests.runId],
          targetWhere: sql`${agentReviewRequests.status} = 'open'`,
          set: {
            draftIds: input.draftIds,
            requestedBy: input.requestedBy,
            requestedAt: input.requestedAt ?? new Date(),
            note: input.note ?? null,
          },
        })
        .returning();
      if (!row) throw new StorageError("Failed to create review request");
      return mapReviewRequest(row);
    },

    async resolveReviewRequestsForRun(orgId, runId) {
      const rows = await db
        .update(agentReviewRequests)
        .set({ status: "resolved" })
        .where(
          and(
            eq(agentReviewRequests.orgId, orgId),
            eq(agentReviewRequests.runId, runId),
            eq(agentReviewRequests.status, "open"),
          ),
        )
        .returning({ id: agentReviewRequests.id });
      return rows.length;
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

function mapApprovalItem(row: typeof agentApprovalItems.$inferSelect): AgentApprovalItemDTO {
  return {
    id: row.id,
    requestId: row.requestId,
    orgId: row.orgId,
    taskId: row.taskId,
    tool: row.tool,
    toolCallId: row.toolCallId,
    argsHash: row.argsHash,
    args: row.args ?? null,
    argsPreview: (row.argsPreview ?? {}) as Record<string, unknown>,
    effect: row.effect as AgentApprovalItemDTO["effect"],
    decision: row.decision as AgentApprovalItemDTO["decision"],
    decidedBy: row.decidedBy,
    decidedAt: row.decidedAt,
    reason: row.reason,
    createdAt: row.createdAt,
  };
}

function mapApprovalRequest(
  row: typeof agentApprovalRequests.$inferSelect,
  items: Array<typeof agentApprovalItems.$inferSelect>,
): AgentApprovalRequestDTO {
  return {
    id: row.id,
    orgId: row.orgId,
    taskId: row.taskId,
    runId: row.runId,
    status: row.status as AgentApprovalRequestDTO["status"],
    createdAt: row.createdAt,
    resolvedAt: row.resolvedAt,
    expiresAt: row.expiresAt,
    traceId: row.traceId,
    spanId: row.spanId,
    traceRootRunId: row.traceRootRunId,
    traceParentRunId: row.traceParentRunId,
    createdBy: row.createdBy,
    transcript: row.transcript ?? null,
    consumedAt: row.consumedAt ?? null,
    items: items.map(mapApprovalItem),
  };
}

function mapReviewRequest(row: typeof agentReviewRequests.$inferSelect): AgentReviewRequestDTO {
  return {
    id: row.id,
    orgId: row.orgId,
    runId: row.runId,
    draftIds: Array.isArray(row.draftIds) ? (row.draftIds as string[]) : [],
    requestedBy: row.requestedBy,
    requestedAt: row.requestedAt,
    status: row.status as AgentReviewRequestDTO["status"],
    note: row.note,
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
    providerId: row.providerId ?? null,
    credentialId: row.credentialId ?? null,
    funding: (row.funding as AgentTaskDTO["funding"]) ?? null,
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
