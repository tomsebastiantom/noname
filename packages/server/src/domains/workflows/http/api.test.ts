import { workflowRouteTable } from "@noname/contracts/workflows";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createCursorCodec } from "../../../kernel/http/pagination";
import {
  WORKFLOW_LIST_CURSOR_KIND,
  WORKFLOW_RUN_LIST_CURSOR_KIND,
  type WorkflowService,
  workflowListFingerprint,
  workflowRunListFingerprint,
} from "../service";
import {
  definitionRow,
  eventRow,
  RESERVED_FACTS,
  runRow,
  runView,
  summaryRow,
  workflowView,
} from "../testing/rows";
import { createWorkflowsRoutes } from "./api";
import {
  projectBacklog,
  projectEvent,
  projectRetireResult,
  projectRun,
  projectRunList,
  projectRunSummary,
  projectRunView,
  projectWorkflow,
  projectWorkflowList,
} from "./projection";

const TEST_CURSOR_CODEC = createCursorCodec({
  keys: [{ version: "test", secret: "11".repeat(32) }],
});

const { requireAuthMock, requireActorPermissionMock } = vi.hoisted(() => ({
  requireAuthMock: vi.fn(),
  requireActorPermissionMock: vi.fn(),
}));

vi.mock("../../../kernel/auth/http/guards", () => ({
  requireAuthenticatedUser: requireAuthMock,
  requireActorPermission: requireActorPermissionMock,
  requireAuthenticatedActor: requireActorPermissionMock,
}));

function app(service?: WorkflowService) {
  const routes = new Hono();
  routes.use("*", async (c, next) => {
    c.set("orgId", "org-1");
    await next();
  });
  routes.route(
    "/api/workflows",
    createWorkflowsRoutes(service, { cursorCodec: TEST_CURSOR_CODEC }),
  );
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
      "agent",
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
    // The refusal is coded, not a message a client has to match (CON-04).
    const body = (await response.json()) as { error: string; code: string };
    expect(body.code).toBe("BAD_REQUEST");
  });
});

describe("workflow definitions and runs (P1)", () => {
  const service = {
    listWorkflows: vi.fn(async () => [workflowView()]),
    listWorkflowPage: vi.fn(async () => ({ items: [workflowView()], nextCursor: null })),
    getWorkflow: vi.fn(async () => workflowView()),
    createWorkflow: vi.fn(async () => ({ ok: true, value: workflowView() })),
    saveDraft: vi.fn(async () => ({ ok: true, value: workflowView() })),
    publishWorkflow: vi.fn(async () => ({ ok: true, value: workflowView() })),
    retire: vi.fn(async () => ({
      ok: true,
      value: {
        definition: definitionRow({ status: "archived" }),
        callers: { published: 0, names: [] },
      },
    })),
    getDocument: vi.fn(async () => definitionRow()),
    listRuns: vi.fn(async () => ({ items: [summaryRow()], nextCursor: null })),
    startRun: vi.fn(async () => ({ ok: true, value: runView() })),
    getRun: vi.fn(async () => runView()),
    resumeRun: vi.fn(async () => ({ ok: true, value: runView() })),
    cancelRun: vi.fn(async () => ({
      ok: true,
      value: runView({ run: { status: "cancelled" as const } }),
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
      permissions: ["runtime:define", "runtime:read", "workflows:draft"],
      verticalPermissions: [],
    });
  });

  it("creates a workflow (with its first draft) under the authenticated org and actor", async () => {
    const response = await app(service).request("/api/workflows", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ document: validDocument }),
    });

    expect(response.status).toBe(200);
    expect(service.createWorkflow).toHaveBeenCalledWith(
      "org-1",
      { kind: "human", id: "admin-1" },
      validDocument,
    );
  });

  it("forwards a seeding identity as the workflow's seedKey, and only when the caller supplies one", async () => {
    const response = await app(service).request("/api/workflows", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ document: validDocument, seedKey: "welcome-series" }),
    });
    expect(response.status).toBe(200);
    expect(service.createWorkflow).toHaveBeenCalledWith(
      "org-1",
      { kind: "human", id: "admin-1" },
      validDocument,
      { seedKey: "welcome-series" },
    );
  });

  it("resolves a workflow-step reference against the workspace on /validate", async () => {
    const knownId = "11111111-1111-4111-8111-111111111111";
    (service.listWorkflows as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce([
      workflowView({ workflow: { id: knownId } }),
    ]);
    const call = (workflowId: string) =>
      app(service).request("/api/workflows/validate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          document: {
            name: "caller",
            trigger: { event: "order.paid" },
            steps: [{ id: "call", kind: "workflow", params: { workflowId } }],
          },
        }),
      });

    const known = await call(knownId);
    expect(known.status).toBe(200);
    expect(((await known.json()) as { data: { valid: boolean } }).data.valid).toBe(true);

    const missing = await call("22222222-2222-4222-8222-222222222222");
    expect(missing.status).toBe(200);
    const body = (await missing.json()) as {
      data: { valid: boolean; issues: { code: string; path: string }[] };
    };
    expect(body.data.valid).toBe(false);
    expect(body.data.issues[0]?.code).toBe("unknown_workflow_reference");
    expect(body.data.issues[0]?.path).toBe("steps[0].params.workflowId");
  });

  it("lists one cursor page of workflows with versions nested, newest first", async () => {
    const response = await app(service).request("/api/workflows?limit=10");
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      data: {
        items: { id: string; name: string; versions: { version: number }[] }[];
        nextCursor: string | null;
      };
    };
    expect(body.data.items[0]?.id).toBe("wf-1");
    expect(body.data.items[0]?.name).toBe("order-thanks");
    expect(body.data.items[0]?.versions.map((version) => version.version)).toEqual([1]);
    expect(body.data.nextCursor).toBeNull();
    expect(body.data).not.toHaveProperty("workflows");
    expect(service.listWorkflowPage).toHaveBeenCalledWith("org-1", {
      limit: 10,
      position: null,
    });
  });

  it("decodes a bound workflow cursor, continues with a new limit, and refuses legacy/invalid page requests", async () => {
    const position = ["1790000000000000", "11111111-1111-4111-8111-111111111111"] as const;
    const token = TEST_CURSOR_CODEC.encode({
      kind: WORKFLOW_LIST_CURSOR_KIND,
      fingerprint: workflowListFingerprint(),
      position,
    });
    const next = await app(service).request(
      `/api/workflows?limit=10&cursor=${encodeURIComponent(token)}`,
    );
    expect(next.status).toBe(200);
    expect(service.listWorkflowPage).toHaveBeenLastCalledWith("org-1", {
      limit: 10,
      position,
    });

    const offset = await app(service).request("/api/workflows?offset=50");
    expect(offset.status).toBe(400);
    const badLimit = await app(service).request("/api/workflows?limit=0");
    expect(badLimit.status).toBe(400);
    expect(((await badLimit.json()) as { code: string }).code).toBe("INVALID_PAGE_LIMIT");
    const corrupt = await app(service).request("/api/workflows?cursor=not-a-token");
    expect(corrupt.status).toBe(400);
    expect(((await corrupt.json()) as { code: string }).code).toBe("INVALID_CURSOR");

    // A cursor from another collection is refused even though the codec verifies it.
    const wrongKind = TEST_CURSOR_CODEC.encode({
      kind: WORKFLOW_RUN_LIST_CURSOR_KIND,
      fingerprint: workflowRunListFingerprint({}),
      position: ["1790000000000000"],
    });
    const refused = await app(service).request(
      `/api/workflows?cursor=${encodeURIComponent(wrongKind)}`,
    );
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { code: string }).code).toBe("INVALID_CURSOR");

    const capped = await app(service).request("/api/workflows?limit=500");
    expect(capped.status).toBe(200);
    expect(service.listWorkflowPage).toHaveBeenLastCalledWith("org-1", {
      limit: 200,
      position: null,
    });
  });

  it("reads one workflow by id and answers a coded 404 when it is not this tenant's", async () => {
    const found = await app(service).request("/api/workflows/wf-1");
    expect(found.status).toBe(200);
    expect(service.getWorkflow).toHaveBeenCalledWith("org-1", "wf-1");

    (service.getWorkflow as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);
    const missing = await app(service).request("/api/workflows/wf-nope");
    expect(missing.status).toBe(404);
    expect(((await missing.json()) as { code: string }).code).toBe("NOT_FOUND");
  });

  it("saves the working draft in place at PUT /:workflowId/draft (S1: no new version)", async () => {
    const response = await app(service).request("/api/workflows/wf-1/draft", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ document: validDocument }),
    });

    expect(response.status).toBe(200);
    expect(service.saveDraft).toHaveBeenCalledWith(
      "org-1",
      { kind: "human", id: "admin-1" },
      "wf-1",
      validDocument,
    );
    const body = (await response.json()) as { data: { id: string; versions: unknown[] } };
    expect(body.data.id).toBe("wf-1");
  });

  it("publishes the working draft at POST /:workflowId/publish", async () => {
    const response = await app(service).request("/api/workflows/wf-1/publish", { method: "POST" });
    expect(response.status).toBe(200);
    expect(service.publishWorkflow).toHaveBeenCalledWith(
      "org-1",
      { kind: "human", id: "admin-1" },
      "wf-1",
    );
  });

  it("retires a version only through the workflow that owns it", async () => {
    const response = await app(service).request("/api/workflows/wf-1/versions/def-1/retire", {
      method: "POST",
    });
    expect(response.status).toBe(200);
    expect(service.getDocument).toHaveBeenCalledWith("org-1", "def-1");
    expect(service.retire).toHaveBeenCalledWith("org-1", { kind: "human", id: "admin-1" }, "def-1");

    // A version id that belongs to another workflow is not reachable through this path.
    const other = await app(service).request("/api/workflows/wf-other/versions/def-1/retire", {
      method: "POST",
    });
    expect(other.status).toBe(404);
  });

  it("lists runs with filters as a cursor page and rejects invalid limits and legacy offset", async () => {
    const list = await app(service).request("/api/workflows/runs?workflowId=wf-1&limit=10");
    expect(list.status).toBe(200);
    expect(service.listRuns).toHaveBeenCalledWith(
      "org-1",
      {
        workflowId: "wf-1",
      },
      {
        limit: 10,
        position: null,
      },
    );
    const body = (await list.json()) as {
      data: { items: unknown[]; nextCursor: string | null };
    };
    expect(body.data.items).toHaveLength(1);
    expect(body.data.nextCursor).toBeNull();
    expect(body.data).not.toHaveProperty("total");
    expect(body.data).not.toHaveProperty("runs");

    const bad = await app(service).request("/api/workflows/runs?limit=0");
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { code: string }).code).toBe("INVALID_PAGE_LIMIT");

    const offset = await app(service).request("/api/workflows/runs?offset=50");
    expect(offset.status).toBe(400);

    const corrupt = await app(service).request("/api/workflows/runs?cursor=not-a-token");
    expect(corrupt.status).toBe(400);
    expect(((await corrupt.json()) as { code: string }).code).toBe("INVALID_CURSOR");

    // A valid limit above the endpoint cap is capped, not rejected.
    const capped = await app(service).request("/api/workflows/runs?limit=500");
    expect(capped.status).toBe(200);
    expect(service.listRuns).toHaveBeenLastCalledWith("org-1", {}, { limit: 200, position: null });
  });

  it("decodes a bound run cursor into a typed position and refuses a cursor for another query", async () => {
    const position = ["1790000000000000", "11111111-1111-4111-8111-111111111111"] as const;
    const token = TEST_CURSOR_CODEC.encode({
      kind: WORKFLOW_RUN_LIST_CURSOR_KIND,
      fingerprint: workflowRunListFingerprint({ workflowId: "wf-1" }),
      position,
    });
    const list = await app(service).request(
      `/api/workflows/runs?workflowId=wf-1&cursor=${encodeURIComponent(token)}`,
    );
    expect(list.status).toBe(200);
    expect(service.listRuns).toHaveBeenLastCalledWith(
      "org-1",
      { workflowId: "wf-1" },
      { limit: 50, position },
    );
    // Limit is outside the fingerprint: changing it continues from the same position.
    const smaller = await app(service).request(
      `/api/workflows/runs?workflowId=wf-1&limit=10&cursor=${encodeURIComponent(token)}`,
    );
    expect(smaller.status).toBe(200);
    expect(service.listRuns).toHaveBeenLastCalledWith(
      "org-1",
      { workflowId: "wf-1" },
      { limit: 10, position },
    );

    const wrongQuery = await app(service).request(
      `/api/workflows/runs?workflowId=wf-2&cursor=${encodeURIComponent(token)}`,
    );
    expect(wrongQuery.status).toBe(400);
    expect(((await wrongQuery.json()) as { code: string }).code).toBe("INVALID_CURSOR");
  });

  it("starts a run and reads it back", async () => {
    const start = await app(service).request("/api/workflows/runs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workflowId: "wf-1", input: { to: "buyer@example.com" } }),
    });
    expect(start.status).toBe(200);
    expect(service.startRun).toHaveBeenCalledWith(
      "org-1",
      { kind: "human", id: "admin-1" },
      expect.objectContaining({ workflowId: "wf-1" }),
      // The actor permissions ride onto the run so a later export step can be authorised (SRV-DO-05).
      expect.any(Array),
    );

    const view = await app(service).request("/api/workflows/runs/run-1");
    expect(view.status).toBe(200);
    // The run read asks the store for the default page (the timeline route is the one that pages).
    expect(service.getRun).toHaveBeenCalledWith("org-1", "run-1", {});
  });

  it("records the actor's vertical permissions on the run (C2)", async () => {
    requireActorPermissionMock.mockResolvedValue({
      type: "human",
      userId: "admin-1",
      userToken: "t",
      permissions: ["runtime:define"],
      verticalPermissions: ["commerce:orders_view"],
    });

    const response = await app(service).request("/api/workflows/runs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workflowId: "wf-2" }),
    });

    expect(response.status).toBe(200);
    expect(service.startRun).toHaveBeenCalledWith(
      "org-1",
      { kind: "human", id: "admin-1" },
      expect.objectContaining({ workflowId: "wf-2" }),
      ["runtime:define", "commerce:orders_view"],
    );
  });

  it("refuses a non-human actor on a writer route", async () => {
    requireActorPermissionMock.mockResolvedValue({
      type: "service",
      serviceId: "svc-1",
      orgId: "org-1",
      permissions: ["runtime:define"],
      verticalPermissions: [],
    });

    const response = await app(service).request("/api/workflows/runs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workflowId: "wf-2" }),
    });

    expect(response.status).toBe(403);
    expect(service.startRun).not.toHaveBeenCalled();
  });

  it("propagates a denied permission without calling the service", async () => {
    requireActorPermissionMock.mockResolvedValue(
      new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 }),
    );
    const response = await app(service).request("/api/workflows", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });

    expect(response.status).toBe(403);
    expect(service.createWorkflow).not.toHaveBeenCalled();
  });

  it("returns 503 when the deployment has no runner", async () => {
    const response = await app().request("/api/workflows");
    expect(response.status).toBe(503);
  });

  it("accepts an event with 202 and enqueues a tenant-wide advance job", async () => {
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
    // The receipt is the contract's shape (`workflowEventAcceptedDtoSchema`) — no ad-hoc `meta` envelope field.
    await expect(response.json()).resolves.toEqual({ data: { accepted: true } });
    expect(enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: "org-1",
        event: "payment.succeeded",
        correlationKey: "cust-1",
        // A session delivery stays tenant-wide: the workflow filter is a scoped credential's narrowing.
        workflowId: null,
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
      // A4: a run parked on a sub-workflow has no deadline, so it is only visible through this counter.
      parkedOnChild: 1,
    });

    const response = await app(service).request("/api/workflows/backlog");
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      data: { waiting: number; due: number; parkedOnChild: number };
    };
    expect(body.data.waiting).toBe(3);
    expect(body.data.due).toBe(1);
    // Regression guard: the field L23 added must survive the contract parse, not be stripped by it.
    expect(body.data.parkedOnChild).toBe(1);
    // The backlog is tenant-wide, never global: the route passes the resolved org into the service.
    expect(service.backlog).toHaveBeenCalledWith("org-1");
  });

  it("maps a refusal to its status, keeps the issues and names a code", async () => {
    (service.createWorkflow as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      ok: false,
      status: 422,
      error: "Workflow document is not publishable",
      issues: [{ code: "unknown_step_type", path: "steps[0]", message: "x" }],
    });

    const response = await app(service).request("/api/workflows", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ document: {} }),
    });

    expect(response.status).toBe(422);
    const body = (await response.json()) as { issues: unknown[]; code: string };
    expect(body.issues).toHaveLength(1);
    expect(body.code).toBe("UNPROCESSABLE");
  });

  it("serves the timeline incrementally with afterSeq", async () => {
    (service.getRun as ReturnType<typeof vi.fn>).mockImplementation(
      async (_orgId: string, _runId: string, page?: { afterSeq?: number; limit?: number }) => {
        const all = [
          eventRow({ id: "evt-1", seq: 1 }),
          eventRow({ id: "evt-2", seq: 2, type: "resumed", stepId: "ask" }),
          eventRow({ id: "evt-3", seq: 3, type: "finished", stepId: null }),
        ];
        const after = page?.afterSeq ?? 0;
        const limit = page?.limit ?? 200;
        const matching = all.filter((event) => event.seq > after);
        return runView({
          events: matching.slice(0, limit),
          hasMoreEvents: matching.length > limit,
        });
      },
    );

    const all = await app(service).request("/api/workflows/runs/run-1/events");
    expect(all.status).toBe(200);
    const allBody = (await all.json()) as {
      data: { runId: string; events: { seq: number }[]; hasMore: boolean };
    };
    expect(allBody.data.runId).toBe("run-1");
    expect(allBody.data.events.map((event) => event.seq)).toEqual([1, 2, 3]);
    expect(allBody.data.hasMore).toBe(false);

    const page = await app(service).request("/api/workflows/runs/run-1/events?afterSeq=1");
    const pageBody = (await page.json()) as { data: { events: { seq: number }[] } };
    expect(pageBody.data.events.map((event) => event.seq)).toEqual([2, 3]);
    // The cursor reached the service (the query applies it), not a full read filtered in memory.
    expect(service.getRun).toHaveBeenCalledWith("org-1", "run-1", { afterSeq: 1, limit: 200 });

    // A page that is not the whole story says so, so a poller asks again instead of trusting a truncated page.
    const truncated = await app(service).request("/api/workflows/runs/run-1/events?limit=1");
    const truncatedBody = (await truncated.json()) as {
      data: { events: { seq: number }[]; hasMore: boolean };
    };
    expect(truncatedBody.data.events.map((event) => event.seq)).toEqual([1]);
    expect(truncatedBody.data.hasMore).toBe(true);

    const beyond = await app(service).request("/api/workflows/runs/run-1/events?afterSeq=99");
    const beyondBody = (await beyond.json()) as { data: { events: unknown[]; hasMore: boolean } };
    expect(beyondBody.data.events).toEqual([]);
    expect(beyondBody.data.hasMore).toBe(false);
  });
});

describe("projections: engine internals never reach the wire", () => {
  const service = {
    getRun: vi.fn(async () =>
      runView({
        run: {
          // The runner's reserved bookkeeping, exactly where it really is: inside the facts jsonb.
          facts: {
            ask: { skipped: false },
            [RESERVED_FACTS.cursor]: { loop: { index: 1, next: 2, total: 3, fingerprint: "f" } },
            [RESERVED_FACTS.subWorkflow]: { join: { childRunId: "run-2", name: "child" } },
          },
        },
      }),
    ),
    startRun: vi.fn(async () => ({ ok: true, value: runView() })),
    listRuns: vi.fn(async () => ({ items: [summaryRow()], nextCursor: null })),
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

  it("strips the lease, the actor permissions and the reserved facts from a run read", async () => {
    const response = await app(service).request("/api/workflows/runs/run-1");
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      data: { run: Record<string, unknown> };
    };

    expect(body.data.run).not.toHaveProperty("leaseToken");
    expect(body.data.run).not.toHaveProperty("leaseExpiresAt");
    expect(body.data.run).not.toHaveProperty("actorPermissions");
    const facts = body.data.run.facts as Record<string, unknown>;
    expect(facts).not.toHaveProperty(RESERVED_FACTS.cursor);
    expect(facts).not.toHaveProperty(RESERVED_FACTS.subWorkflow);
    // What the caller may read is still there: the projection is a whitelist, not a redaction of everything.
    expect(facts.ask).toEqual({ skipped: false });
    expect(body.data.run.currentStep).toBe("wait");
  });

  it("publishes a summary shape from the list route (no facts, no input)", async () => {
    const response = await app(service).request("/api/workflows/runs");
    const body = (await response.json()) as { data: { items: Record<string, unknown>[] } };
    expect(body.data.items[0]).not.toHaveProperty("facts");
    expect(body.data.items[0]).not.toHaveProperty("input");
    expect(body.data.items[0]).not.toHaveProperty("leaseToken");
  });

  it("strips internals from every write route's view, not just the read", async () => {
    const start = await app(service).request("/api/workflows/runs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workflowId: "wf-1" }),
    });
    expect(start.status).toBe(200);
    const body = (await start.json()) as { data: { run: Record<string, unknown> } };
    expect(body.data.run).not.toHaveProperty("leaseToken");
    expect(body.data.run).not.toHaveProperty("actorPermissions");
  });
});

describe("the contract refuses a leaked internal even if a projection regresses", () => {
  it("rejects reserved facts at the schema boundary", async () => {
    const { workflowRunViewDtoSchema } = await import("@noname/contracts/workflows");
    const parsed = workflowRunViewDtoSchema.safeParse({
      run: { ...runRow(), facts: { [RESERVED_FACTS.cursor]: { index: 0 } } },
      events: [],
    });
    expect(parsed.success).toBe(false);
    expect(
      parsed.success ? [] : parsed.error.issues.map((issue) => issue.message).join(" "),
    ).toContain(RESERVED_FACTS.cursor);
  });
});

/**
 * Every projected key must exist in the contract — the guard that would have caught P1-1.
 *
 * A projection is a whitelist written by hand; the contract is the schema the route parses with, and a mismatch in
 * either direction has now bitten once: `parkedOnChild` (added by A4) was projected by the service and then silently
 * stripped by the contract, because the schema had not been told about it. This test walks each projection against its
 * route's schema, so a field that the server computes and the contract forgets fails here instead of disappearing from
 * a response.
 */
function schemaObjectKeys(schema: unknown): Set<string> | null {
  const def = (schema as { _zod?: { def?: { type?: string; shape?: Record<string, unknown> } } })
    ._zod?.def;
  if (!def) return null;
  if (def.type === "object" && def.shape) return new Set(Object.keys(def.shape));
  if (def.type === "array") {
    const element = (schema as { _zod?: { def?: { element?: unknown } } })._zod?.def?.element;
    return schemaObjectKeys(element);
  }
  const inner = (schema as { _zod?: { def?: { innerType?: unknown } } })._zod?.def?.innerType;
  return inner ? schemaObjectKeys(inner) : null;
}

function assertProjectionFits(operation: keyof typeof workflowRouteTable, payload: unknown): void {
  const keys = schemaObjectKeys(workflowRouteTable[operation].response);
  if (!keys) return;
  for (const key of Object.keys(payload as Record<string, unknown>)) {
    expect(
      keys.has(key),
      `workflows.${operation}: "${key}" is projected but absent from the contract`,
    ).toBe(true);
  }
}

describe("every projected field is in the contract (the P1-1 guard)", () => {
  it("checks each response projection against its route schema", () => {
    const view = runView({ run: { facts: { ask: { skipped: false } } } });
    assertProjectionFits(
      "backlog",
      projectBacklog({
        waiting: 1,
        due: 1,
        oldestWaitingAt: new Date("2026-11-26T12:00:00.000Z"),
        parkedOnChild: 2,
      }),
    );
    assertProjectionFits(
      "workflows",
      projectWorkflowList({ items: [workflowView()], nextCursor: "pc1.k1.next" }),
    );
    assertProjectionFits("workflow", projectWorkflow(workflowView()));
    assertProjectionFits("createWorkflow", projectWorkflow(workflowView()));
    assertProjectionFits("saveWorkflowDraft", projectWorkflow(workflowView()));
    assertProjectionFits("publishWorkflow", projectWorkflow(workflowView()));
    assertProjectionFits(
      "retireDefinition",
      projectRetireResult({
        definition: definitionRow({ status: "archived" }),
        callers: { published: 0, names: [] },
      }),
    );
    assertProjectionFits(
      "runs",
      projectRunList({ items: [summaryRow()], nextCursor: "pc1.k1.next" }),
    );
    assertProjectionFits("run", projectRunView(view));
    assertProjectionFits("startRun", projectRunView(view));
    assertProjectionFits("resumeRun", projectRunView(view));
    assertProjectionFits("cancelRun", projectRunView(view));
    assertProjectionFits("runEvents", {
      runId: "run-1",
      events: view.events.map(projectEvent),
      hasMore: false,
    });
    assertProjectionFits("deliverEvent", { accepted: true });
    assertProjectionFits("mintToken", {
      id: "tok-1",
      orgId: "org-1",
      workflowId: "wf-1",
      scopes: ["start"],
      token: "nnwf_x.y",
      createdAt: "2026-12-05T10:00:00.000Z",
      expiresAt: "2026-12-12T10:00:00.000Z",
    });
    assertProjectionFits("revokeToken", {
      id: "tok-1",
      orgId: "org-1",
      workflowId: "wf-1",
      scopes: ["start"],
      createdBy: "admin-1",
      createdAt: "2026-12-05T10:00:00.000Z",
      expiresAt: "2026-12-12T10:00:00.000Z",
      revokedAt: "2026-12-06T10:00:00.000Z",
    });
    assertProjectionFits("tokens", { items: [], nextCursor: null });
    // A canary: the helper is not vacuous — a key the schema does not describe is caught here.
    expect(() => assertProjectionFits("backlog", { waiting: 1, parkedOnChildToo: 2 })).toThrow();
  });

  it("keeps the summary projection a subset of the full run projection", () => {
    const summary = projectRunSummary(summaryRow());
    const full = projectRun(runRow());
    for (const key of Object.keys(summary)) {
      expect(Object.keys(full), `summary field "${key}" is not a run field`).toContain(key);
    }
  });
});
