import { PERMISSIONS, type PermissionKey } from "@noname/auth";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { DomainError } from "../../../../kernel/errors/domain-error";
import { createCursorCodec } from "../../../../kernel/http/pagination";
import { ORG_ID_KEY } from "../../../../platform/org";
import {
  AGENT_TOOL_APPROVALS_CURSOR_KIND,
  type AgentListCursorPosition,
  type AgentListPageRequest,
  agentToolApprovalsFingerprint,
} from "../../pagination";
import type { AgentTaskDTO, ToolApprovalListRow } from "../../ports";
import { registerAgentTaskRoutes } from "./tasks";

vi.mock("../../../auth/http/middleware", () => ({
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
vi.mock("../../queue", () => ({ enqueueAgentTask: vi.fn(async () => {}) }));

const CODEC = createCursorCodec({
  keys: [{ version: "test", secret: "pagination-test-secret-32-characters" }],
});
const TASK_ID = "00000000-0000-4000-8000-0000000000a1";
const A = "00000000-0000-4000-8000-000000000001";
const B = "00000000-0000-4000-8000-000000000002";
const C = "00000000-0000-4000-8000-000000000003";

function task(overrides: Partial<AgentTaskDTO> = {}): AgentTaskDTO {
  return {
    id: TASK_ID,
    orgId: "org-1",
    type: "orchestrate",
    status: "awaiting_approval",
    prompt: "p",
    input: {},
    output: null,
    error: null,
    model: null,
    tokens: null,
    registeredAgentId: null,
    createdBy: null,
    approvedBy: null,
    rejectedBy: null,
    createdAt: new Date("2026-12-05T00:00:00Z"),
    updatedAt: new Date("2026-12-05T00:00:00Z"),
    heartbeatAt: null,
    ...overrides,
  };
}

function approval(id: string, at: string): ToolApprovalListRow {
  return {
    id,
    taskId: TASK_ID,
    tool: `tool-${id.slice(-1)}`,
    decision: "approved",
    reason: null,
    actorId: "user-1",
    createdAt: new Date(at),
    cursorCreatedAt: at,
  };
}

/** In-memory store shaped like the Postgres adapter: `created_at DESC, id DESC`, keyset, limit+1. */
function slice(rows: ToolApprovalListRow[], page: AgentListPageRequest): ToolApprovalListRow[] {
  const sorted = [...rows].sort((left, right) => {
    if (left.cursorCreatedAt !== right.cursorCreatedAt) {
      return left.cursorCreatedAt < right.cursorCreatedAt ? 1 : -1;
    }
    return left.id < right.id ? 1 : -1;
  });
  const after = page.position
    ? sorted.filter(
        (row) =>
          row.cursorCreatedAt < page.position![0] ||
          (row.cursorCreatedAt === page.position![0] && row.id < page.position![1]),
      )
    : sorted;
  return after.slice(0, page.limit + 1);
}

function app(rows: ToolApprovalListRow[], orgId = "org-1") {
  const listToolApprovals = vi.fn(async (_orgId: string, _taskId: string, page: AgentListPageRequest) =>
    slice(rows, page),
  );
  const routes = new Hono();
  routes.use("*", async (c, next) => {
    c.set(ORG_ID_KEY, orgId);
    await next();
  });
  registerAgentTaskRoutes(routes, {
    service: {
      get: vi.fn(async (org: string, id: string) => (org === "org-1" && id === TASK_ID ? task() : null)),
    } as never,
    taskStorage: {
      listToolApprovals,
      approvedTools: vi.fn(async () => []),
      rejectedTools: vi.fn(async () => []),
      recordToolApproval: vi.fn(),
      resumeFromApproval: vi.fn(async () => null),
    } as never,
    registryStorage: { findById: vi.fn(async () => null) } as never,
    cursorCodec: CODEC,
  });
  routes.onError((error, c) => {
    if (error instanceof DomainError) return c.json({ error: error.message, code: error.code }, error.httpStatus);
    throw error;
  });
  return { routes, listToolApprovals };
}

describe("GET /tasks/:id/tool-approvals cursor pages", () => {
  it("walks tied decisions with page size 1 without gaps or duplicates", async () => {
    const rows = [
      approval(A, "2026-12-05T00:00:01.000000"),
      approval(B, "2026-12-05T00:00:01.000000"),
      approval(C, "2026-12-04T00:00:00.000000"),
    ];
    const { routes } = app(rows);
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let guard = 0; guard < 10; guard += 1) {
      const response = await routes.request(
        `/tasks/${TASK_ID}/tool-approvals?limit=1${cursor ? `&cursor=${cursor}` : ""}`,
      );
      expect(response.status).toBe(200);
      const payload = (await response.json()) as {
        data: { items: Array<{ id: string }>; nextCursor: string | null };
      };
      seen.push(...payload.data.items.map((row) => row.id));
      cursor = payload.data.nextCursor;
      if (!cursor) break;
    }
    expect(seen).toEqual([B, A, C]);
  });

  it("refuses offset, names an invalid limit and binds the cursor to the task", async () => {
    const { routes } = app([]);
    const legacy = await routes.request(`/tasks/${TASK_ID}/tool-approvals?offset=1`);
    expect(legacy.status).toBe(400);
    expect(((await legacy.json()) as { code?: string }).code).toBe("VALIDATION_ERROR");

    const limit = await routes.request(`/tasks/${TASK_ID}/tool-approvals?limit=0`);
    expect(limit.status).toBe(400);
    expect(((await limit.json()) as { code?: string }).code).toBe("INVALID_PAGE_LIMIT");

    const otherTask = "00000000-0000-4000-8000-0000000000b2";
    const cursor = CODEC.encode({
      kind: AGENT_TOOL_APPROVALS_CURSOR_KIND,
      fingerprint: agentToolApprovalsFingerprint({ taskId: otherTask }),
      position: ["2026-12-05T00:00:00.000000", A] as AgentListCursorPosition,
    });
    const wrongTask = await routes.request(`/tasks/${TASK_ID}/tool-approvals?cursor=${cursor}`);
    expect(wrongTask.status).toBe(400);
    expect(((await wrongTask.json()) as { code?: string }).code).toBe("INVALID_CURSOR");
  });

  it("passes the authenticated org to the service and store and 404s a task outside it", async () => {
    const { routes, listToolApprovals } = app([]);
    const response = await routes.request(`/tasks/${TASK_ID}/tool-approvals`);
    expect(response.status).toBe(200);
    expect(listToolApprovals).toHaveBeenCalledWith("org-1", TASK_ID, { limit: 50, position: null });
    await expect(response.json()).resolves.toMatchObject({
      data: { items: [], nextCursor: null },
    });

    const otherOrg = app([], "org-2");
    const missing = await otherOrg.routes.request(`/tasks/${TASK_ID}/tool-approvals`);
    expect(missing.status).toBe(404);
    expect(otherOrg.listToolApprovals).not.toHaveBeenCalled();
  });
});
