import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import type { TenantRouteDeps } from "./deps";
import { registerTenantResolveRoutes } from "./resolve";

function app(options: {
  orgId?: string | null;
  slug?: string | null;
  ready?: boolean;
  readiness?: boolean;
}) {
  const readiness = {
    status: vi.fn(async () => ({ ready: options.ready ?? true })),
  };
  const deps = {
    service: {} as never,
    tenantSettings: {
      resolveStoreSlug: vi.fn(async () => (options.orgId === undefined ? "org-1" : options.orgId)),
      get: vi.fn(async () => ({ slug: options.slug === undefined ? "yogastore" : options.slug })),
    },
    ...(options.readiness === false ? {} : { readiness }),
  } as unknown as TenantRouteDeps;
  const routes = new Hono();
  registerTenantResolveRoutes(routes, deps);
  return { routes, readiness };
}

describe("GET /api/tenants/resolve/:slug", () => {
  it("resolves a ready tenant with servable true", async () => {
    const { routes } = app({});
    const response = await routes.request("/resolve/yogastore");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      data: { orgId: "org-1", slug: "yogastore", servable: true },
    });
  });

  it("keeps org resolution working when the tenant is not publicly ready (servable false)", async () => {
    const { routes, readiness } = app({ ready: false });
    const response = await routes.request("/resolve/yogastore");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      // Proxy, login and admin bootstrap depend on the org id while provisioning is still running.
      data: { orgId: "org-1", slug: "yogastore", servable: false },
    });
    expect(readiness.status).toHaveBeenCalledWith("org-1");
  });

  it("fails closed for servable when readiness is not wired, but still resolves the org", async () => {
    const { routes } = app({ readiness: false });
    const response = await routes.request("/resolve/yogastore");
    expect(await response.json()).toMatchObject({
      data: { orgId: "org-1", servable: false },
    });
  });

  it("answers 404 for an unknown slug", async () => {
    const { routes } = app({ orgId: null });
    expect((await routes.request("/resolve/unknown")).status).toBe(404);
  });

  it("resolves the platform host from configuration and marks it servable", async () => {
    const previous = process.env.PLATFORM_ORG_ID;
    process.env.PLATFORM_ORG_ID = "platform-org";
    try {
      const { routes } = app({});
      const response = await routes.request("/resolve/platform");
      expect(await response.json()).toMatchObject({
        data: { orgId: "platform-org", slug: "platform", platform: true, servable: true },
      });
    } finally {
      if (previous === undefined) delete process.env.PLATFORM_ORG_ID;
      else process.env.PLATFORM_ORG_ID = previous;
    }
  });
});
