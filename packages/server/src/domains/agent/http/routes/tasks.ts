import {
  PERMISSIONS,
  type PermissionKey,
  type VerticalPermissionKey,
  writeAuditFromActor,
} from "@noname/auth";
import {
  APPROVAL_GUARDED_TOOLS,
  agentApprovalDecisionInputSchema,
  agentApprovalDecisionResultSchema,
  agentApprovalRequestListDtoSchema,
  agentCatalogueEntry,
  agentRouteTable,
  agentTaskListQuerySchema,
  agentTaskRejectionDtoSchema,
  agentToolApprovalListQuerySchema,
} from "@noname/contracts";
import type { Context, Hono } from "hono";
import {
  DomainError,
  ServiceUnavailableError,
  ValidationError,
} from "../../../../kernel/errors/domain-error";
import {
  type CursorPosition,
  pageFromRows,
  parsePageQuery,
  parsePageRequest,
} from "../../../../kernel/http/pagination";
import { parseWire } from "../../../../kernel/http/parsed-response";
import { created, ok } from "../../../../kernel/http/respond";
import { recordAgentApprovalDecision } from "../../../../kernel/runtime/metrics";
import { getOrgId } from "../../../../platform/org";
import { noteSwallowed } from "../../../../platform/swallowed";
import { requireActorPermission, requireAuthenticatedActor } from "../../../auth/http/middleware";
import { emitApprovalDecisionSpans } from "../../approval-park";
import {
  canDecideApprovalItem,
  projectApprovalRequest,
  resolveTaskAuthorityTools,
} from "../../approval-service";
import { resolveRunAuthority } from "../../authority";
import { withoutReservedAgentInput } from "../../input-reserved";
import {
  AGENT_TASKS_CURSOR_KIND,
  AGENT_TOOL_APPROVALS_CURSOR_KIND,
  type AgentListPageRequest,
  agentCursorCodec,
  agentTasksFingerprint,
  agentToolApprovalsFingerprint,
  assertAgentListCursorPosition,
} from "../../pagination";
import type { AgentTaskDTO, AgentTaskFilters, AgentTaskStorage, AgentTaskType } from "../../ports";
import { boundPrompt } from "../../prompt-bounds";
import { enqueueAgentTask } from "../../queue";
import { revertAgentTaskLayoutPatches } from "../../revert-layout-patch";
import { resolveRunAllowedTools } from "../../run-tools";
import { budgetStateFor, periodStart } from "../../spend";
import {
  canReviewAgentTask,
  isRegisteredAgentOwner,
  isStoreAgentAdmin,
} from "../../task-review-guard";
import type { AgentRouteDeps } from "./deps";

type TaskRouteAuth = {
  userId: string;
  userToken: string;
  permissions: PermissionKey[];
  /** The vertical half of the grant (RFC-VERTICAL-PERMISSIONS §3); recorded so an agent read can be bounded by it. */
  verticalPermissions: VerticalPermissionKey[];
};

async function requireTaskListAccess(c: Context): Promise<TaskRouteAuth | Response> {
  // The same rule as POST below, plus the vertical half of the grant. `requireHumanPermission` is exactly this guard
  // with the vertical permissions discarded, so keeping them here is one field, not a broader check.
  return requireTaskActorAccess(c);
}

/**
 * The POST /tasks guard: the same rule as above, plus the vertical permissions it already checks but discards.
 *
 * `requireHumanPermission` reads both vocabularies and returns only the kernel list, so the delegator's vertical keys
 * (`commerce:orders_view`, …) were lost at the point a run was created — which is exactly where F4 needs them: a run
 * reads with its creator's grant (`AgentActorGrant`). One extra field, no new permission, no broader access.
 */
async function requireTaskActorAccess(c: Context): Promise<TaskRouteAuth | Response> {
  const actor = await requireActorPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
  if (actor instanceof Response) return actor;
  if (actor.type !== "human") return c.json({ error: "Forbidden" }, 403);
  return {
    userId: actor.userId,
    userToken: actor.userToken,
    permissions: actor.permissions,
    // Copied into a mutable array: the actor's list is readonly and the task input must be serialisable as-is.
    verticalPermissions: [...(actor.verticalPermissions ?? [])],
  };
}

/**
 * AR-AA1 approval routes: authentication + the review/effect gates, not content:draft_write.
 * A reviewer with AGENT_MANAGE and an effect permission (without a content-draft key) must be
 * able to read and decide an effect approval (RFC §7/§8.2).
 */
async function requireApprovalActorAccess(c: Context): Promise<TaskRouteAuth | Response> {
  const actor = await requireAuthenticatedActor(c);
  if (actor instanceof Response) return actor;
  if (actor.type !== "human") return c.json({ error: "Forbidden" }, 403);
  return {
    userId: actor.userId,
    userToken: actor.userToken,
    permissions: actor.permissions,
    verticalPermissions: [...(actor.verticalPermissions ?? [])],
  };
}

export function registerAgentTaskRoutes(routes: Hono, deps: AgentRouteDeps): void {
  const { service, registryStorage, layoutPatchRevert, taskStorage, budget, drafts } = deps;
  const now = deps.now ?? (() => new Date());
  if (!registryStorage) {
    throw new ServiceUnavailableError("Agent task routes require registryStorage");
  }

  routes.get("/budget", async (c) => {
    const auth = await requireTaskListAccess(c);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    if (!budget) {
      return c.json({ error: "Agent budget is not configured on this deployment" }, 503);
    }
    const policy = await budget.policy(orgId);
    const since = periodStart(now());
    const spend = await taskStorage.sumTokensSince(orgId, since);
    // F4 §5.4: the effective per-type policy travels with the org policy, so an operator reads the numbers the guard
    // enforces rather than a second, console-side interpretation of the stored overrides.
    const agentPolicies = budget.agentPolicies ? await budget.agentPolicies(orgId) : {};
    return ok(
      c,
      parseWire(
        agentRouteTable.budget.response,
        { spend, periodStart: since, state: budgetStateFor(spend, policy), policy, agentPolicies },
        "agent budget",
      ),
    );
  });

  routes.post("/tasks", async (c) => {
    const auth = await requireTaskActorAccess(c);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    const body = await c.req.json<{
      type: string;
      prompt: string;
      input?: Record<string, unknown>;
      registeredAgentId?: string | null;
    }>();
    const registeredAgentId = body.registeredAgentId ?? null;
    if (registeredAgentId) {
      const allowed =
        isStoreAgentAdmin(auth.permissions) ||
        (await isRegisteredAgentOwner(registryStorage, orgId, registeredAgentId, auth.userId));
      if (!allowed) return c.json({ error: "Forbidden" }, 403);
      // AR-AA1/I1: a run may not start without at least one catalogue tool inside the starter's
      // own permission ceiling. The same resolver the offer/dispatch path uses decides this.
      const agent = await registryStorage.findById(orgId, registeredAgentId);
      if (agent) {
        const entry = agent.agentType ? agentCatalogueEntry(agent.agentType) : null;
        const runTools = resolveRunAllowedTools({
          registeredTools: agent.allowedTools,
          catalogueTools: entry?.tools ?? null,
          catalogueType: entry?.type ?? null,
        });
        if (entry || runTools.length > 0) {
          const authority = resolveRunAuthority({
            agentType: entry?.type ?? null,
            allowedTools: runTools,
            ...(entry ? { catalogueTools: entry.tools } : {}),
            actor: { permissions: auth.permissions, verticalPermissions: auth.verticalPermissions },
            channel: "internal",
          });
          if (authority.allowedTools.length === 0) {
            return c.json(
              {
                error: "None of this agent's tools are within your permissions",
                code: "AGENT_NO_AUTHORITY",
              },
              403,
            );
          }
        }
      }
    } else if (!isStoreAgentAdmin(auth.permissions)) {
      return c.json({ error: "Forbidden" }, 403);
    }
    if (body.type === "orchestrate" && !registeredAgentId) {
      return c.json({ error: "orchestrate tasks require registeredAgentId" }, 400);
    }
    // A prompt is input, not configuration: bound it before it reaches the queue (SRV-EX-09).
    const bounded = boundPrompt(body.prompt);
    if (!bounded.ok) {
      return c.json(
        {
          error:
            bounded.reason === "empty"
              ? "prompt is required"
              : `prompt is too long (${bounded.length} > ${bounded.limit} characters)`,
          code: "invalid_prompt",
        },
        400,
      );
    }
    const audit = writeAuditFromActor({
      type: "human",
      userId: auth.userId,
      permissions: auth.permissions,
    });
    const task = await service.create(
      orgId,
      {
        type: body.type as AgentTaskType,
        prompt: bounded.prompt,
        // The delegator's grant is recorded by the route, never taken from the body: a client that could claim its own
        // permissions would make the read ceiling meaningless. Spreading the body first means this always wins.
        input: {
          ...withoutReservedAgentInput(body.input ?? {}),
          actorGrant: {
            permissions: auth.permissions,
            verticalPermissions: auth.verticalPermissions,
          },
        },
        registeredAgentId,
      },
      audit,
    );
    return created(c, parseWire(agentRouteTable.createTask.response, task, "agent task"));
  });

  routes.get("/tasks", async (c) => {
    const auth = await requireTaskListAccess(c);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    const parsed = agentTaskListQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      if (
        parsed.error.issues.some((issue) => issue.path[0] === "limit" || issue.path[0] === "cursor")
      ) {
        parsePageQuery(c, { defaultLimit: 50, maxLimit: 100 });
      }
      const issue = parsed.error.issues[0];
      throw new ValidationError(
        issue?.path.join(".") || "agent tasks query",
        issue?.message ?? "Invalid agent tasks query",
      );
    }
    const filters: AgentTaskFilters = {};
    if (parsed.data.status) filters.status = parsed.data.status;
    if (parsed.data.type) filters.type = parsed.data.type;
    if (parsed.data.layoutDocumentId) filters.targetLayoutDocumentId = parsed.data.layoutDocumentId;
    // Non-admins see only their own agents' runs. The owner scope is a store query predicate so
    // pagination applies after authorization, never before it.
    if (!isStoreAgentAdmin(auth.permissions)) filters.ownerUserId = auth.userId;
    let pageRequest: AgentListPageRequest = { limit: parsed.data.limit, position: null };
    if (parsed.data.cursor !== undefined) {
      // Resolve the codec and decode only when a cursor is supplied: first/final pages need no keys.
      const request = parsePageRequest<CursorPosition>(c, {
        codec: deps.cursorCodec ?? agentCursorCodec(),
        kind: AGENT_TASKS_CURSOR_KIND,
        fingerprint: agentTasksFingerprint({
          ...(parsed.data.status ? { status: parsed.data.status } : {}),
          ...(parsed.data.type ? { type: parsed.data.type } : {}),
          ...(parsed.data.layoutDocumentId
            ? { targetLayoutDocumentId: parsed.data.layoutDocumentId }
            : {}),
          ...(filters.ownerUserId ? { ownerUserId: filters.ownerUserId } : {}),
        }),
        defaultLimit: 50,
        maxLimit: 100,
      });
      pageRequest = {
        limit: request.limit,
        position:
          request.position === null ? null : assertAgentListCursorPosition(request.position),
      };
    }
    const page = await service.list(orgId, filters, pageRequest);
    return ok(c, parseWire(agentRouteTable.tasks.response, page, "agent tasks"));
  });

  routes.get("/tasks/:id", async (c) => {
    const auth = await requireTaskListAccess(c);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    const task = await service.get(orgId, c.req.param("id"));
    if (!task) return c.json({ error: "Not found" }, 404);
    const allowed = await canReviewAgentTask(
      registryStorage,
      orgId,
      task,
      auth.userId,
      auth.permissions,
    );
    if (!allowed) return c.json({ error: "Forbidden" }, 403);
    return ok(c, parseWire(agentRouteTable.task.response, task, "agent task"));
  });

  routes.put("/tasks/:id/approve", async (c) => {
    const auth = await requireTaskListAccess(c);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    const task = await service.get(orgId, c.req.param("id"));
    if (!task) return c.json({ error: "Not found" }, 404);
    const allowed = await canReviewAgentTask(
      registryStorage,
      orgId,
      task,
      auth.userId,
      auth.permissions,
    );
    if (!allowed) return c.json({ error: "Forbidden" }, 403);
    const audit = writeAuditFromActor({
      type: "human",
      userId: auth.userId,
      permissions: auth.permissions,
    });
    const approved = await service.approve(orgId, c.req.param("id"), audit);
    return ok(c, parseWire(agentRouteTable.approveTask.response, approved, "agent task"));
  });

  routes.get("/tasks/:id/tool-approvals", async (c) => {
    const auth = await requireTaskListAccess(c);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    const task = await service.get(orgId, c.req.param("id"));
    if (!task) return c.json({ error: "Not found" }, 404);
    const parsed = agentToolApprovalListQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      if (
        parsed.error.issues.some((issue) => issue.path[0] === "limit" || issue.path[0] === "cursor")
      ) {
        parsePageQuery(c, { defaultLimit: 50, maxLimit: 100 });
      }
      const issue = parsed.error.issues[0];
      throw new ValidationError(
        issue?.path.join(".") || "agent tool approvals query",
        issue?.message ?? "Invalid agent tool approvals query",
      );
    }
    let pageRequest: AgentListPageRequest = { limit: parsed.data.limit, position: null };
    if (parsed.data.cursor !== undefined) {
      const request = parsePageRequest<CursorPosition>(c, {
        codec: deps.cursorCodec ?? agentCursorCodec(),
        kind: AGENT_TOOL_APPROVALS_CURSOR_KIND,
        fingerprint: agentToolApprovalsFingerprint({ taskId: task.id }),
        defaultLimit: 50,
        maxLimit: 100,
      });
      pageRequest = {
        limit: request.limit,
        position:
          request.position === null ? null : assertAgentListCursorPosition(request.position),
      };
    }
    const rows = await taskStorage.listToolApprovals(orgId, task.id, pageRequest);
    const page =
      rows.length <= pageRequest.limit
        ? { items: rows, nextCursor: null }
        : pageFromRows(rows, pageRequest.limit, (row) => [row.cursorCreatedAt, row.id] as const, {
            codec: deps.cursorCodec ?? agentCursorCodec(),
            kind: AGENT_TOOL_APPROVALS_CURSOR_KIND,
            fingerprint: agentToolApprovalsFingerprint({ taskId: task.id }),
          });
    return ok(
      c,
      parseWire(
        agentRouteTable.toolApprovals.response,
        {
          items: page.items.map(({ cursorCreatedAt: _cursor, ...row }) => row),
          nextCursor: page.nextCursor,
        },
        "tool approvals",
      ),
    );
  });

  const auditApproval = async (input: {
    orgId: string;
    action: string;
    subjectType: string;
    subjectId: string;
    actorId: string;
    reason?: string;
    idempotencyKey?: string;
    metadata?: Record<string, unknown>;
  }): Promise<void> => {
    if (!deps.audit) return;
    try {
      await deps.audit({ ...input, actorType: "human" });
    } catch (cause) {
      // The decision row is the system of record; a failed audit projection never blocks it.
      noteSwallowed("agent.approval.audit", cause);
    }
  };

  const emitDecisionEffects = async (input: {
    task: AgentTaskDTO;
    request: Awaited<ReturnType<AgentTaskStorage["decideApprovalRequest"]>>["request"];
    decidedItemIds: readonly string[];
    resumedTask: AgentTaskDTO | null;
    actorId: string;
  }): Promise<void> => {
    const decided = new Set(input.decidedItemIds);
    for (const item of input.request.items) {
      if (!decided.has(item.id)) continue;
      if (item.decision !== "approved" && item.decision !== "rejected") continue;
      recordAgentApprovalDecision({
        decision: item.decision,
        ...(input.task.status === "awaiting_approval"
          ? { waitSeconds: (now().getTime() - input.task.updatedAt.getTime()) / 1000 }
          : {}),
      });
      await auditApproval({
        orgId: input.task.orgId,
        action: "agent.approval.decided",
        subjectType: "agent_approval_item",
        subjectId: item.id,
        actorId: input.actorId,
        ...(item.reason ? { reason: item.reason } : {}),
        metadata: {
          taskId: input.task.id,
          requestId: input.request.id,
          tool: item.tool,
          toolCallId: item.toolCallId,
          argsHash: item.argsHash,
          effect: item.effect,
          decision: item.decision,
        },
      });
    }
    if (input.decidedItemIds.length > 0) {
      // Trace emission is observational and must never delay or block the enqueue/response.
      void emitApprovalDecisionSpans({
        ...(deps.traces ? { traces: deps.traces } : {}),
        orgId: input.task.orgId,
        request: input.request,
        decidedItemIds: input.decidedItemIds,
      }).catch((cause) => noteSwallowed("agent.approval.trace-decision-route", cause));
    }
    if (input.resumedTask) {
      // F1 review P1-3: the row going back to `pending` is not the same as the job existing.
      await enqueueAgentTask({
        id: input.resumedTask.id,
        orgId: input.resumedTask.orgId,
        type: input.resumedTask.type,
        prompt: input.resumedTask.prompt,
        input: input.resumedTask.input,
        // Replay of the final decision (or a crash after commit before enqueue) re-enqueues
        // safely: BullMQ dedupes on this id, and a completed task is no longer pending.
        jobId: `agent-approval-resume-${input.request.id}`,
      });
    }
  };

  // AR-AA1: pending effect approvals, request + items bound to concrete calls (RFC §8.2).
  routes.get("/tasks/:id/approval-requests", async (c) => {
    const auth = await requireApprovalActorAccess(c);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    const task = await service.get(orgId, c.req.param("id"));
    if (!task) return c.json({ error: "Not found" }, 404);
    const reviewer = await canReviewAgentTask(
      registryStorage,
      orgId,
      task,
      auth.userId,
      auth.permissions,
    );
    const starter = task.createdBy?.actorId === auth.userId;
    if (!reviewer && !starter) return c.json({ error: "Forbidden" }, 403);
    let requests = await taskStorage.listApprovalRequests(orgId, task.id);
    // A request past its expiry is expired on read: pending items become denied, no span.
    const due = requests.some(
      (request) =>
        (request.status === "pending" || request.status === "partially_decided") &&
        request.expiresAt !== null &&
        request.expiresAt.getTime() <= now().getTime(),
    );
    if (due) {
      await taskStorage.expireApprovalRequestsForTask(orgId, task.id, "expired");
      requests = await taskStorage.listApprovalRequests(orgId, task.id);
    }
    const projected = [];
    for (const request of requests) {
      projected.push(
        (
          await projectApprovalRequest({
            registry: registryStorage,
            orgId,
            task,
            viewer: { userId: auth.userId, permissions: auth.permissions },
            request,
          })
        ).dto,
      );
    }
    return ok(
      c,
      parseWire(agentApprovalRequestListDtoSchema, { requests: projected }, "approval requests"),
    );
  });

  routes.post("/tasks/:id/approval-requests/:requestId/decisions", async (c) => {
    const auth = await requireApprovalActorAccess(c);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    const task = await service.get(orgId, c.req.param("id"));
    if (!task) return c.json({ error: "Not found" }, 404);
    const allowed = await canReviewAgentTask(
      registryStorage,
      orgId,
      task,
      auth.userId,
      auth.permissions,
    );
    if (!allowed) return c.json({ error: "Forbidden" }, 403);
    const parsedBody = agentApprovalDecisionInputSchema.safeParse(
      await c.req.json().catch(() => null),
    );
    if (!parsedBody.success) {
      const issue = parsedBody.error.issues[0];
      throw new ValidationError(
        issue?.path.join(".") || "decisions",
        issue?.message ?? "Invalid approval decision body",
      );
    }
    const body = parsedBody.data;
    const requestId = c.req.param("requestId");
    const request = await taskStorage.findApprovalRequest(orgId, task.id, requestId);
    if (!request) return c.json({ error: "Not found" }, 404);
    const mode =
      body.approveAll === true ? "approveAll" : body.rejectAll === true ? "rejectAll" : "explicit";
    const pending = request.items.filter((item) => item.decision === "pending");
    const targetItems =
      mode === "explicit"
        ? (body.decisions ?? []).map((decision) => {
            const item = request.items.find((candidate) => candidate.id === decision.itemId);
            if (!item) {
              throw new DomainError("Approval item not found", "NOT_FOUND", 404, {
                itemId: decision.itemId,
              });
            }
            return { item, decision: decision.decision, reason: decision.reason ?? null };
          })
        : pending.map((item) => ({
            item,
            decision: (mode === "approveAll" ? "approved" : "rejected") as "approved" | "rejected",
            reason: null,
          }));
    // Per-viewer canDecide and I2: the viewer may only decide items they are permitted to decide,
    // and only for tools the starter's ceiling already allows. Partial authority is 403, never a
    // silent skip of the items the viewer may not decide.
    const authorityTools = await resolveTaskAuthorityTools({
      registry: registryStorage,
      orgId,
      task,
    });
    for (const target of targetItems) {
      const allowedItem = await canDecideApprovalItem({
        registry: registryStorage,
        orgId,
        task,
        viewer: { userId: auth.userId, permissions: auth.permissions },
        item: target.item,
      });
      if (target.item.decision === "pending" && !allowedItem) {
        throw new DomainError("You cannot decide this approval item", "FORBIDDEN", 403, {
          itemId: target.item.id,
          tool: target.item.tool,
        });
      }
      if (target.item.decision !== "pending" && target.item.decision !== target.decision) {
        throw new DomainError(
          "This approval item was already decided differently",
          "CONFLICT",
          409,
          { itemId: target.item.id },
        );
      }
      if (!authorityTools.includes(target.item.tool)) {
        // I2 — approval never widens the starter's I1 ceiling.
        throw new DomainError(
          "Approval cannot authorize a tool outside the starter's authority",
          "FORBIDDEN",
          403,
          { itemId: target.item.id, tool: target.item.tool },
        );
      }
    }
    if (mode !== "explicit" && pending.length === 0) {
      // Duplicate all-or-nothing replay: let storage decide idempotent vs 409.
    }
    const result = await taskStorage.decideApprovalRequest({
      orgId,
      taskId: task.id,
      requestId,
      decisions:
        mode === "explicit"
          ? (body.decisions ?? []).map((decision) => ({
              itemId: decision.itemId,
              decision: decision.decision,
              reason: decision.reason ?? null,
            }))
          : [],
      mode,
      actorId: auth.userId,
      now: now(),
    });
    await emitDecisionEffects({
      task,
      request: result.request,
      decidedItemIds: result.decidedItemIds,
      resumedTask: result.resumedTask,
      actorId: auth.userId,
    });
    const projected = await projectApprovalRequest({
      registry: registryStorage,
      orgId,
      task,
      viewer: { userId: auth.userId, permissions: auth.permissions },
      request: result.request,
    });
    return ok(
      c,
      parseWire(
        agentApprovalDecisionResultSchema,
        { request: projected.dto, resumed: result.resumed },
        "approval decision",
      ),
    );
  });

  /**
   * Transitional (AR-AA1 §10): `PUT /tool-approvals` decides **every pending item for the named
   * tool in the open request** (the old `(task,tool)` semantics) through the exact same
   * request/item mechanism and returns the old approval shape. It is not a second policy:
   * proposals are not guarded any more (400), the item must exist on a concrete guard, and the
   * same transaction/CAS/resume path is used. Removed by AR-AA2.
   */
  routes.put("/tasks/:id/tool-approvals", async (c) => {
    const auth = await requireApprovalActorAccess(c);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    const task = await service.get(orgId, c.req.param("id"));
    if (!task) return c.json({ error: "Not found" }, 404);
    const allowed = await canReviewAgentTask(
      registryStorage,
      orgId,
      task,
      auth.userId,
      auth.permissions,
    );
    if (!allowed) return c.json({ error: "Forbidden" }, 403);
    const body = await c.req.json<{ tool?: unknown; decision?: unknown; reason?: unknown }>();
    const tool = typeof body.tool === "string" ? body.tool.trim() : "";
    if (!tool) return c.json({ error: "tool is required" }, 400);
    if (body.decision !== "approved" && body.decision !== "rejected") {
      return c.json({ error: "decision must be approved or rejected" }, 400);
    }
    const decision: "approved" | "rejected" = body.decision;
    const guarded = (APPROVAL_GUARDED_TOOLS as readonly string[]).includes(tool);
    if (!guarded) {
      return c.json({ error: "tool is not approval-guarded" }, 400);
    }
    const requests = await taskStorage.listApprovalRequests(orgId, task.id);
    const openWithTool = requests
      .filter((request) => request.status === "pending" || request.status === "partially_decided")
      .map((request) => ({
        request,
        items: request.items.filter((item) => item.tool === tool && item.decision === "pending"),
      }))
      .find((entry) => entry.items.length > 0);
    if (!openWithTool) {
      // Idempotent replay only when every already-decided item for this tool matches the request;
      // an old pending item (if any) is handled above, so this is a late/duplicate decision.
      const decided = requests
        .flatMap((request) => request.items)
        .filter(
          (item) =>
            item.tool === tool &&
            (item.decision === "approved" ||
              item.decision === "rejected" ||
              item.decision === "expired"),
        );
      if (decided.length > 0 && decided.every((item) => item.decision === body.decision)) {
        const item = decided[0]!;
        return ok(
          c,
          parseWire(
            agentRouteTable.recordToolApproval.response,
            {
              id: item.id,
              taskId: task.id,
              tool: item.tool,
              decision: item.decision,
              reason: item.reason,
              actorId: item.decidedBy ?? auth.userId,
              createdAt: item.decidedAt ?? now(),
            },
            "tool approval",
          ),
        );
      }
      throw new DomainError(
        decided.length > 0
          ? "This tool was already decided differently"
          : "No pending approval request asks about this tool",
        decided.length > 0 ? "AGENT_APPROVAL_ITEM_CONFLICT" : "AGENT_APPROVAL_REQUEST_NOT_FOUND",
        409,
        { tool },
      );
    }
    for (const pendingItem of openWithTool.items) {
      const canDecide = await canDecideApprovalItem({
        registry: registryStorage,
        orgId,
        task,
        viewer: { userId: auth.userId, permissions: auth.permissions },
        item: pendingItem,
      });
      if (!canDecide) {
        throw new DomainError("You cannot decide this approval item", "FORBIDDEN", 403, {
          itemId: pendingItem.id,
        });
      }
    }
    const authorityTools = await resolveTaskAuthorityTools({
      registry: registryStorage,
      orgId,
      task,
    });
    if (!authorityTools.includes(tool)) {
      throw new DomainError(
        "Approval cannot authorize a tool outside the starter's authority",
        "FORBIDDEN",
        403,
        { tool },
      );
    }
    const result = await taskStorage.decideApprovalRequest({
      orgId,
      taskId: task.id,
      requestId: openWithTool.request.id,
      decisions: openWithTool.items.map((pendingItem) => ({
        itemId: pendingItem.id,
        decision,
        reason: typeof body.reason === "string" ? body.reason : null,
      })),
      mode: "explicit",
      actorId: auth.userId,
      now: now(),
    });
    await emitDecisionEffects({
      task,
      request: result.request,
      decidedItemIds: result.decidedItemIds,
      resumedTask: result.resumedTask,
      actorId: auth.userId,
    });
    const firstDecidedId = openWithTool.items[0]!.id;
    const item =
      result.request.items.find((candidate) => candidate.id === firstDecidedId) ??
      openWithTool.items[0]!;
    return ok(
      c,
      parseWire(
        agentRouteTable.recordToolApproval.response,
        {
          id: item.id,
          taskId: task.id,
          tool: item.tool,
          decision: item.decision,
          reason: item.reason,
          actorId: item.decidedBy ?? auth.userId,
          createdAt: item.decidedAt ?? now(),
        },
        "tool approval",
      ),
    );
  });

  routes.put("/tasks/:id/reject", async (c) => {
    const auth = await requireTaskListAccess(c);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    const task = await service.get(orgId, c.req.param("id"));
    if (!task) return c.json({ error: "Not found" }, 404);
    const allowed = await canReviewAgentTask(
      registryStorage,
      orgId,
      task,
      auth.userId,
      auth.permissions,
    );
    if (!allowed) return c.json({ error: "Forbidden" }, 403);
    const audit = writeAuditFromActor({
      type: "human",
      userId: auth.userId,
      permissions: auth.permissions,
    });
    const body = (await c.req.json().catch(() => ({}))) as { reason?: unknown };
    const reason = typeof body.reason === "string" ? body.reason : undefined;
    // Rejecting the run rejects what it proposed: a draft left reviewable after its run was rejected is a
    // change waiting for an apply nobody authorised (F1 review round).
    const rejectDrafts = async () => {
      if (!drafts) return;
      await drafts.rejectForTask(orgId, task.id, auth, audit, reason);
    };
    if (layoutPatchRevert) {
      const revertedLayouts = await revertAgentTaskLayoutPatches(orgId, task, layoutPatchRevert);
      const rejected = await service.reject(orgId, c.req.param("id"), audit);
      await rejectDrafts();
      await taskStorage.resolveReviewRequestsForRun(orgId, task.id).catch((cause) => {
        noteSwallowed("agent.review.resolve-after-task-reject", cause);
      });
      return ok(
        c,
        parseWire(
          agentTaskRejectionDtoSchema,
          { ...rejected, revertedLayouts },
          "agent task rejection",
        ),
      );
    }
    const rejected = await service.reject(orgId, c.req.param("id"), audit);
    await rejectDrafts();
    await taskStorage.resolveReviewRequestsForRun(orgId, task.id).catch((cause) => {
      noteSwallowed("agent.review.resolve-after-task-reject", cause);
    });
    return ok(c, parseWire(agentRouteTable.rejectTask.response, rejected, "agent task"));
  });
}
