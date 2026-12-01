import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { registerTenantSettingsRoutes } from "./tenant-settings";

const { denyUnlessMock } = vi.hoisted(() => ({ denyUnlessMock: vi.fn() }));

vi.mock("../../../auth/http/middleware", () => ({ denyUnless: denyUnlessMock }));

function settings(current: Record<string, unknown> = {}) {
  const stored = {
    id: "settings-1",
    orgId: "org-1",
    privateEntry: null,
    publishableKey: null,
    slug: "yogastore",
    locales: ["en-US"],
    defaultLocale: "en-US",
    seo: {},
    integrations: {},
    extensions: ["commerce"],
    branding: {},
    auth: { providers: [], allowPassword: true, idpIds: {}, providerLabels: {} },
    ...current,
  };
  return {
    get: vi.fn(async () => stored),
    // The adapter returns the stored row, so a PUT that changes one field still answers with every column.
    upsert: vi.fn(async (_orgId: string, next: Record<string, unknown>) => ({
      ...stored,
      ...next,
    })),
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

  it("refuses to write extensions through the settings document", async () => {
    const tenantSettings = settings();

    const response = await app(tenantSettings).request("/tenant_settings/default", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ extensions: ["commerce", "marketing"] }),
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "extensions_moved" });
    expect(tenantSettings.upsert).not.toHaveBeenCalled();
  });

  it("leaves the stored list alone while updating other settings", async () => {
    const tenantSettings = settings({ extensions: ["commerce"] });

    const response = await app(tenantSettings).request("/tenant_settings/default", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ defaultLocale: "fr-FR" }),
    });

    expect(response.status).toBe(200);
    expect(tenantSettings.upsert).toHaveBeenCalledWith(
      "org-1",
      expect.objectContaining({ extensions: ["commerce"], defaultLocale: "fr-FR" }),
    );
  });
});
