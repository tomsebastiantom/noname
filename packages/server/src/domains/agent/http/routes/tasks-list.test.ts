import { PERMISSIONS, type PermissionKey } from "@noname/auth";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DomainError } from "../../../../kernel/errors/domain-error";
import { createCursorCodec } from "../../../../kernel/http/pagination";
import { ORG_ID_KEY } from "../../../../platform/org";
import { AGENT_TASKS_CURSOR_KIND, agentTasksFingerprint } from "../../pagination";
import { registerAgentTaskRoutes } from "./tasks";
import { testIdentityResolver } from "./test-helpers";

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

function app(list: ReturnType<typeof vi.fn>, identity = testIdentityResolver()) {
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
    identity,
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

  it("no longer serves the deleted old agent budget policy route", async () => {
    const routes = app(vi.fn(async () => ({ items: [], nextCursor: null })));
    const response = await routes.request("/budget");
    expect(response.status).toBe(404);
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

  it("redacts a platform-funded credential id on the tenant-facing list and exposes a BYOK one", async () => {
    const task = (overrides: Record<string, unknown>) => ({
      id: "task-1",
      orgId: "org-1",
      type: "orchestrate",
      status: "completed",
      prompt: "p",
      input: {},
      output: null,
      error: null,
      model: "gpt-a",
      providerId: "prov-openai",
      credentialId: "cred-default",
      funding: "platform",
      tokens: 10,
      registeredAgentId: "agent-1",
      createdBy: null,
      approvedBy: null,
      rejectedBy: null,
      createdAt: "2026-12-20T00:00:00.000Z",
      updatedAt: "2026-12-20T00:00:00.000Z",
      heartbeatAt: null,
      ...overrides,
    });
    const list = vi.fn(async () => ({
      items: [
        task({ id: "task-p", funding: "platform", credentialId: "cred-plat" }),
        task({ id: "task-b", funding: "tenant", credentialId: "cred-byok" }),
      ],
      nextCursor: null,
    }));
    const routes = app(list);
    const response = await routes.request("/tasks");
    expect(response.status).toBe(200);
    const body = (await data(response)) as {
      items: Array<{ id: string; credentialId: string | null; funding: string | null }>;
    };
    // RFC §6.4: the tenant never sees a platform credential id; the BYOK run exposes its own.
    expect(body.items.map((row) => ({ id: row.id, credentialId: row.credentialId }))).toEqual([
      { id: "task-p", credentialId: null },
      { id: "task-b", credentialId: "cred-byok" },
    ]);
  });

  it("resolves the page's human actors once and leaves non-human audit records alone", async () => {
    auth.permissions = [PERMISSIONS.AGENT_MANAGE, PERMISSIONS.SCOPE_MANAGE];
    const identity = testIdentityResolver({
      "user-reviewer": { displayName: "Ada Reviewer", email: "ada@example.test" },
      "user-starter": { displayName: "Starter Sam", email: "starter@example.test" },
    });
    const base = {
      orgId: "org-1",
      type: "orchestrate",
      status: "approved",
      prompt: "p",
      input: {},
      output: null,
      error: null,
      model: null,
      providerId: null,
      credentialId: null,
      funding: null,
      tokens: null,
      registeredAgentId: "agent-1",
      createdBy: null,
      approvedBy: null,
      rejectedBy: null,
      createdAt: new Date("2026-12-20T00:00:00.000Z"),
      updatedAt: new Date("2026-12-20T00:00:00.000Z"),
      heartbeatAt: null,
    };
    const list = vi.fn(async () => ({
      items: [
        {
          ...base,
          id: "task-1",
          createdBy: {
            actorType: "human",
            actorId: "user-starter",
            onBehalfOf: null,
            at: new Date("2026-12-20T00:00:00.000Z"),
          },
          approvedBy: {
            actorType: "human",
            actorId: "user-reviewer",
            onBehalfOf: null,
            at: new Date("2026-12-20T00:00:00.000Z"),
          },
        },
        {
          ...base,
          id: "task-2",
          createdBy: {
            actorType: "agent",
            actorId: "agent-xyz",
            onBehalfOf: null,
            at: new Date("2026-12-20T00:00:00.000Z"),
          },
          rejectedBy: {
            actorType: "human",
            actorId: "user-reviewer",
            onBehalfOf: null,
            at: new Date("2026-12-20T00:00:00.000Z"),
          },
        },
      ],
      nextCursor: null,
    }));
    const routes = app(list, identity);
    const response = await routes.request("/tasks");
    expect(response.status).toBe(200);
    const body = (await data(response)) as {
      items: Array<{
        createdBy: {
          actorType: string;
          actor: { userId: string; displayName: string | null; email: string | null };
        };
        approvedBy: {
          actorType: string;
          actor: { userId: string; displayName: string | null; email: string | null };
        };
        rejectedBy: {
          actorType: string;
          actor: { userId: string; displayName: string | null; email: string | null };
        };
      }>;
    };
    expect(body.items[0]?.approvedBy).toMatchObject({
      actorType: "human",
      actor: {
        userId: "user-reviewer",
        displayName: "Ada Reviewer",
        email: "ada@example.test",
      },
    });
    expect(body.items[0]?.createdBy).toMatchObject({
      actor: {
        userId: "user-starter",
        displayName: "Starter Sam",
        email: "starter@example.test",
      },
    });
    expect(body.items[1]?.rejectedBy).toMatchObject({
      actor: {
        userId: "user-reviewer",
        displayName: "Ada Reviewer",
        email: "ada@example.test",
      },
    });
    // Non-human actors are not user-directory lookups; they stay unresolved without an actor id display field.
    expect(body.items[1]?.createdBy).toMatchObject({
      actorType: "agent",
      actor: { userId: "agent-xyz", displayName: null, email: null },
    });
    expect(JSON.stringify(body.items[1]?.createdBy)).not.toContain("actorId");
    expect(identity.resolveMany).toHaveBeenCalledTimes(1);
    expect(identity.resolveMany).toHaveBeenCalledWith("org-1", ["user-starter", "user-reviewer"]);
    expect(identity.resolve).not.toHaveBeenCalled();
  });

  it("keeps the viewer's own email but hides other actors' emails without roster access", async () => {
    auth.permissions = [PERMISSIONS.AGENT_MANAGE];
    const identity = testIdentityResolver({
      "user-1": { displayName: "Self User", email: "self@example.test" },
      "user-reviewer": { displayName: "Ada Reviewer", email: "ada@example.test" },
      "user-noname": { displayName: null, email: "noname@example.test" },
    });
    const base = {
      id: "task-1",
      orgId: "org-1",
      type: "orchestrate",
      status: "approved",
      prompt: "p",
      input: {},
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
        at: new Date("2026-12-20T00:00:00.000Z"),
      },
      approvedBy: {
        actorType: "human",
        actorId: "user-reviewer",
        onBehalfOf: null,
        at: new Date("2026-12-20T00:00:00.000Z"),
      },
      rejectedBy: {
        actorType: "human",
        actorId: "user-noname",
        onBehalfOf: null,
        at: new Date("2026-12-20T00:00:00.000Z"),
      },
      createdAt: new Date("2026-12-20T00:00:00.000Z"),
      updatedAt: new Date("2026-12-20T00:00:00.000Z"),
      heartbeatAt: null,
    };
    const routes = app(
      vi.fn(async () => ({ items: [base], nextCursor: null })),
      identity,
    );
    const response = await routes.request("/tasks");
    expect(response.status).toBe(200);
    const body = (await data(response)) as {
      items: Array<{
        createdBy: { actor: { userId: string; displayName: string | null; email: string | null } };
        approvedBy: { actor: { userId: string; displayName: string | null; email: string | null } };
        rejectedBy: { actor: { userId: string; displayName: string | null; email: string | null } };
      }>;
    };
    expect(body.items[0]?.createdBy.actor).toEqual({
      userId: "user-1",
      displayName: "Self User",
      email: "self@example.test",
    });
    expect(body.items[0]?.approvedBy.actor).toEqual({
      userId: "user-reviewer",
      displayName: "Ada Reviewer",
      email: null,
    });
    expect(body.items[0]?.rejectedBy.actor).toEqual({
      userId: "user-noname",
      displayName: null,
      email: null,
    });
  });
});
