import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkflowService } from "../service";
import { createWorkflowsRoutes } from "./api";

const { requireAuthMock, requireActorPermissionMock } = vi.hoisted(() => ({
  requireAuthMock: vi.fn(),
  requireActorPermissionMock: vi.fn(),
}));

vi.mock("../../../kernel/auth/http/guards", () => ({
  requireAuthenticatedUser: requireAuthMock,
  requireActorPermission: requireActorPermissionMock,
}));

function app(service?: WorkflowService) {
  const routes = new Hono();
  routes.use("*", async (c, next) => {
    c.set("orgId", "org-1");
    await next();
  });
  routes.route("/api/workflows", createWorkflowsRoutes(service));
  return routes;
}

const validDocument = {
  name: "order-thanks",
  trigger: { event: "order.paid" },
  steps: [
    { id: "wait", kind: "wait", params: { days: 2 } },
    { id: "ask", kind: "send", params: { trigger: "review.request", channel: "email" } },
  ],
};

describe("workflow contract routes (P0)", () => {
  beforeEach(() => {
    requireAuthMock.mockReset();
    requireAuthMock.mockResolvedValue({ userId: "user-1", userToken: "t", payload: {} });
  });

  it("rejects anonymous callers on both endpoints", async () => {
    requireAuthMock.mockResolvedValue(
      new Response(JSON.stringify({ error: "Authentication required" }), { status: 401 }),
    );

    const capabilities = await app().request("/api/workflows/capabilities");
    expect(capabilities.status).toBe(401);

    const validate = await app().request("/api/workflows/validate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ document: validDocument }),
    });
    expect(validate.status).toBe(401);
  });

  it("serves the capability manifest to the builder and the agent", async () => {
    const response = await app().request("/api/workflows/capabilities");
    expect(response.status).toBe(200);

    const body = (await response.json()) as {
      data: { version: string; steps: { type: string }[]; notYet: { feature: string }[] };
    };
    expect(body.data.version).toBe("1");
    // Derived, not restated: the route serves the union's own kind list, in the union's order.
    // Pinned literally: the manifest is built from WORKFLOW_STEP_TYPES, so comparing it to that list could never fail. Order is part of what a client sees.
    expect(body.data.steps.map((step) => step.type)).toEqual([
      "send",
      "resolve",
      "transform",
      "wait",
      "await",
      "switch",
      "foreach",
      "workflow",
      "export",
      "end",
    ]);
    expect(body.data.notYet.some((entry) => entry.feature === "task")).toBe(true);
  });

  it("returns a verdict, not a crash, for a valid document", async () => {
    const response = await app().request("/api/workflows/validate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ document: validDocument }),
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      data: { valid: boolean; issues: unknown[]; document: { name: string } | null };
    };
    expect(body.data.valid).toBe(true);
    expect(body.data.issues).toEqual([]);
    expect(body.data.document?.name).toBe("order-thanks");
  });

  it("rejects an unknown step with the closest shape, on the publish path", async () => {
    const response = await app().request("/api/workflows/validate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        document: {
          name: "typo",
          trigger: { event: "order.paid" },
          steps: [{ id: "a", kind: "sned", params: { trigger: "review.request" } }],
        },
      }),
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      data: { valid: boolean; issues: { code: string; closest?: string }[] };
    };
    expect(body.data.valid).toBe(false);
    expect(body.data.issues[0]?.code).toBe("unknown_step_type");
    expect(body.data.issues[0]?.closest).toBe("send");
  });

  it("honours the driver in validation", async () => {
    const response = await app().request("/api/workflows/validate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ document: validDocument, driver: "inline" }),
    });

    const body = (await response.json()) as {
      data: { valid: boolean; issues: { code: string }[] };
    };
    expect(body.data.valid).toBe(false);
    expect(body.data.issues.map((issue) => issue.code)).toContain("inline_driver_cannot_block");
  });

  it("rejects a malformed request body without reaching the validator", async () => {
    const response = await app().request("/api/workflows/validate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ driver: "not-a-driver" }),
    });

    expect(response.status).toBe(400);
  });
});

describe("workflow definitions and runs (P1)", () => {
  const service = {
    createDraft: vi.fn(async () => ({ ok: true, value: { id: "def-1", status: "draft" } })),
    publish: vi.fn(async () => ({ ok: true, value: { id: "def-1", status: "published" } })),
    listDefinitions: vi.fn(async () => []),
    listRuns: vi.fn(async () => ({ runs: [], total: 0 })),
    startRun: vi.fn(async () => ({
      ok: true,
      value: { run: { id: "run-1", status: "done" }, events: [] },
    })),
    getRun: vi.fn(async () => ({ run: { id: "run-1", status: "done" }, events: [] })),
    resumeRun: vi.fn(async () => ({
      ok: true,
      value: { run: { id: "run-1", status: "done" }, events: [] },
    })),
    cancelRun: vi.fn(async () => ({
      ok: true,
      value: { run: { id: "run-1", status: "cancelled" }, events: [] },
    })),
    deliverEvent: vi.fn(async () => ({ delivered: 1, failed: 0 })),
    backlog: vi.fn(async () => ({ waiting: 0, due: 0, oldestWaitingAt: null, parkedOnChild: 0 })),
  } as unknown as WorkflowService;

  beforeEach(() => {
    vi.clearAllMocks();
    requireActorPermissionMock.mockResolvedValue({
      type: "human",
      userId: "admin-1",
      userToken: "t",
      permissions: [],
      verticalPermissions: [],
    });
  });

  it("creates a draft with the authenticated org and actor", async () => {
    const response = await app(service).request("/api/workflows/definitions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ document: validDocument }),
    });

    expect(response.status).toBe(200);
    expect(service.createDraft).toHaveBeenCalledWith("org-1", "admin-1", validDocument);
  });

  it("lists runs with filters and rejects an out-of-range limit", async () => {
    const list = await app(service).request("/api/workflows/runs?name=order-thanks&limit=10");
    expect(list.status).toBe(200);
    expect(service.listRuns).toHaveBeenCalledWith("org-1", {
      name: "order-thanks",
      limit: 10,
      offset: 0,
    });

    const bad = await app(service).request("/api/workflows/runs?limit=500");
    expect(bad.status).toBe(400);
  });

  it("starts a run and reads it back", async () => {
    const start = await app(service).request("/api/workflows/runs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "order-thanks", input: { to: "buyer@example.com" } }),
    });
    expect(start.status).toBe(200);
    expect(service.startRun).toHaveBeenCalledWith(
      "org-1",
      "admin-1",
      expect.objectContaining({ name: "order-thanks" }),
      // The actor permissions ride onto the run so a later export step can be authorised (SRV-DO-05).
      expect.any(Array),
    );

    const view = await app(service).request("/api/workflows/runs/run-1");
    expect(view.status).toBe(200);
    expect(service.getRun).toHaveBeenCalledWith("org-1", "run-1");
  });

  it("records the actor's vertical permissions on the run (C2)", async () => {
    // The demo admin holds `commerce:operator` in ZITADEL, which the manifest projects to `commerce:orders_view`. A run
    // that does not carry it can never export `commerce.orders`, so the route is where the second vocabulary is recorded.
    requireActorPermissionMock.mockResolvedValue({
      type: "human",
      userId: "admin-1",
      userToken: "t",
      permissions: ["machines:define"],
      verticalPermissions: ["commerce:orders_view"],
    });

    const response = await app(service).request("/api/workflows/runs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "welcome-series" }),
    });

    expect(response.status).toBe(200);
    expect(service.startRun).toHaveBeenCalledWith(
      "org-1",
      "admin-1",
      expect.objectContaining({ name: "welcome-series" }),
      ["machines:define", "commerce:orders_view"],
    );
  });

  it("refuses a non-human actor on a writer route", async () => {
    // The deprecated helper used to enforce this implicitly; the actor guard returns who the caller is, so the route
    // states the rule. An agent token never holds `machines:define` today, and a machine principal must not start runs.
    requireActorPermissionMock.mockResolvedValue({
      type: "machine",
      serviceId: "svc-1",
      orgId: "org-1",
      permissions: ["machines:define"],
      verticalPermissions: [],
    });

    const response = await app(service).request("/api/workflows/runs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "welcome-series" }),
    });

    expect(response.status).toBe(403);
    expect(service.startRun).not.toHaveBeenCalled();
  });

  it("propagates a denied permission without calling the service", async () => {
    requireActorPermissionMock.mockResolvedValue(
      new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 }),
    );
    const response = await app(service).request("/api/workflows/definitions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });

    expect(response.status).toBe(403);
    expect(service.createDraft).not.toHaveBeenCalled();
  });

  it("returns 503 when the deployment has no runner", async () => {
    const response = await app().request("/api/workflows/definitions");
    expect(response.status).toBe(503);
  });

  it("accepts an event with 202 and enqueues the advance job", async () => {
    // SRV-EX-12: the route validates and answers 202; the worker resolves waiting runs and retries. The queue is the seam, so it is what this asserts.
    // The producer is the seam now (the route no longer touches the queue directly); stubbing it keeps the test off Redis.
    const enqueue = vi
      .spyOn(await import("../event-queue"), "enqueueWorkflowAdvance")
      .mockResolvedValue(undefined);

    const response = await app(service).request("/api/workflows/events", {
      method: "POST",
      headers: { "content-type": "application/json", "x-org-id": "org-1" },
      body: JSON.stringify({
        event: "payment.succeeded",
        payload: { amount: 42 },
        correlationKey: "cust-1",
      }),
    });

    expect(response.status).toBe(202);
    await expect(response.json()).resolves.toEqual({
      data: { accepted: true },
      meta: { status: 202 },
    });
    expect(enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: "org-1",
        event: "payment.succeeded",
        correlationKey: "cust-1",
      }),
    );
    // Delivery is the worker's job now, not the request's.
    expect(service.deliverEvent).not.toHaveBeenCalled();
    enqueue.mockRestore();
  });

  it("rejects a malformed event name", async () => {
    const response = await app(service).request("/api/workflows/events", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ event: "Not An Event" }),
    });

    expect(response.status).toBe(400);
    expect(service.deliverEvent).not.toHaveBeenCalled();
  });

  it("reports the waiting-run backlog", async () => {
    (service.backlog as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      waiting: 3,
      due: 1,
      oldestWaitingAt: new Date("2026-11-26T12:00:00.000Z"),
    });

    const response = await app(service).request("/api/workflows/backlog");
    expect(response.status).toBe(200);
    const body = (await response.json()) as { data: { waiting: number; due: number } };
    expect(body.data.waiting).toBe(3);
    expect(body.data.due).toBe(1);
  });

  it("maps a refusal to its status and keeps the issues", async () => {
    (service.createDraft as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      ok: false,
      status: 422,
      error: "Workflow document is not publishable",
      issues: [{ code: "unknown_step_type", path: "steps[0]", message: "x" }],
    });

    const response = await app(service).request("/api/workflows/definitions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ document: {} }),
    });

    expect(response.status).toBe(422);
    const body = (await response.json()) as { issues: unknown[] };
    expect(body.issues).toHaveLength(1);
  });
});
