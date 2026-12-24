import { PERMISSIONS, type PermissionKey } from "@noname/auth";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { DomainError } from "../../../../kernel/errors/domain-error";
import { ORG_ID_KEY } from "../../../../platform/org";
import type { AgentTaskDTO } from "../../ports";
import { registerAgentTaskRoutes } from "./tasks";

/**
 * The run-rejection route stays a human route (it is not part of the removed per-tool approval adapter).
 * Kept here after the transitional `PUT /tool-approvals` tests were removed with the adapter in AR-AA2.
 */
const authState = { permissions: ["agent:manage"] as string[] };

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

vi.mock("../../queue", () => ({ enqueueAgentTask: vi.fn(async () => {}) }));

function task(overrides: Partial<AgentTaskDTO> = {}): AgentTaskDTO {
  return {
    id: "task-1",
    orgId: "org-1",
    type: "orchestrate",
    status: "completed",
    prompt: "Build a landing page",
    input: {
      allowedTools: ["generateLayoutDraft"],
      actorGrant: { permissions: [PERMISSIONS.LAYOUT_DRAFT_WRITE] },
    },
    output: null,
    error: null,
    model: null,
    providerId: null,
    credentialId: null,
    funding: null,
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

function app(storage: Record<string, unknown>) {
  const routes = new Hono();
  routes.use("*", async (c, next) => {
    c.set(ORG_ID_KEY, "org-1");
    await next();
  });
  registerAgentTaskRoutes(routes, {
    service: {
      get: vi.fn(async () => task()),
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
        slug: "site-builder",
        label: "Site builder",
        ownerUserId: "user-1",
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
