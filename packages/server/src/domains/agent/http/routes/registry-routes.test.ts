import { PERMISSIONS } from "@noname/auth";
import { agentRouteTable, type RegisteredAgentDto } from "@noname/contracts";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import type { UserIdentityResolver } from "../../../../kernel/auth/user-identity";
import { DomainError } from "../../../../kernel/errors/domain-error";
import { createCursorCodec } from "../../../../kernel/http/pagination";
import { ORG_ID_KEY } from "../../../../platform/org";
import { AGENT_REGISTRY_CURSOR_KIND, agentRegistryFingerprint } from "../../pagination";
import { registerAgentRegistryRoutes } from "./registry";

/**
 * Route-level contract tests for the agent registry (CON-01).
 *
 * The drift case fails on the parent commit: the route returned the storage row unvalidated, so an agent without its `slug`
 * answered 200.
 */
const authState = vi.hoisted(() => ({ permissions: [] as string[] }));

vi.mock("../../../auth/http/middleware", () => ({
  requireHumanPermission: vi.fn(async () => ({
    userId: "user-1",
    userToken: "token",
    permissions: authState.permissions,
  })),
}));

const TEST_CODEC = createCursorCodec({
  keys: [{ version: "test", secret: "pagination-test-secret-32-characters" }],
});

const AGENT = {
  id: "agent-1",
  orgId: "org-1",
  slug: "editor",
  label: "Editor agent",
  ownerUserId: "user-1",
  zitadelAgentUserId: null,
  allowedTools: ["read_documents"],
  createdAt: new Date("2026-11-30T10:00:00.000Z"),
};

function app(
  registry: Record<string, unknown>,
  killSwitches?: {
    pausedAgentIds: (orgId: string, ids: readonly string[]) => Promise<Set<string>>;
  },
  options: { permissions?: string[]; identity?: UserIdentityResolver } = {},
) {
  authState.permissions = options.permissions ?? [];
  const routes = new Hono();
  routes.use("*", async (c, next) => {
    c.set(ORG_ID_KEY, "org-1");
    await next();
  });
  registerAgentRegistryRoutes(routes, registry as never, killSwitches, {
    cursorCodec: TEST_CODEC,
    identity: options.identity ?? identityResolver(),
  });
  routes.onError((error, c) => {
    if (error instanceof DomainError) {
      return c.json({ error: error.message, code: error.code }, error.httpStatus);
    }
    throw error;
  });
  return routes;
}

type OwnerIdentity = NonNullable<RegisteredAgentDto["owner"]>;

function identityResolver(owners: Record<string, OwnerIdentity> = {}) {
  const resolveMany = vi.fn(async (_orgId: string, userIds: string[]) =>
    Object.fromEntries(
      userIds.map((userId) => {
        const owner = owners[userId];
        return [userId, owner ? { userId, ...owner } : null];
      }),
    ),
  );
  const resolver: UserIdentityResolver = {
    resolve: vi.fn(async (_orgId: string, userId: string) => {
      const owner = owners[userId];
      return owner ? { userId, ...owner } : null;
    }),
    resolveMany,
    findIdByEmail: vi.fn(async () => null),
  };
  return { ...resolver, resolveMany };
}

async function data(response: Response): Promise<unknown> {
  return ((await response.json()) as { data: unknown }).data;
}

async function code(response: Response): Promise<string | undefined> {
  return ((await response.json()) as { code?: string }).code;
}

describe("agent registry satisfies its descriptors", () => {
  it("requires a catalogue type for a new agent registration", async () => {
    const register = vi.fn();
    const routes = app({ register }, undefined, { permissions: [PERMISSIONS.CONTENT_DRAFT_WRITE] });

    const response = await routes.request("/registry", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ slug: "copy-assistant" }),
    });

    expect(response.status).toBe(400);
    expect(register).not.toHaveBeenCalled();
  });

  it("serializes an agent's timestamps inside the cursor page envelope", async () => {
    const routes = app({ list: vi.fn(async () => ({ items: [AGENT], nextCursor: null })) });

    const response = await routes.request("/registry");
    const payload = (await data(response)) as {
      items: Array<Record<string, unknown>>;
      nextCursor: string | null;
    };

    expect(response.status).toBe(200);
    expect(agentRouteTable.registry.response.safeParse(payload).success).toBe(true);
    expect(payload.items[0]?.createdAt).toBe("2026-11-30T10:00:00.000Z");
    expect(payload.nextCursor).toBeNull();
  });

  it("rejects an agent row missing its slug", async () => {
    const { slug: _dropped, ...withoutSlug } = AGENT;
    const routes = app({
      list: vi.fn(async () => ({ items: [withoutSlug], nextCursor: null })),
    });

    const response = await routes.request("/registry");
    const payload = (await response.json()) as { code?: string };

    expect(response.status).toBe(500);
    expect(payload.code).toBe("CONTRACT_VIOLATION");
  });

  it("refuses legacy offset/unknown params, names an invalid limit and refuses malformed cursors", async () => {
    const routes = app({ list: vi.fn(async () => ({ items: [], nextCursor: null })) });

    const legacy = await routes.request("/registry?offset=5");
    expect(legacy.status).toBe(400);
    expect(await code(legacy)).toBe("VALIDATION_ERROR");

    const unknown = await routes.request("/registry?status=active");
    expect(unknown.status).toBe(400);
    expect(await code(unknown)).toBe("VALIDATION_ERROR");

    const limit = await routes.request("/registry?limit=0");
    expect(limit.status).toBe(400);
    expect(await code(limit)).toBe("INVALID_PAGE_LIMIT");

    const malformed = await routes.request("/registry?cursor=not-a-page-cursor");
    expect(malformed.status).toBe(400);
    expect(await code(malformed)).toBe("INVALID_CURSOR");
  });

  it("binds a cursor to the registry collection and to the owner scope", async () => {
    const list = vi.fn(async () => ({ items: [], nextCursor: null }));
    const routes = app({ list });

    const fromOtherCollection = TEST_CODEC.encode({
      kind: "agents.tasks",
      fingerprint: agentRegistryFingerprint(),
      position: ["editor", "00000000-0000-4000-8000-000000000001"],
    });
    const wrongKind = await routes.request(`/registry?cursor=${fromOtherCollection}`);
    expect(wrongKind.status).toBe(400);
    expect(await code(wrongKind)).toBe("INVALID_CURSOR");

    const unscoped = TEST_CODEC.encode({
      kind: AGENT_REGISTRY_CURSOR_KIND,
      fingerprint: agentRegistryFingerprint(),
      position: ["editor", "00000000-0000-4000-8000-000000000001"],
    });
    const wrongQuery = await routes.request(`/registry?mine=true&cursor=${unscoped}`);
    expect(wrongQuery.status).toBe(400);
    expect(await code(wrongQuery)).toBe("INVALID_CURSOR");
  });

  it("applies `mine` as a store owner predicate and decodes a matching cursor position", async () => {
    const list = vi.fn(async () => ({ items: [], nextCursor: null }));
    const routes = app({ list });
    const cursor = TEST_CODEC.encode({
      kind: AGENT_REGISTRY_CURSOR_KIND,
      fingerprint: agentRegistryFingerprint({ ownerUserId: "user-1" }),
      position: ["editor", "00000000-0000-4000-8000-000000000001"],
    });

    const response = await routes.request(`/registry?mine=true&limit=10&cursor=${cursor}`);
    expect(response.status).toBe(200);
    expect(list).toHaveBeenCalledWith(
      "org-1",
      { limit: 10, position: ["editor", "00000000-0000-4000-8000-000000000001"] },
      { ownerUserId: "user-1" },
    );
  });

  it("derives paused from a lookup bounded to the page's agent ids", async () => {
    const second = { ...AGENT, id: "agent-2", slug: "writer", label: "Writer" };
    const registry = {
      list: vi.fn(async () => ({ items: [AGENT, second], nextCursor: null })),
    };
    const pausedAgentIds = vi.fn(async () => new Set([AGENT.id]));
    const routes = app(registry, { pausedAgentIds });

    const response = await routes.request("/registry");
    const payload = (await data(response)) as { items: Array<{ paused?: boolean }> };

    expect(response.status).toBe(200);
    expect(pausedAgentIds).toHaveBeenCalledWith("org-1", [AGENT.id, second.id]);
    expect(payload.items.map((row) => row.paused)).toEqual([true, false]);
  });

  it("resolves distinct owners page-scoped and withholds email from a viewer without roster access", async () => {
    const second = { ...AGENT, id: "agent-2", slug: "writer", ownerUserId: "user-2" };
    const identity = identityResolver({
      "user-1": { displayName: "Ada Admin", email: "ada@example.test" },
      "user-2": { displayName: "Ed Editor", email: "ed@example.test" },
    });
    const routes = app(
      {
        list: vi.fn(async () => ({
          items: [AGENT, { ...AGENT, id: "agent-3", slug: "third" }, second],
          nextCursor: null,
        })),
      },
      undefined,
      { identity },
    );

    const response = await routes.request("/registry");
    const payload = (await data(response)) as {
      items: Array<{ owner: OwnerIdentity | null }>;
    };

    expect(response.status).toBe(200);
    expect(identity.resolveMany).toHaveBeenCalledWith("org-1", ["user-1", "user-2"]);
    expect(payload.items.map((item) => item.owner)).toEqual([
      { displayName: "Ada Admin", email: null },
      { displayName: "Ada Admin", email: null },
      { displayName: "Ed Editor", email: null },
    ]);
  });

  it("returns email only to a viewer who may read the roster", async () => {
    const identity = identityResolver({
      "user-1": { displayName: "Ada Admin", email: "ada@example.test" },
    });
    const routes = app(
      { list: vi.fn(async () => ({ items: [AGENT], nextCursor: null })) },
      undefined,
      { identity, permissions: [PERMISSIONS.SCOPE_MANAGE] },
    );

    const response = await routes.request("/registry");
    const payload = (await data(response)) as {
      items: Array<{ owner: OwnerIdentity | null }>;
    };

    expect(payload.items[0]?.owner).toEqual({
      displayName: "Ada Admin",
      email: "ada@example.test",
    });
  });

  it("keeps the raw owner id as the fallback when no identity resolves", async () => {
    const routes = app({ list: vi.fn(async () => ({ items: [AGENT], nextCursor: null })) });

    const response = await routes.request("/registry");
    const payload = (await data(response)) as {
      items: Array<{ owner: OwnerIdentity | null }>;
    };

    expect(response.status).toBe(200);
    expect(payload.items[0]?.owner).toBeNull();
  });
});
