import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { registerAuthConfigRoutes } from "./config";

/**
 * SRV-ID-01: a route resolves its org from a path segment, and a platform-wide permission check says nothing about which
 * tenant the caller is acting for. These tests drive the real routes: a caller authenticated for one tenant must not be
 * able to read or rewrite another tenant's login configuration.
 */
const { requireAuthManageMock } = vi.hoisted(() => ({
  requireAuthManageMock: vi.fn(),
}));

vi.mock("./deps", async () => {
  const actual = await vi.importActual<typeof import("./deps")>("./deps");
  return { ...actual, requireAuthManage: requireAuthManageMock };
});

function appFor(
  callerOrgId: string,
  tenantSettings: { resolveStoreSlug: (slug: string) => Promise<string> },
) {
  const routes = new Hono();
  routes.use("*", async (c, next) => {
    c.set("orgId", callerOrgId);
    c.set("userId", "admin-1");
    await next();
  });
  const updateConfig = vi.fn(async () => ({ providers: [] }));
  registerAuthConfigRoutes(routes, {
    identity: { getConfig: vi.fn(async () => ({ providers: [] })), updateConfig },
    tenantSettings,
  } as never);
  return { routes, updateConfig };
}

describe("auth config route acting-org guard", () => {
  beforeEach(() => {
    requireAuthManageMock.mockResolvedValue({ type: "human", userId: "admin-1" });
  });

  const tenantSettings = {
    resolveStoreSlug: async (slug: string) => (slug === "tenant-b" ? "org-b" : "org-a"),
  };

  it("refuses a caller reading another tenant's login config", async () => {
    const { routes } = appFor("org-a", tenantSettings);

    const response = await routes.request("/tenant-b/config");

    // 404, not 403: the caller has no business knowing whether that tenant exists.
    expect(response.status).toBe(404);
  });

  it("refuses a caller rewriting another tenant's login config", async () => {
    const { routes, updateConfig } = appFor("org-a", tenantSettings);

    const response = await routes.request("/tenant-b/config", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ providers: [] }),
    });

    expect(response.status).toBe(404);
    expect(updateConfig).not.toHaveBeenCalled();
  });

  it("allows the caller's own tenant", async () => {
    const { routes } = appFor("org-a", tenantSettings);

    const response = await routes.request("/tenant-a/config");

    expect(response.status).toBe(200);
  });
});
