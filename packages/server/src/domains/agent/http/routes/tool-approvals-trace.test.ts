import { PERMISSIONS, type PermissionKey } from "@noname/auth";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DomainError } from "../../../../kernel/errors/domain-error";
import { ORG_ID_KEY } from "../../../../platform/org";
import { createTraceStore, type TraceObservation } from "../../../traces";
import type { AgentApprovalRequestDTO, AgentTaskDTO } from "../../ports";
import { registerAgentTaskRoutes } from "./tasks";
import { testIdentityResolver } from "./test-helpers";

/**
 * AR-AA1: request/decision API + per-item trace spans (RFC 8.2, I8). A decision batch runs through
 * one `decideApprovalRequest` transaction; the route enqueues on the single resume CAS and emits
 * one span per newly decided item with the item UUID and real provider toolCallId. Replays emit
 * nothing.
 */
const { enqueueAgentTask, authState } = vi.hoisted(() => ({
  enqueueAgentTask: vi.fn(async () => {}),
  authState: {
    permissions: ["agent:manage", "layout:draft_write", "content:draft_write"] as string[],
  },
}));

vi.mock("../../../auth/http/middleware", () => ({
  requireActorPermission: vi.fn(
    async (c: { json: (body: unknown, status: number) => Response }, permission: PermissionKey) => {
      if (!authState.permissions.includes(permission)) {
        return c.json({ error: "Forbidden" }, 403);
      }
      return {
        type: "human",
        userId: "user-reviewer",
        userToken: "token",
        orgId: "org-1",
        permissions: authState.permissions,
        verticalPermissions: [],
      };
    },
  ),
  requireHumanPermission: vi.fn(async (_c: unknown, _permission: PermissionKey) => ({
    userId: "user-reviewer",
    userToken: "token",
    permissions: authState.permissions,
  })),
  requireAuthenticatedActor: vi.fn(async () => ({
    type: "human",
    userId: "user-reviewer",
    userToken: "token",
    orgId: "org-1",
    permissions: authState.permissions,
    verticalPermissions: [],
  })),
}));

vi.mock("../../queue", () => ({ enqueueAgentTask }));

const TASK_ID = "11111111-1111-4111-8111-111111111111";
const REQUEST_ID = "22222222-2222-4222-8222-222222222222";
const ITEM_1 = "33333333-3333-4333-8333-333333333333";
const ITEM_2 = "44444444-4444-4444-8444-444444444444";
const TRACE_ID = "a".repeat(32);
const SPAN_ID = "b".repeat(16);

function task(overrides: Partial<AgentTaskDTO> = {}): AgentTaskDTO {
  return {
    id: TASK_ID,
    orgId: "org-1",
    type: "orchestrate",
    status: "awaiting_approval",
    prompt: "Patch and update",
    input: {
      allowedTools: ["patchLayoutDraft", "updateDraftField"],
      actorGrant: {
        permissions: [PERMISSIONS.LAYOUT_DRAFT_WRITE, PERMISSIONS.CONTENT_DRAFT_WRITE],
      },
    },
    output: null,
    error: "Awaiting approval for: patchLayoutDraft, updateDraftField",
    model: null,
    providerId: null,
    credentialId: null,
    funding: null,
    tokens: null,
    registeredAgentId: null,
    createdBy: {
      actorType: "human",
      actorId: "user-starter",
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
    id: REQUEST_ID,
    orgId: "org-1",
    taskId: TASK_ID,
    runId: TASK_ID,
    status: "pending",
    createdAt,
    resolvedAt: null,
    expiresAt: null,
    traceId: TRACE_ID,
    spanId: SPAN_ID,
    traceRootRunId: TASK_ID,
    traceParentRunId: null,
    createdBy: "user-starter",
    transcript: null,
    consumedAt: null,
    items: [
      {
        id: ITEM_1,
        requestId: REQUEST_ID,
        orgId: "org-1",
        taskId: TASK_ID,
        tool: "patchLayoutDraft",
        toolCallId: "call_provider_patch",
        argsHash: "sha256:patch",
        args: { layoutDocumentId: "doc-1" },
        argsPreview: { layoutDocumentId: "doc-1" },
        effect: "live_write",
        decision: "pending",
        decidedBy: null,
        decidedAt: null,
        reason: null,
        createdAt,
      },
      {
        id: ITEM_2,
        requestId: REQUEST_ID,
        orgId: "org-1",
        taskId: TASK_ID,
        tool: "updateDraftField",
        toolCallId: "call_provider_update",
        argsHash: "sha256:update",
        args: { documentId: "doc-2", field: "title" },
        argsPreview: { documentId: "doc-2", field: "title" },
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

function decidedRequest(): AgentApprovalRequestDTO {
  const source = request();
  const decidedAt = new Date("2026-12-05T00:01:00Z");
  return {
    ...source,
    status: "resolved",
    resolvedAt: decidedAt,
    items: source.items.map((item) => ({
      ...item,
      decision: "approved",
      decidedBy: "user-reviewer",
      decidedAt,
    })),
  };
}

function app(
  storage: Record<string, unknown>,
  options: { traces?: ReturnType<typeof createTraceStore>; task?: AgentTaskDTO } = {},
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
    taskStorage: storage as never,
    registryStorage: {
      findById: vi.fn(async () => null),
      findByZitadelAgentUserId: vi.fn(async () => null),
    } as never,
    drafts: { rejectForTask: vi.fn(async () => 0) } as never,
    identity: testIdentityResolver({
      "user-reviewer": { displayName: "Reviewer One", email: "reviewer@example.test" },
    }),
    ...(options.traces ? { traces: options.traces } : {}),
  });
  routes.onError((error, c) => {
    if (error instanceof DomainError) return c.json({ error: error.message }, error.httpStatus);
    throw error;
  });
  return { routes };
}

describe("AR-AA1 approval requests API", () => {
  beforeEach(() => {
    enqueueAgentTask.mockClear();
    authState.permissions = [
      "agent:manage",
      PERMISSIONS.LAYOUT_DRAFT_WRITE,
      PERMISSIONS.CONTENT_DRAFT_WRITE,
    ];
  });

  it("projects canDecide per viewer: a reviewer without the effect permission sees disabled items", async () => {
    const storage = { listApprovalRequests: vi.fn(async () => [request()]) };
    const { routes } = app(storage);

    const allowed = await routes.request(`/tasks/${TASK_ID}/approval-requests`);
    expect(allowed.status).toBe(200);
    const allowedBody = (await allowed.json()) as {
      data: { requests: Array<{ canDecide: boolean; items: Array<{ canDecide: boolean }> }> };
    };
    expect(allowedBody.data.requests[0]).toMatchObject({
      canDecide: true,
      items: [{ canDecide: true, toolCallId: "call_provider_patch" }, { canDecide: true }],
    });

    // Admin can review, but lacks LAYOUT_CONTENT/DRAFT write: buttons are disabled, not hidden.
    authState.permissions = ["agent:manage"];
    const restricted = await routes.request(`/tasks/${TASK_ID}/approval-requests`);
    const restrictedBody = (await restricted.json()) as {
      data: { requests: Array<{ canDecide: boolean; items: Array<{ canDecide: boolean }> }> };
    };
    expect(restrictedBody.data.requests[0]?.canDecide).toBe(false);
    expect(restrictedBody.data.requests[0]?.items.every((item) => !item.canDecide)).toBe(true);
  });

  it("rejects partial authority for approveAll with 403 instead of silently skipping items", async () => {
    authState.permissions = ["agent:manage", PERMISSIONS.LAYOUT_DRAFT_WRITE];
    const storage = {
      findApprovalRequest: vi.fn(async () => request()),
      decideApprovalRequest: vi.fn(),
    };
    const { routes } = app(storage);
    const response = await routes.request(
      `/tasks/${TASK_ID}/approval-requests/${REQUEST_ID}/decisions`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ approveAll: true }),
      },
    );
    expect(response.status).toBe(403);
    expect(storage.decideApprovalRequest).not.toHaveBeenCalled();
    expect(enqueueAgentTask).not.toHaveBeenCalled();
  });

  it("refuses to approve an effect outside the starter's ceiling (I2: approval never widens)", async () => {
    const storage = {
      findApprovalRequest: vi.fn(async () => request()),
      decideApprovalRequest: vi.fn(),
    };
    const { routes } = app(storage, {
      task: task({
        input: {
          allowedTools: ["patchLayoutDraft"],
          actorGrant: { permissions: [PERMISSIONS.LAYOUT_DRAFT_WRITE] },
        },
      }),
    });
    // updateDraftField is in the request but not in the starter's stored ceiling.
    const response = await routes.request(
      `/tasks/${TASK_ID}/approval-requests/${REQUEST_ID}/decisions`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          decisions: [{ itemId: ITEM_2, decision: "approved" }],
        }),
      },
    );
    expect(response.status).toBe(403);
    expect(storage.decideApprovalRequest).not.toHaveBeenCalled();
  });

  it("approves all in one transaction, resumes once and emits one span per item with real ids", async () => {
    const observations: TraceObservation[] = [];
    const store = createTraceStore({
      sink: {
        async append(batch) {
          observations.push(...batch);
        },
      },
      flushIntervalMs: 0,
    });
    const storage = {
      findApprovalRequest: vi.fn(async () => request()),
      decideApprovalRequest: vi.fn(async () => ({
        request: decidedRequest(),
        resumed: true,
        resumedTask: task({ status: "pending", error: null }),
        decidedItemIds: [ITEM_1, ITEM_2],
        idempotent: false,
      })),
    };
    const { routes } = app(storage, { traces: store });
    const response = await routes.request(
      `/tasks/${TASK_ID}/approval-requests/${REQUEST_ID}/decisions`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ approveAll: true }),
      },
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { data: { resumed: boolean } };
    expect(body.data.resumed).toBe(true);
    expect(storage.decideApprovalRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: "approveAll",
        requestId: REQUEST_ID,
        actorId: "user-reviewer",
      }),
    );
    expect(enqueueAgentTask).toHaveBeenCalledTimes(1);

    // The route fires trace emission without awaiting it; let the microtask settle, then flush.
    await new Promise((resolve) => setTimeout(resolve, 0));
    await store.flush();
    const spans = observations.filter(
      (row) => row.kind === "approval" && row.orgId === "org-1" && row.traceId === TRACE_ID,
    );
    expect(spans).toHaveLength(2);
    expect(spans.map((span) => span.approvalId).sort()).toEqual([ITEM_1, ITEM_2].sort());
    expect(spans.map((span) => span.toolCallId).sort()).toEqual([
      "call_provider_patch",
      "call_provider_update",
    ]);
    expect(spans.every((span) => span.approvalDecision === "approved")).toBe(true);
    expect(spans.every((span) => span.parentSpanId === SPAN_ID)).toBe(true);
    // No synthetic pre-model marker anywhere.
    expect(JSON.stringify(spans)).not.toContain("synthetic");
  });

  it("replaying a decision emits no second span and does not enqueue again", async () => {
    const observations: TraceObservation[] = [];
    const store = createTraceStore({
      sink: {
        async append(batch) {
          observations.push(...batch);
        },
      },
      flushIntervalMs: 0,
    });
    const storage = {
      findApprovalRequest: vi.fn(async () => request()),
      decideApprovalRequest: vi.fn(async () => ({
        request: decidedRequest(),
        resumed: false,
        resumedTask: null,
        decidedItemIds: [],
        idempotent: true,
      })),
    };
    const { routes } = app(storage, { traces: store });
    const response = await routes.request(
      `/tasks/${TASK_ID}/approval-requests/${REQUEST_ID}/decisions`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ approveAll: true }),
      },
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { data: { resumed: boolean } };
    expect(body.data.resumed).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    await store.flush();
    expect(observations.filter((row) => row.kind === "approval")).toHaveLength(0);
    expect(enqueueAgentTask).not.toHaveBeenCalled();
  });

  it("maps an expired/cancelled request to 409 and never resumes or enqueues", async () => {
    const storage = {
      findApprovalRequest: vi.fn(async () =>
        request({ status: "expired", expiresAt: new Date("2026-12-05T00:00:00Z") }),
      ),
      decideApprovalRequest: vi.fn(async () => {
        throw new DomainError("This approval request has expired", "CONFLICT", 409, {
          code: "AGENT_APPROVAL_REQUEST_EXPIRED",
        });
      }),
    };
    const { routes } = app(storage);
    const response = await routes.request(
      `/tasks/${TASK_ID}/approval-requests/${REQUEST_ID}/decisions`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ decisions: [{ itemId: ITEM_1, decision: "approved" }] }),
      },
    );
    expect(response.status).toBe(409);
    expect(enqueueAgentTask).not.toHaveBeenCalled();
  });

  it("returns 404 for a request not belonging to the task", async () => {
    const storage = {
      findApprovalRequest: vi.fn(async () => null),
      decideApprovalRequest: vi.fn(),
    };
    const { routes } = app(storage);
    const response = await routes.request(
      `/tasks/${TASK_ID}/approval-requests/${REQUEST_ID}/decisions`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ decisions: [{ itemId: ITEM_1, decision: "approved" }] }),
      },
    );
    expect(response.status).toBe(404);
    expect(storage.decideApprovalRequest).not.toHaveBeenCalled();
  });

  it("lets AGENT_MANAGE + the effect permission read/decide without content:draft_write", async () => {
    authState.permissions = ["agent:manage", PERMISSIONS.LAYOUT_DRAFT_WRITE];
    const storage = {
      listApprovalRequests: vi.fn(async () => [request()]),
      findApprovalRequest: vi.fn(async () => request()),
      decideApprovalRequest: vi.fn(async () => ({
        request: {
          ...request(),
          status: "partially_decided" as const,
          items: request().items.map((item) =>
            item.id === ITEM_1
              ? {
                  ...item,
                  decision: "approved" as const,
                  decidedBy: "user-reviewer",
                  decidedAt: new Date(),
                }
              : item,
          ),
        },
        resumed: false,
        resumedTask: null,
        decidedItemIds: [ITEM_1],
        idempotent: false,
      })),
    };
    const { routes } = app(storage);
    const read = await routes.request(`/tasks/${TASK_ID}/approval-requests`);
    expect(read.status).toBe(200);
    const decide = await routes.request(
      `/tasks/${TASK_ID}/approval-requests/${REQUEST_ID}/decisions`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ decisions: [{ itemId: ITEM_1, decision: "approved" }] }),
      },
    );
    expect(decide.status).toBe(200);
    const decidedBody = (await decide.json()) as {
      data: {
        request: {
          items: Array<{
            decidedBy: { userId: string; displayName: string | null; email: string | null } | null;
          }>;
        };
      };
    };
    expect(decidedBody.data.request.items[0]?.decidedBy).toEqual({
      userId: "user-reviewer",
      displayName: "Reviewer One",
      email: "reviewer@example.test",
    });
    expect(storage.decideApprovalRequest).toHaveBeenCalledTimes(1);
  });

  it("re-enqueues a pending task on an idempotent decision replay (lost enqueue recovery)", async () => {
    const storage = {
      findApprovalRequest: vi.fn(async () => request({ status: "resolved" })),
      decideApprovalRequest: vi.fn(async () => ({
        request: decidedRequest(),
        resumed: false,
        resumedTask: task({ status: "pending", error: null }),
        decidedItemIds: [],
        idempotent: true,
      })),
    };
    const { routes } = app(storage);
    const response = await routes.request(
      `/tasks/${TASK_ID}/approval-requests/${REQUEST_ID}/decisions`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ approveAll: true }),
      },
    );
    expect(response.status).toBe(200);
    expect(enqueueAgentTask).toHaveBeenCalledWith(
      expect.objectContaining({
        id: TASK_ID,
        jobId: `agent-approval-resume-${REQUEST_ID}`,
      }),
    );
  });
});
