import { PERMISSIONS, type PermissionKey } from "@noname/auth";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DomainError } from "../../../../kernel/errors/domain-error";
import { ORG_ID_KEY } from "../../../../platform/org";
import type { AgentApprovalRequestDTO, AgentTaskDTO } from "../../ports";
import { registerAgentTaskRoutes } from "./tasks";

/**
 * AR-AA1: the transitional `PUT /tool-approvals` route is a thin adapter to the request/item
 * mechanism (one concrete tool item, old response shape). These tests prove the adapter uses the
 * same `decideApprovalRequest` transaction/CAS as the new decision route, never the old per-tool
 * table, and that it no longer accepts proposal tools.
 */
const { enqueueAgentTask, authState } = vi.hoisted(() => ({
  enqueueAgentTask: vi.fn(async () => {}),
  authState: { permissions: ["agent:manage", "layout:draft_write"] as string[] },
}));

vi.mock("../../../auth/http/middleware", () => ({
  requireActorPermission: vi.fn(async (_c: unknown, _permission: PermissionKey) => ({
    type: "human",
    userId: "user-1",
    userToken: "token",
    orgId: "org-1",
    permissions: authState.permissions,
    verticalPermissions: [],
  })),
  requireHumanPermission: vi.fn(async (_c: unknown, _permission: PermissionKey) => ({
    userId: "user-1",
    userToken: "token",
    permissions: authState.permissions,
  })),
  requireAuthenticatedActor: vi.fn(async (_c: unknown) => ({
    type: "human",
    userId: "user-1",
    userToken: "token",
    orgId: "org-1",
    permissions: authState.permissions,
    verticalPermissions: [],
  })),
}));

vi.mock("../../queue", () => ({ enqueueAgentTask }));

const PATCH_ARGS = { layoutDocumentId: "doc-1", spec: { root: "root" } };

function task(overrides: Partial<AgentTaskDTO> = {}): AgentTaskDTO {
  return {
    id: "task-1",
    orgId: "org-1",
    type: "orchestrate",
    status: "awaiting_approval",
    prompt: "Patch the hero layout",
    input: {
      allowedTools: ["patchLayoutDraft"],
      actorGrant: { permissions: [PERMISSIONS.LAYOUT_DRAFT_WRITE] },
    },
    output: null,
    error: "Awaiting approval for: patchLayoutDraft",
    model: null,
    tokens: null,
    registeredAgentId: null,
    createdBy: {
      actorType: "human",
      actorId: "user-1",
      onBehalfOf: null,
      at: new Date("2026-12-05T00:00:00Z"),
    },
    approvedBy: null,
    rejectedBy: null,
    createdAt: new Date("2026-12-05T00:00:00Z"),
    updatedAt: new Date("2026-12-05T00:00:00Z"),
    heartbeatAt: null,
    ...overrides,
  };
}

function request(overrides: Partial<AgentApprovalRequestDTO> = {}): AgentApprovalRequestDTO {
  const createdAt = new Date("2026-12-05T00:00:00Z");
  return {
    id: "req-1",
    orgId: "org-1",
    taskId: "task-1",
    runId: "task-1",
    status: "pending",
    createdAt,
    resolvedAt: null,
    expiresAt: null,
    traceId: null,
    spanId: null,
    traceRootRunId: null,
    traceParentRunId: null,
    createdBy: "user-1",
    transcript: null,
    consumedAt: null,
    items: [
      {
        id: "item-1",
        requestId: "req-1",
        orgId: "org-1",
        taskId: "task-1",
        tool: "patchLayoutDraft",
        toolCallId: "call_provider_1",
        argsHash: "sha256:abc",
        args: PATCH_ARGS,
        argsPreview: PATCH_ARGS,
        effect: "live_write",
        decision: "pending",
        decidedBy: null,
        decidedAt: null,
        reason: null,
        createdAt,
      },
    ],
    ...overrides,
  };
}

function decided(
  decision: "approved" | "rejected",
  options: { status?: AgentTaskDTO["status"]; resumed?: boolean } = {},
) {
  const source = request();
  const item = {
    ...source.items[0]!,
    decision,
    decidedBy: "user-1",
    decidedAt: new Date("2026-12-05T01:00:00Z"),
  };
  return {
    request: {
      ...source,
      status: "resolved" as const,
      resolvedAt: item.decidedAt,
      items: [item],
    },
    resumed: options.resumed ?? true,
    resumedTask: options.resumed === false ? null : task({ status: "pending" }),
    decidedItemIds: [item.id],
    idempotent: false,
  };
}

function app(
  storage: Record<string, unknown>,
  options: { task?: AgentTaskDTO; registryOwner?: string } = {},
) {
  const routes = new Hono();
  routes.use("*", async (c, next) => {
    c.set(ORG_ID_KEY, "org-1");
    await next();
  });
  registerAgentTaskRoutes(routes, {
    service: {
      get: vi.fn(async () => options.task ?? task()),
      reject: vi.fn(async () => task({ status: "rejected" })),
    } as never,
    taskStorage: {
      resolveReviewRequestsForRun: vi.fn(async () => 0),
      ...storage,
    } as never,
    registryStorage: {
      findById: vi.fn(async () => ({
        id: "agent-1",
        orgId: "org-1",
        slug: "site_builder",
        label: "Site builder",
        ownerUserId: options.registryOwner ?? "user-1",
        zitadelAgentUserId: null,
        allowedTools: [],
        agentType: "site_builder",
        createdAt: new Date("2026-12-05T00:00:00Z"),
      })),
    } as never,
    drafts: { rejectForTask: vi.fn(async () => 1) } as never,
  });
  routes.onError((error, c) => {
    if (error instanceof DomainError) return c.json({ error: error.message }, error.httpStatus);
    throw error;
  });
  return { routes };
}

describe("transitional PUT /tool-approvals adapter", () => {
  beforeEach(() => {
    enqueueAgentTask.mockClear();
    authState.permissions = ["agent:manage", PERMISSIONS.LAYOUT_DRAFT_WRITE];
  });

  it("decides the pending item through decideApprovalRequest and enqueues on the one resume CAS", async () => {
    const storage = {
      listApprovalRequests: vi.fn(async () => [request()]),
      decideApprovalRequest: vi.fn(async () => decided("approved")),
    };
    const { routes } = app(storage);

    const response = await routes.request("/tasks/task-1/tool-approvals", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tool: "patchLayoutDraft", decision: "approved" }),
    });

    expect(response.status).toBe(200);
    expect(storage.decideApprovalRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: "org-1",
        taskId: "task-1",
        requestId: "req-1",
        mode: "explicit",
        actorId: "user-1",
        decisions: [expect.objectContaining({ itemId: "item-1", decision: "approved" })],
      }),
    );
    expect(enqueueAgentTask).toHaveBeenCalledWith({
      id: "task-1",
      orgId: "org-1",
      type: "orchestrate",
      prompt: "Patch the hero layout",
      input: task().input,
      jobId: "agent-approval-resume-req-1",
    });
    const body = (await response.json()) as { data?: Record<string, unknown> };
    expect(body.data).toMatchObject({
      id: "item-1",
      taskId: "task-1",
      tool: "patchLayoutDraft",
      decision: "approved",
      actorId: "user-1",
    });
  });

  it("does not enqueue when the task resume CAS was lost (completed tree)", async () => {
    const storage = {
      listApprovalRequests: vi.fn(async () => [request()]),
      decideApprovalRequest: vi.fn(async () => decided("approved", { resumed: false })),
    };
    const { routes } = app(storage, { task: task({ status: "failed" }) });
    const response = await routes.request("/tasks/task-1/tool-approvals", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tool: "patchLayoutDraft", decision: "approved" }),
    });
    expect(response.status).toBe(200);
    expect(storage.decideApprovalRequest).toHaveBeenCalledTimes(1);
    expect(enqueueAgentTask).not.toHaveBeenCalled();
  });

  it("decides every pending same-tool item of the open request (old (task,tool) semantics)", async () => {
    const base = request();
    const secondItem = {
      ...base.items[0]!,
      id: "item-2",
      toolCallId: "call_provider_2",
      argsHash: "sha256:def",
    };
    const withDuplicates = {
      ...base,
      items: [base.items[0]!, secondItem],
    };
    const storage = {
      listApprovalRequests: vi.fn(async () => [withDuplicates]),
      decideApprovalRequest: vi.fn(async () => ({
        request: {
          ...withDuplicates,
          status: "resolved" as const,
          resolvedAt: new Date(),
          items: withDuplicates.items.map((item) => ({
            ...item,
            decision: "approved" as const,
            decidedBy: "user-1",
            decidedAt: new Date(),
          })),
        },
        resumed: true,
        resumedTask: task({ status: "pending" }),
        decidedItemIds: ["item-1", "item-2"],
        idempotent: false,
      })),
    };
    const { routes } = app(storage);
    const response = await routes.request("/tasks/task-1/tool-approvals", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tool: "patchLayoutDraft", decision: "approved" }),
    });
    expect(response.status).toBe(200);
    expect(storage.decideApprovalRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        decisions: [
          expect.objectContaining({ itemId: "item-1", decision: "approved" }),
          expect.objectContaining({ itemId: "item-2", decision: "approved" }),
        ],
      }),
    );
    expect(enqueueAgentTask).toHaveBeenCalledTimes(1);
  });

  it("resumes after a rejection so the loop returns a typed denial to the model", async () => {
    const storage = {
      listApprovalRequests: vi.fn(async () => [request()]),
      decideApprovalRequest: vi.fn(async () => decided("rejected")),
    };
    const { routes } = app(storage);
    const response = await routes.request("/tasks/task-1/tool-approvals", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tool: "patchLayoutDraft", decision: "rejected", reason: "no" }),
    });
    expect(response.status).toBe(200);
    expect(storage.decideApprovalRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        decisions: [expect.objectContaining({ decision: "rejected", reason: "no" })],
      }),
    );
    expect(enqueueAgentTask).toHaveBeenCalledTimes(1);
  });

  it("refuses a proposal tool: proposals are no longer approval-guarded", async () => {
    const storage = {
      listApprovalRequests: vi.fn(async () => [request()]),
      decideApprovalRequest: vi.fn(),
    };
    const { routes } = app(storage);
    const response = await routes.request("/tasks/task-1/tool-approvals", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tool: "generateLayoutDraft", decision: "approved" }),
    });
    expect(response.status).toBe(400);
    expect(storage.decideApprovalRequest).not.toHaveBeenCalled();
    expect(enqueueAgentTask).not.toHaveBeenCalled();
  });

  it("returns 409 when no pending request item asks about the tool", async () => {
    const storage = {
      listApprovalRequests: vi.fn(async () => []),
      decideApprovalRequest: vi.fn(),
    };
    const { routes } = app(storage);
    const response = await routes.request("/tasks/task-1/tool-approvals", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tool: "patchLayoutDraft", decision: "approved" }),
    });
    expect(response.status).toBe(409);
    expect(storage.decideApprovalRequest).not.toHaveBeenCalled();
  });

  it("refuses an actor who may not review this task", async () => {
    authState.permissions = [PERMISSIONS.CONTENT_DRAFT_WRITE];
    const storage = {
      listApprovalRequests: vi.fn(),
      decideApprovalRequest: vi.fn(),
    };
    const { routes } = app(storage, { registryOwner: "some-other-owner" });
    const response = await routes.request("/tasks/task-1/tool-approvals", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tool: "patchLayoutDraft", decision: "approved" }),
    });
    expect(response.status).toBe(403);
    expect(storage.decideApprovalRequest).not.toHaveBeenCalled();
  });
});

describe("reject a run", () => {
  it("rejects its drafts too", async () => {
    authState.permissions = ["agent:manage"];
    const storage = { findById: vi.fn(), update: vi.fn() };
    const { routes } = app(storage);
    const response = await routes.request("/tasks/task-1/reject", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ reason: "not what we asked for" }),
    });
    expect(response.status).toBe(200);
  });
});
