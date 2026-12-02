import { agentRouteTable } from "@noname/contracts";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { DomainError } from "../../../../kernel/errors/domain-error";
import { ORG_ID_KEY } from "../../../../platform/org";
import { registerAgentRegistryRoutes } from "./registry";

/**
 * Route-level contract tests for the agent registry (CON-01).
 *
 * The drift case fails on the parent commit: the route returned the storage row unvalidated, so an agent without its `slug`
 * answered 200.
 */
vi.mock("../../../auth/http/middleware", () => ({
  requireHumanPermission: vi.fn(async () => ({
    userId: "user-1",
    userToken: "token",
    permissions: [],
  })),
}));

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

function app(registry: Record<string, unknown>) {
  const routes = new Hono();
  routes.use("*", async (c, next) => {
    c.set(ORG_ID_KEY, "org-1");
    await next();
  });
  registerAgentRegistryRoutes(routes, registry as never);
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

describe("agent registry satisfies its descriptors", () => {
  it("serializes an agent's timestamps", async () => {
    const routes = app({ list: vi.fn(async () => [AGENT]) });

    const response = await routes.request("/registry");
    const payload = await data(response);

    expect(response.status).toBe(200);
    expect(agentRouteTable.registry.response.safeParse(payload).success).toBe(true);
    expect((payload as Array<Record<string, unknown>>)[0]?.createdAt).toBe(
      "2026-11-30T10:00:00.000Z",
    );
  });

  it("rejects an agent row missing its slug", async () => {
    const { slug: _dropped, ...withoutSlug } = AGENT;
    const routes = app({ list: vi.fn(async () => [withoutSlug]) });

    const response = await routes.request("/registry");
    const payload = (await response.json()) as { code?: string };

    expect(response.status).toBe(500);
    expect(payload.code).toBe("CONTRACT_VIOLATION");
  });
});
