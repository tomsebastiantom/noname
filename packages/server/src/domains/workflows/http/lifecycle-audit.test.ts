import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { runWithRequestContext } from "../../../kernel/http/request-context";
import type { WorkflowDocumentAuditEvent } from "../definition-audit";
import { createMemoryWorkflowStore } from "../memory-store";
import { createWorkflowService, type WorkflowService } from "../service";
import { createWorkflowsRoutes } from "./api";

/**
 * L107 — HTTP duplicate regression.
 *
 * The route must never emit a lifecycle row: the real service owns the one row per successful create/save/publish/retire
 * through the sink it was constructed with. The routes here are constructed with **no** audit option, so any row in
 * `recorded` can only have come from the service.
 */
const { requireAuthMock, requireActorPermissionMock, requireActorMock } = vi.hoisted(() => ({
  requireAuthMock: vi.fn(),
  requireActorPermissionMock: vi.fn(),
  requireActorMock: vi.fn(),
}));

vi.mock("../../../kernel/auth/http/guards", () => ({
  requireAuthenticatedUser: requireAuthMock,
  requireActorPermission: requireActorPermissionMock,
  requireAuthenticatedActor: requireActorMock,
}));

const validDocument = {
  name: "order-thanks",
  trigger: { event: "order.paid" },
  steps: [
    { id: "wait", kind: "wait", params: { days: 2 } },
    { id: "ask", kind: "send", params: { trigger: "review.request", channel: "email" } },
  ],
};

function app(service: WorkflowService) {
  const routes = new Hono();
  routes.use("*", async (c, next) => {
    c.set("orgId", "org-1");
    await runWithRequestContext("req-http-lifecycle", async () => {
      await next();
    });
  });
  routes.route("/api/workflows", createWorkflowsRoutes(service));
  return routes;
}

function humanActor(): Record<string, unknown> {
  return {
    type: "human",
    userId: "admin-1",
    userToken: "t",
    permissions: ["runtime:define", "runtime:read", "workflows:draft"],
    verticalPermissions: [],
  };
}

function setActor(actor: Record<string, unknown>) {
  requireActorPermissionMock.mockResolvedValue(actor);
  requireActorMock.mockResolvedValue(actor);
}

describe("the service is the single lifecycle audit authority over HTTP", () => {
  beforeEach(() => {
    requireAuthMock.mockReset();
    requireAuthMock.mockResolvedValue({ userId: "admin-1", userToken: "t", payload: {} });
    requireActorPermissionMock.mockReset();
    requireActorMock.mockReset();
    setActor(humanActor());
  });

  it("records exactly one row per create/save/publish/retire and none from the route", async () => {
    const recorded: WorkflowDocumentAuditEvent[] = [];
    const store = createMemoryWorkflowStore();
    const service = createWorkflowService({
      store,
      ports: {
        notify: vi.fn(async () => ({ deliveryId: "delivery-1" })),
        audienceMemberships: vi.fn(async () => []),
      },
      documentAudit: (event) => {
        recorded.push(event);
      },
    });
    const client = app(service);
    const json = { "content-type": "application/json" };

    const created = await client.request("/api/workflows", {
      method: "POST",
      headers: json,
      body: JSON.stringify({ document: validDocument }),
    });
    expect(created.status).toBe(200);
    const createdBody = (await created.json()) as {
      data: { id: string; versions: { id: string; status: string }[] };
    };
    const workflowId = createdBody.data.id;
    const draft = createdBody.data.versions.find((version) => version.status === "draft");
    if (!draft) throw new Error("create answered no working draft");

    const saved = await client.request(`/api/workflows/${workflowId}/draft`, {
      method: "PUT",
      headers: json,
      body: JSON.stringify({ document: validDocument }),
    });
    expect(saved.status).toBe(200);

    const published = await client.request(`/api/workflows/${workflowId}/publish`, {
      method: "POST",
    });
    expect(published.status).toBe(200);

    const retired = await client.request(
      `/api/workflows/${workflowId}/versions/${draft.id}/retire`,
      { method: "POST" },
    );
    expect(retired.status).toBe(200);

    expect(recorded).toHaveLength(4);
    expect(recorded.map((event) => event.action)).toEqual([
      "workflow.definition.drafted",
      "workflow.definition.draft_saved",
      "workflow.definition.published",
      "workflow.definition.retired",
    ]);
    for (const event of recorded) {
      expect(event).toMatchObject({
        orgId: "org-1",
        actorId: "admin-1",
        actorKind: "human",
        workflowId,
        definitionId: draft.id,
        requestId: "req-http-lifecycle",
      });
    }

    // A refused repeat is still no row: the service emits only after a successful write.
    const refused = await client.request(
      `/api/workflows/${workflowId}/versions/${draft.id}/retire`,
      { method: "POST" },
    );
    expect(refused.status).toBe(409);
    expect(recorded).toHaveLength(4);
  });

  it("carries agent identity and onBehalfOf from the route into the service row, once per act", async () => {
    setActor({
      type: "agent",
      agentSlug: "review-agent",
      onBehalfOf: "user-1",
      orgId: "org-1",
      permissions: ["workflows:draft"],
      verticalPermissions: [],
    });
    const recorded: WorkflowDocumentAuditEvent[] = [];
    const service = createWorkflowService({
      store: createMemoryWorkflowStore(),
      ports: {
        notify: vi.fn(async () => ({ deliveryId: "delivery-1" })),
        audienceMemberships: vi.fn(async () => []),
      },
      documentAudit: (event) => {
        recorded.push(event);
      },
    });
    const client = app(service);
    const json = { "content-type": "application/json" };

    const created = await client.request("/api/workflows", {
      method: "POST",
      headers: json,
      body: JSON.stringify({ document: validDocument }),
    });
    expect(created.status).toBe(200);
    const createdBody = (await created.json()) as {
      data: { id: string; versions: { id: string; status: string }[] };
    };
    const workflowId = createdBody.data.id;
    const draft = createdBody.data.versions.find((version) => version.status === "draft");
    if (!draft) throw new Error("create answered no working draft");

    const saved = await client.request(`/api/workflows/${workflowId}/draft`, {
      method: "PUT",
      headers: json,
      body: JSON.stringify({ document: validDocument }),
    });
    expect(saved.status).toBe(200);

    expect(recorded.map((event) => event.action)).toEqual([
      "workflow.definition.drafted",
      "workflow.definition.draft_saved",
    ]);
    for (const event of recorded) {
      expect(event).toMatchObject({
        orgId: "org-1",
        actorId: "review-agent",
        actorKind: "agent",
        onBehalfOf: "user-1",
        workflowId,
        definitionId: draft.id,
        requestId: "req-http-lifecycle",
      });
    }
  });
});
