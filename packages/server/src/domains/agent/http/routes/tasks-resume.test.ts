import { PERMISSIONS, type PermissionKey } from "@noname/auth";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DomainError } from "../../../../kernel/errors/domain-error";
import { ORG_ID_KEY } from "../../../../platform/org";
import type { AgentTaskDTO } from "../../ports";
import { registerAgentTaskRoutes } from "./tasks";

/**
 * F1 review P1-3: resuming a parked run must actually enqueue a job.
 *
 * The only producer of agent jobs used to be `service.create`; this route reset the row to `pending` and nothing
 * ever claimed it, so park → approve → draft could not happen. The assertion is on the shared `enqueueAgentTask`.
 */
const { enqueueAgentTask } = vi.hoisted(() => ({ enqueueAgentTask: vi.fn(async () => {}) }));

vi.mock("../../../auth/http/middleware", () => ({
  // The task routes resolve the actor through the shared guard (F4 records the delegator's grant from it), so the mock
  // must provide the same function the routes call — including the vertical half of the grant.
  requireActorPermission: vi.fn(async (_c: unknown, _permission: PermissionKey) => ({
    type: "human",
    userId: "user-1",
    userToken: "token",
    orgId: "org-1",
    permissions: [PERMISSIONS.AGENT_MANAGE],
    verticalPermissions: [],
  })),
  requireHumanPermission: vi.fn(async (_c: unknown, _permission: PermissionKey) => ({
    userId: "user-1",
    userToken: "token",
    permissions: [PERMISSIONS.AGENT_MANAGE],
  })),
}));

vi.mock("../../queue", () => ({ enqueueAgentTask }));

function task(overrides: Partial<AgentTaskDTO> = {}): AgentTaskDTO {
  return {
    id: "task-1",
    orgId: "org-1",
    type: "orchestrate",
    status: "awaiting_approval",
    prompt: "Draft a hero layout",
    input: { allowedTools: ["generateLayoutDraft"] },
    output: null,
    error: null,
    model: null,
    tokens: null,
    registeredAgentId: "agent-1",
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

function app(
  storage: Record<string, unknown>,
  options: { onTaskTerminal?: (input: unknown) => Promise<void> } = {},
) {
  const routes = new Hono();
  routes.use("*", async (c, next) => {
    c.set(ORG_ID_KEY, "org-1");
    await next();
  });
  const drafts = { rejectForTask: vi.fn(async () => 1) };
  registerAgentTaskRoutes(routes, {
    service: {
      get: vi.fn(async () => task()),
      reject: vi.fn(async () => task({ status: "rejected" })),
    } as never,
    taskStorage: storage as never,
    registryStorage: {
      findById: vi.fn(async () => ({
        id: "agent-1",
        orgId: "org-1",
        slug: "site_builder",
        label: "Site builder",
        ownerUserId: "user-1",
        zitadelAgentUserId: null,
        allowedTools: [],
        agentType: "site_builder",
        createdAt: new Date("2026-12-05T00:00:00Z"),
      })),
    } as never,
    drafts: drafts as never,
    ...(options.onTaskTerminal ? { onTaskTerminal: options.onTaskTerminal } : {}),
  });
  routes.onError((error, c) => {
    if (error instanceof DomainError) return c.json({ error: error.message }, error.httpStatus);
    throw error;
  });
  return { routes, drafts };
}

describe("resume a parked run", () => {
  beforeEach(() => {
    enqueueAgentTask.mockClear();
  });

  it("enqueues the job when the last needed tool is approved", async () => {
    const resumed = task({ status: "pending" });
    const storage = {
      approvedTools: vi.fn(async () => ["generateLayoutDraft"]),
      rejectedTools: vi.fn(async () => []),
      resumeFromApproval: vi.fn(async () => resumed),
      recordToolApproval: vi.fn(async () => ({
        id: "a1",
        taskId: "task-1",
        tool: "generateLayoutDraft",
        decision: "approved",
        reason: null,
        actorId: "user-1",
        createdAt: new Date(),
      })),
    };
    const { routes } = app(storage);

    const response = await routes.request("/tasks/task-1/tool-approvals", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tool: "generateLayoutDraft", decision: "approved" }),
    });

    expect(response.status).toBe(200);
    expect(storage.resumeFromApproval).toHaveBeenCalledWith("org-1", "task-1");
    expect(enqueueAgentTask).toHaveBeenCalledWith({
      id: "task-1",
      orgId: "org-1",
      type: "orchestrate",
      prompt: "Draft a hero layout",
      input: { allowedTools: ["generateLayoutDraft"] },
    });
  });

  it("does not enqueue when the run did not actually resume", async () => {
    const storage = {
      approvedTools: vi.fn(async () => []),
      rejectedTools: vi.fn(async () => []),
      // The row was no longer parked (a completed run); the CAS returned null.
      resumeFromApproval: vi.fn(async () => null),
      recordToolApproval: vi.fn(async () => ({
        id: "a1",
        taskId: "task-1",
        tool: "generateLayoutDraft",
        decision: "approved",
        reason: null,
        actorId: "user-1",
        createdAt: new Date(),
      })),
    };
    const { routes } = app(storage);

    await routes.request("/tasks/task-1/tool-approvals", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tool: "generateLayoutDraft", decision: "approved" }),
    });

    expect(enqueueAgentTask).not.toHaveBeenCalled();
  });
});

describe("reject a run", () => {
  it("rejects its drafts too", async () => {
    const storage = { findById: vi.fn(), update: vi.fn() };
    const { routes, drafts } = app(storage);

    const response = await routes.request("/tasks/task-1/reject", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ reason: "not what we asked for" }),
    });

    expect(response.status).toBe(200);
    expect(drafts.rejectForTask).toHaveBeenCalledWith(
      "org-1",
      "task-1",
      expect.objectContaining({ userId: "user-1" }),
      expect.objectContaining({ actorType: "human" }),
      "not what we asked for",
    );
  });
});

describe("reject a guarded tool on a parked run (AR-D1)", () => {
  it("terminalizes the child with approval_rejected and notifies the terminal hook", async () => {
    const failed = task({ status: "failed", error: "approval_rejected: generateLayoutDraft: no" });
    const onTaskTerminal = vi.fn(async () => {});
    const storage = {
      approvedTools: vi.fn(async () => []),
      rejectedTools: vi.fn(async () => ["generateLayoutDraft"]),
      resumeFromApproval: vi.fn(async () => null),
      cancelActive: vi.fn(async () => failed),
      recordToolApproval: vi.fn(async () => ({
        id: "a1",
        taskId: "task-1",
        tool: "generateLayoutDraft",
        decision: "rejected",
        reason: "no",
        actorId: "user-1",
        createdAt: new Date(),
      })),
    };
    const { routes } = app(storage, { onTaskTerminal });

    const response = await routes.request("/tasks/task-1/tool-approvals", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        tool: "generateLayoutDraft",
        decision: "rejected",
        reason: "no",
      }),
    });

    expect(response.status).toBe(200);
    expect(storage.resumeFromApproval).not.toHaveBeenCalled();
    expect(storage.cancelActive).toHaveBeenCalledWith(
      "org-1",
      "task-1",
      "approval_rejected: generateLayoutDraft: no",
    );
    expect(onTaskTerminal).toHaveBeenCalledWith({
      orgId: "org-1",
      taskId: "task-1",
      status: "failed",
      error: "approval_rejected: generateLayoutDraft: no",
    });
    expect(enqueueAgentTask).not.toHaveBeenCalled();
  });

  it("does not notify when a concurrent terminal transition won the CAS", async () => {
    const onTaskTerminal = vi.fn(async () => {});
    const storage = {
      approvedTools: vi.fn(async () => []),
      rejectedTools: vi.fn(async () => ["generateLayoutDraft"]),
      resumeFromApproval: vi.fn(async () => null),
      cancelActive: vi.fn(async () => null),
      recordToolApproval: vi.fn(async () => ({
        id: "a1",
        taskId: "task-1",
        tool: "generateLayoutDraft",
        decision: "rejected",
        reason: null,
        actorId: "user-1",
        createdAt: new Date(),
      })),
    };
    const { routes } = app(storage, { onTaskTerminal });

    await routes.request("/tasks/task-1/tool-approvals", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tool: "generateLayoutDraft", decision: "rejected" }),
    });

    expect(onTaskTerminal).not.toHaveBeenCalled();
  });
});
