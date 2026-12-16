import { PERMISSIONS, type PermissionKey } from "@noname/auth";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DomainError } from "../../../../kernel/errors/domain-error";
import { createCursorCodec } from "../../../../kernel/http/pagination";
import { ORG_ID_KEY } from "../../../../platform/org";
import {
  AGENT_TASKS_CURSOR_KIND,
  agentTasksFingerprint,
} from "../../pagination";
import { registerAgentTaskRoutes } from "./tasks";

const auth = vi.hoisted(() => ({ permissions: [] as PermissionKey[] }));

vi.mock("../../../auth/http/middleware", () => ({
  requireActorPermission: vi.fn(async () => ({
    type: "human",
    userId: "user-1",
    userToken: "token",
    permissions: auth.permissions,
    verticalPermissions: [],
  })),
}));

vi.mock("../../queue", () => ({ enqueueAgentTask: vi.fn(async () => {}) }));

const TEST_CODEC = createCursorCodec({
  keys: [{ version: "test", secret: "pagination-test-secret-32-characters" }],
});

function app(list: ReturnType<typeof vi.fn>) {
  const routes = new Hono();
  routes.use("*", async (c, next) => {
    c.set(ORG_ID_KEY, "org-1");
    await next();
  });
  registerAgentTaskRoutes(routes, {
    service: { list } as never,
    taskStorage: {} as never,
    registryStorage: { list: vi.fn(async () => []) } as never,
    cursorCodec: TEST_CODEC,
  });
  routes.onError((error, c) => {
    if (error instanceof DomainError) {
      return c.json({ error: error.message, code: error.code }, error.httpStatus);
    }
    throw error;
  });
  return routes;
}

async function data(response: Response): Promise<unknown> {
  return ((await response.json()) as { data: unknown }).data;
}

describe("GET /tasks pagination", () => {
  beforeEach(() => {
    auth.permissions = [PERMISSIONS.AGENT_MANAGE];
  });

  it("returns the standard page envelope for an admin without an owner scope", async () => {
    const list = vi.fn(async () => ({ items: [], nextCursor: "next-token" }));
    const routes = app(list);

    const response = await routes.request("/tasks?status=awaiting_approval&limit=1");

    expect(response.status).toBe(200);
    expect(await data(response)).toEqual({ items: [], nextCursor: "next-token" });
    expect(list).toHaveBeenCalledWith(
      "org-1",
      { status: "awaiting_approval" },
      { limit: 1, position: null },
    );
  });

  it("scopes a non-admin to tasks of agents they own before the page boundary", async () => {
    auth.permissions = [PERMISSIONS.CONTENT_DRAFT_WRITE];
    const list = vi.fn(async () => ({ items: [], nextCursor: null }));
    const routes = app(list);

    const response = await routes.request("/tasks?type=orchestrate&layoutDocumentId=layout-1");

    expect(response.status).toBe(200);
    expect(list).toHaveBeenCalledWith(
      "org-1",
      { type: "orchestrate", targetLayoutDocumentId: "layout-1", ownerUserId: "user-1" },
      { limit: 50, position: null },
    );
  });

  it("refuses legacy offset/unknown params and names an invalid limit", async () => {
    const routes = app(vi.fn(async () => ({ items: [], nextCursor: null })));
    const legacy = await routes.request("/tasks?offset=10");
    const invalidLimit = await routes.request("/tasks?limit=0");

    expect(legacy.status).toBe(400);
    expect(((await legacy.json()) as { code?: string }).code).toBe("VALIDATION_ERROR");
    expect(invalidLimit.status).toBe(400);
    expect(((await invalidLimit.json()) as { code?: string }).code).toBe("INVALID_PAGE_LIMIT");
  });

  it("refuses a malformed cursor and a cursor bound to another query", async () => {
    const routes = app(vi.fn(async () => ({ items: [], nextCursor: null })));
    const malformed = await routes.request("/tasks?cursor=not-a-page-cursor");
    expect(malformed.status).toBe(400);
    expect(((await malformed.json()) as { code?: string }).code).toBe("INVALID_CURSOR");

    const otherQuery = TEST_CODEC.encode({
      kind: AGENT_TASKS_CURSOR_KIND,
      fingerprint: agentTasksFingerprint({}),
      position: ["2026-12-05T00:00:00.000000", "00000000-0000-4000-8000-000000000001"],
    });
    const wrongQuery = await routes.request(`/tasks?status=failed&cursor=${otherQuery}`);
    expect(wrongQuery.status).toBe(400);
    expect(((await wrongQuery.json()) as { code?: string }).code).toBe("INVALID_CURSOR");
  });
});
