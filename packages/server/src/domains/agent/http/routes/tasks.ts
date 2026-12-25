import {
  PERMISSIONS,
  type PermissionKey,
  type VerticalPermissionKey,
  writeAuditFromActor,
} from "@noname/auth";
import {
  agentApprovalDecisionInputSchema,
  agentApprovalDecisionResultSchema,
  agentApprovalRequestListDtoSchema,
  agentCatalogueEntry,
  agentRouteTable,
  agentTaskListQuerySchema,
  agentTaskRejectionDtoSchema,
  llmRunInputSchema,
  unresolvedAgentActor,
} from "@noname/contracts";
import type { Context, Hono } from "hono";
import type { UserIdentityResolver } from "../../../../kernel/auth/user-identity";
import {
  DomainError,
  ServiceUnavailableError,
  ValidationError,
} from "../../../../kernel/errors/domain-error";
import {
  type CursorPosition,
  parsePageQuery,
  parsePageRequest,
} from "../../../../kernel/http/pagination";
import { parseWire } from "../../../../kernel/http/parsed-response";
import { created, ok } from "../../../../kernel/http/respond";
import { recordAgentApprovalDecision } from "../../../../kernel/runtime/metrics";
import { getOrgId } from "../../../../platform/org";
import { noteSwallowed } from "../../../../platform/swallowed";
import { requireActorPermission, requireAuthenticatedActor } from "../../../auth/http/middleware";
import { type AgentActorViewer, resolveAgentActors } from "../../actor-identity";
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
  type AgentListPageQuery,
  agentCursorCodec,
  agentTasksFingerprint,
  assertAgentListCursorPosition,
} from "../../pagination";
import type {
  AgentTaskDTO,
  AgentTaskFilters,
  AgentTaskStorage,
  AgentTaskType,
  TaskAuditRecord,
} from "../../ports";
import { boundPrompt } from "../../prompt-bounds";
import { enqueueAgentTask } from "../../queue";
import { revertAgentTaskLayoutPatches } from "../../revert-layout-patch";
import { resolveRunAllowedTools } from "../../run-tools";
import {
  canReviewAgentTask,
  isRegisteredAgentOwner,
  isStoreAgentAdmin,
} from "../../task-review-guard";
import type { AgentRouteDeps } from "./deps";

/**
 * Tenant-facing projection of a run (RFC §6.4): a platform-funded run records the internal routing
 * credential on the row/ledger, but the tenant never sees a platform credential id — BYOK runs
 * expose the tenant's own credential id.
 */
async function wireTasks(
  tasks: AgentTaskDTO[],
  orgId: string,
  identity: UserIdentityResolver,
  viewer: AgentActorViewer,
): Promise<Record<string, unknown>[]> {
  const auditIds = tasks.flatMap((task) =>
    [task.createdBy, task.approvedBy, task.rejectedBy]
      .filter(
        (record): record is TaskAuditRecord => record !== null && record.actorType === "human",
      )
      .map((record) => record.actorId),
  );
  const actors = await resolveAgentActors(identity, orgId, auditIds, viewer);
  const wireAudit = (record: TaskAuditRecord | null): unknown => {
    if (!record) return null;
    if (record.actorType !== "human") return record;
    return {
      ...record,
      actor: actors.get(record.actorId) ?? unresolvedAgentActor(record.actorId),
    };
  };
  return tasks.map((task) => {
    // Tenant-facing projection: a platform-funded run's routing credential never leaves the server.
    const wired =
      task.funding === "platform" && task.credentialId !== null
        ? { ...task, credentialId: null }
        : task;
    return {
      ...wired,
      createdBy: wireAudit(wired.createdBy),
      approvedBy: wireAudit(wired.approvedBy),
      rejectedBy: wireAudit(wired.rejectedBy),
    };
  });
}

async function wireTask(
  task: AgentTaskDTO,
  orgId: string,
  identity: UserIdentityResolver,
  viewer: AgentActorViewer,
): Promise<Record<string, unknown>> {
  const [wired] = await wireTasks([task], orgId, identity, viewer);
  return wired ?? {};
}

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
  const {
    service,
    registryStorage,
    layoutPatchRevert,
    taskStorage,
    drafts,
    pagePublisher,
    documentAccess,
  } = deps;
  const now = deps.now ?? (() => new Date());
  if (!registryStorage) {
    throw new ServiceUnavailableError("Agent task routes require registryStorage");
  }

  routes.post("/tasks", async (c) => {
    const auth = await requireTaskActorAccess(c);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    const body = await c.req.json<{
      type: string;
      prompt: string;
      input?: Record<string, unknown>;
      registeredAgentId?: string | null;
      /** Per-run model choice (RFC §6.4): `{ providerId, modelId }`. Validated against the effective policy. */
      model?: unknown;
      /** Optional explicit BYOK credential choice; platform credentials are routed, never named. */
      credentialId?: unknown;
    }>();
    let requestedModel: { providerId: string; modelId: string } | null = null;
    let requestedCredentialId: string | null = null;
    if (body.model !== undefined || body.credentialId !== undefined) {
      const parsedRun = llmRunInputSchema.safeParse({
        model: body.model,
        ...(body.credentialId !== undefined ? { credentialId: body.credentialId } : {}),
      });
      if (!parsedRun.success) {
        const issue = parsedRun.error.issues[0];
        throw new ValidationError(
          issue?.path.join(".") || "model",
          issue?.message ?? "Invalid model selection",
        );
      }
      requestedModel = parsedRun.data.model;
      requestedCredentialId = parsedRun.data.credentialId ?? null;
    }
    const registeredAgentId = body.registeredAgentId ?? null;
    let registeredAgentType: string | null = null;
    if (registeredAgentId) {
      const allowed =
        isStoreAgentAdmin(auth.permissions) ||
        (await isRegisteredAgentOwner(registryStorage, orgId, registeredAgentId, auth.userId));
      if (!allowed) return c.json({ error: "Forbidden" }, 403);
      // AR-AA1/I1: a run may not start without at least one catalogue tool inside the starter's
      // own permission ceiling. The same resolver the offer/dispatch path uses decides this.
      const agent = await registryStorage.findById(orgId, registeredAgentId);
      registeredAgentType = agent?.agentType ?? null;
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
    const input = withoutReservedAgentInput(body.input ?? {});
    let pageAddress: { path: string; locale: string } | undefined;
    if (input.pageAddress !== undefined) {
      if (!pagePublisher) {
        throw new ServiceUnavailableError(
          "Page address validation is not wired on this deployment",
        );
      }
      pageAddress = await pagePublisher.checkPageAddress({
        orgId,
        pageAddress: input.pageAddress,
      });
    }
    const targetLayoutId =
      typeof input.targetLayoutDocumentId === "string" ? input.targetLayoutDocumentId.trim() : "";
    if (registeredAgentType === "site_builder" && pageAddress === undefined) {
      if (!targetLayoutId) {
        return c.json(
          {
            error: "A page address is required to start a new page-building run",
            code: "page_address_required",
          },
          400,
        );
      }
      if (!documentAccess) {
        throw new ServiceUnavailableError(
          "Validating a targeted layout is not wired on this deployment",
        );
      }
      const targetLayout = await documentAccess.findDocumentById(orgId, targetLayoutId);
      if (!targetLayout || targetLayout.orgId !== orgId || targetLayout.type !== "layout") {
        return c.json(
          {
            error: "The target layout does not exist for this tenant",
            code: "target_layout_not_found",
          },
          400,
        );
      }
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
          ...input,
          ...(pageAddress ? { pageAddress, targetLocale: pageAddress.locale } : {}),
          actorGrant: {
            permissions: auth.permissions,
            verticalPermissions: auth.verticalPermissions,
          },
        },
        registeredAgentId,
        requestedModel,
        requestedCredentialId,
        // The authenticated human is the user/member policy scope for the run (never taken from the body).
        starterUserId: auth.userId,
      },
      audit,
    );
    return created(
      c,
      parseWire(
        agentRouteTable.createTask.response,
        await wireTask(task, orgId, deps.identity, {
          userId: auth.userId,
          permissions: auth.permissions,
        }),
        "agent task",
      ),
    );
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
    let pageRequest: AgentListPageQuery = { limit: parsed.data.limit, position: null };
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
    return ok(
      c,
      parseWire(
        agentRouteTable.tasks.response,
        {
          ...page,
          items: await wireTasks(page.items, orgId, deps.identity, {
            userId: auth.userId,
            permissions: auth.permissions,
          }),
        },
        "agent tasks",
      ),
    );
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
    return ok(
      c,
      parseWire(
        agentRouteTable.task.response,
        await wireTask(task, orgId, deps.identity, {
          userId: auth.userId,
          permissions: auth.permissions,
        }),
        "agent task",
      ),
    );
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
    return ok(
      c,
      parseWire(
        agentRouteTable.approveTask.response,
        await wireTask(approved, orgId, deps.identity, {
          userId: auth.userId,
          permissions: auth.permissions,
        }),
        "agent task",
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
          {
            ...(await wireTask(rejected, orgId, deps.identity, {
              userId: auth.userId,
              permissions: auth.permissions,
            })),
            revertedLayouts,
          },
          "agent task rejection",
        ),
      );
    }
    const rejected = await service.reject(orgId, c.req.param("id"), audit);
    await rejectDrafts();
    await taskStorage.resolveReviewRequestsForRun(orgId, task.id).catch((cause) => {
      noteSwallowed("agent.review.resolve-after-task-reject", cause);
    });
    return ok(
      c,
      parseWire(
        agentRouteTable.rejectTask.response,
        await wireTask(rejected, orgId, deps.identity, {
          userId: auth.userId,
          permissions: auth.permissions,
        }),
        "agent task",
      ),
    );
  });
}
