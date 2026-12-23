import { PERMISSIONS } from "@noname/auth";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { ORG_ID_KEY } from "../../../../platform/org";
import type { AgentTaskDTO } from "../../ports";
import { registerAgentTaskRoutes } from "./tasks";

vi.mock("../../../auth/http/middleware", () => ({
  requireActorPermission: vi.fn(async () => ({
    type: "human",
    userId: "user-1",
    userToken: "token",
    orgId: "org-1",
    permissions: [PERMISSIONS.AGENT_MANAGE],
    verticalPermissions: [],
  })),
  requireHumanPermission: vi.fn(async () => ({
    userId: "user-1",
    userToken: "token",
    permissions: [PERMISSIONS.AGENT_MANAGE],
  })),
}));

vi.mock("../../queue", () => ({ enqueueAgentTask: vi.fn(async () => {}) }));

describe("POST /tasks input trust boundary (AR-D1)", () => {
  it("strips authority-sensitive internal keys and records the real actor grant", async () => {
    const create = vi.fn(
      async (_orgId: string, input: Record<string, unknown>) =>
        ({
          id: "task-1",
          orgId: "org-1",
          type: "generate_layout",
          status: "pending",
          prompt: "Draft it",
          input: input.input ?? {},
          output: null,
          error: null,
          model: null,
          tokens: null,
          registeredAgentId: null,
          createdBy: null,
          approvedBy: null,
          rejectedBy: null,
          createdAt: new Date("2026-12-20T00:00:00Z"),
          updatedAt: new Date("2026-12-20T00:00:00Z"),
          heartbeatAt: null,
        }) as AgentTaskDTO,
    );
    const routes = new Hono();
    routes.use("*", async (c, next) => {
      c.set(ORG_ID_KEY, "org-1");
      await next();
    });
    registerAgentTaskRoutes(routes, {
      service: {
        create,
        get: vi.fn(),
        reject: vi.fn(),
      } as never,
      taskStorage: {} as never,
      registryStorage: { findById: vi.fn(async () => null) } as never,
      drafts: { rejectForTask: vi.fn() } as never,
    });

    const response = await routes.request("/tasks", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        type: "generate_layout",
        prompt: "Draft it",
        input: {
          targetLayoutDocumentId: "layout-1",
          actorGrant: { permissions: ["auth:manage"] },
          agentType: "ops",
          allowedTools: ["patchLayoutDraft"],
          onBehalfOf: "someone-else",
          actionCeiling: 999,
          maxSteps: 999,
          agentSlug: "forged",
          taskId: "forged",
          __workflow: { parentRunId: "forged" },
          __workflowTrace: { traceId: "forged" },
        },
      }),
    });

    expect(response.status).toBe(201);
    const [orgId, input] = create.mock.calls[0] as [string, Record<string, unknown>];
    expect(orgId).toBe("org-1");
    expect(input.input).toMatchObject({
      targetLayoutDocumentId: "layout-1",
      actorGrant: { permissions: [PERMISSIONS.AGENT_MANAGE], verticalPermissions: [] },
    });
    const recorded = input.input as Record<string, unknown>;
    for (const key of [
      "agentType",
      "allowedTools",
      "onBehalfOf",
      "actionCeiling",
      "maxSteps",
      "agentSlug",
      "taskId",
      "__workflow",
      "__workflowTrace",
    ]) {
      expect(recorded).not.toHaveProperty(key);
    }
  });

  it("canonicalizes the planned page address through the page publisher before storing it", async () => {
    const create = vi.fn(
      async (_orgId: string, input: Record<string, unknown>) =>
        ({
          id: "task-1",
          orgId: "org-1",
          type: "orchestrate",
          status: "pending",
          prompt: "Build a page",
          input: input.input ?? {},
          output: null,
          error: null,
          model: null,
          tokens: null,
          registeredAgentId: "agent-1",
          createdBy: null,
          approvedBy: null,
          rejectedBy: null,
          createdAt: new Date("2026-12-20T00:00:00Z"),
          updatedAt: new Date("2026-12-20T00:00:00Z"),
          heartbeatAt: null,
        }) as AgentTaskDTO,
    );
    const checkPageAddress = vi.fn(async () => ({
      path: "/community-pottery-studio",
      locale: "en-US",
    }));
    const routes = new Hono();
    routes.use("*", async (c, next) => {
      c.set(ORG_ID_KEY, "org-1");
      await next();
    });
    registerAgentTaskRoutes(routes, {
      service: { create, get: vi.fn(), reject: vi.fn() } as never,
      taskStorage: {} as never,
      registryStorage: { findById: vi.fn(async () => null) } as never,
      drafts: { rejectForTask: vi.fn() } as never,
      pagePublisher: { checkPageAddress } as never,
    });

    const response = await routes.request("/tasks", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        type: "orchestrate",
        prompt: "Build a page",
        registeredAgentId: "agent-1",
        input: { pageAddress: { path: "//community-pottery-studio/", locale: "en-us" } },
      }),
    });

    expect(response.status).toBe(201);
    expect(checkPageAddress).toHaveBeenCalledWith({
      orgId: "org-1",
      pageAddress: { path: "//community-pottery-studio/", locale: "en-us" },
    });
    const [, input] = create.mock.calls[0] as [string, Record<string, unknown>];
    expect((input.input as Record<string, unknown>).pageAddress).toEqual({
      path: "/community-pottery-studio",
      locale: "en-US",
    });
  });
});
