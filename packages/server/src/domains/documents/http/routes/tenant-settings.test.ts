import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { registerTenantSettingsRoutes } from "./tenant-settings";

const { denyUnlessMock } = vi.hoisted(() => ({ denyUnlessMock: vi.fn() }));

vi.mock("../../../auth/http/middleware", () => ({ denyUnless: denyUnlessMock }));

function settings(current: Record<string, unknown> = {}) {
  return {
    get: vi.fn(async () => ({
      slug: "yogastore",
      locales: ["en-US"],
      defaultLocale: "en-US",
      seo: {},
      integrations: {},
      extensions: ["commerce"],
      branding: {},
      auth: { providers: [], allowPassword: true, idpIds: {}, providerLabels: {} },
      ...current,
    })),
    upsert: vi.fn(async (_orgId: string, next: Record<string, unknown>) => next),
  };
}

function app(tenantSettings: ReturnType<typeof settings>) {
  const routes = new Hono();
  routes.use("*", async (c, next) => {
    c.set("orgId", "org-1");
    await next();
  });
  registerTenantSettingsRoutes(routes, {
    service: { tenantSettings } as never,
  } as never);
  return routes;
}

describe("tenant settings extensions (EXT-04)", () => {
  beforeEach(() => {
    denyUnlessMock.mockReset();
    denyUnlessMock.mockResolvedValue(undefined);
  });

  it("rejects an unknown extension instead of writing it", async () => {
    const tenantSettings = settings();

    const response = await app(tenantSettings).request("/tenant_settings/default", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ extensions: ["commerce", "marketing"] }),
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "unknown_extension" });
    expect(tenantSettings.upsert).not.toHaveBeenCalled();
  });

  it("accepts a known extension list", async () => {
    const tenantSettings = settings({ extensions: [] });

    const response = await app(tenantSettings).request("/tenant_settings/default", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ extensions: ["commerce"] }),
    });

    expect(response.status).toBe(200);
    expect(tenantSettings.upsert).toHaveBeenCalledWith(
      "org-1",
      expect.objectContaining({ extensions: ["commerce"] }),
    );
  });

  it("leaves the current list alone when the field is omitted", async () => {
    const tenantSettings = settings({ extensions: ["commerce"] });

    await app(tenantSettings).request("/tenant_settings/default", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ defaultLocale: "fr-FR" }),
    });

    expect(tenantSettings.upsert).toHaveBeenCalledWith(
      "org-1",
      expect.objectContaining({ extensions: ["commerce"] }),
    );
  });
});
