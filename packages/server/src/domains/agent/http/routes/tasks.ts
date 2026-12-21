import {
  PERMISSIONS,
  type PermissionKey,
  type VerticalPermissionKey,
  writeAuditFromActor,
} from "@noname/auth";
import {
  APPROVAL_GUARDED_TOOLS,
  agentRouteTable,
  agentTaskListQuerySchema,
  agentTaskRejectionDtoSchema,
  agentToolApprovalListQuerySchema,
} from "@noname/contracts";
import type { Context, Hono } from "hono";
import { ServiceUnavailableError, ValidationError } from "../../../../kernel/errors/domain-error";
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
import { requireActorPermission } from "../../../auth/http/middleware";
import { emitApprovalDecisionSpans, readApprovalPark } from "../../approval-park";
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
import type { AgentTaskDTO, AgentTaskFilters, AgentTaskType } from "../../ports";
import { boundPrompt } from "../../prompt-bounds";
import { enqueueAgentTask } from "../../queue";
import { revertAgentTaskLayoutPatches } from "../../revert-layout-patch";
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

/**
 * Whether this tool was actually part of the blocked set that parked the task. A decision for an
 * unguarded or unrelated tool is recorded but must not resume the run.
 */
function wasBlockedForApproval(task: { error: string | null }, tool: string): boolean {
  // The parked error is the exact blocked set written by parkForApproval; a guarded tool merely
  // being in the run's allowlist does not make it part of this park.
  const prefix = "Awaiting approval for:";
  if (typeof task.error !== "string" || !task.error.startsWith(prefix)) return false;
  return task.error
    .slice(prefix.length)
    .split(",")
    .map((value) => value.trim())
    .includes(tool);
}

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

  routes.put("/tasks/:id/tool-approvals", async (c) => {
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
    const body = await c.req.json<{ tool?: unknown; decision?: unknown; reason?: unknown }>();
    const tool = typeof body.tool === "string" ? body.tool.trim() : "";
    if (!tool) return c.json({ error: "tool is required" }, 400);
    if (body.decision !== "approved" && body.decision !== "rejected") {
      return c.json({ error: "decision must be approved or rejected" }, 400);
    }
    const guarded = (APPROVAL_GUARDED_TOOLS as readonly string[]).includes(tool);
    if (!guarded) {
      return c.json({ error: "tool is not approval-guarded" }, 400);
    }
    // AR-T1 idempotency: a decision replaces the one row per (task, tool); only the first decision
    // for a parked tool call emits its approval span (duplicates/replacements do not duplicate it).
    let hadPriorDecision = true;
    let priorDecisionKnown = false;
    if (typeof taskStorage.findToolApproval === "function") {
      try {
        hadPriorDecision = (await taskStorage.findToolApproval(orgId, task.id, tool)) !== null;
        priorDecisionKnown = true;
      } catch (cause) {
        noteSwallowed("agent.approval.decision-lookup", cause);
      }
    }
    const approval = await taskStorage.recordToolApproval({
      orgId,
      taskId: task.id,
      tool,
      decision: body.decision,
      reason: typeof body.reason === "string" ? body.reason : null,
      actorId: auth.userId,
    });
    recordAgentApprovalDecision({
      decision: body.decision,
      ...(task.status === "awaiting_approval"
        ? { waitSeconds: (now().getTime() - task.updatedAt.getTime()) / 1000 }
        : {}),
    });
    const awaiting = task.status === "awaiting_approval";
    const blocked = awaiting && wasBlockedForApproval(task, tool);
    let resumed: AgentTaskDTO | null = null;
    // Resume the run after a decision on a guarded tool that actually blocked it. A rejection is
    // resumed too: the agent loop consumes it as an explicit `approval_rejected` terminal outcome,
    // and a later approval that corrects the row before the child reads it is still honoured (the
    // row is an upsert). Decisions for unguarded/unrelated tools, or after the task is no longer
    // parked, change nothing.
    if (blocked) {
      resumed = await taskStorage.resumeFromApproval(orgId, task.id);
    }
    // AR-T1: emit for any decision whose tool is in the persisted park record, independent of the
    // resume CAS (enqueue stays CAS-gated). A winning resume always emits; a later distinct tool
    // decision on an already-resumed run emits once (no prior decision row). A CAS no-op while the
    // row is still awaiting emits nothing — the winner owns the transition and its span.
    const parkedTool = readApprovalPark(task.output)?.toolCalls.some(
      (call) => call.toolName === tool,
    );
    const shouldEmit =
      parkedTool === true &&
      (resumed !== null || ((!awaiting || !blocked) && priorDecisionKnown && !hadPriorDecision));
    if (shouldEmit) {
      // Trace emission is observational and must never delay or block the enqueue/response.
      void emitApprovalDecisionSpans({
        ...(deps.traces ? { traces: deps.traces } : {}),
        orgId,
        task,
        tool,
        decision: body.decision,
        approval,
      }).catch((cause) => noteSwallowed("agent.approval.trace-decision-route", cause));
    }
    if (resumed) {
      // F1 review P1-3: the row going back to `pending` is not the same as the job existing. Enqueue it through
      // the one helper create uses, or park → approve → draft never runs (the only producer used to be create).
      await enqueueAgentTask({
        id: resumed.id,
        orgId,
        type: resumed.type,
        prompt: resumed.prompt,
        input: resumed.input,
      });
    }
    return ok(c, parseWire(agentRouteTable.recordToolApproval.response, approval, "tool approval"));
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
    return ok(c, parseWire(agentRouteTable.rejectTask.response, rejected, "agent task"));
  });
}
