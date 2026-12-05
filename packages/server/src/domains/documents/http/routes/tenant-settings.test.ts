import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { registerTenantSettingsRoutes } from "./tenant-settings";

const { denyUnlessMock } = vi.hoisted(() => ({ denyUnlessMock: vi.fn() }));

vi.mock("../../../auth/http/middleware", () => ({ denyUnless: denyUnlessMock }));

function storedSettings(current: Record<string, unknown> = {}) {
  return {
    id: "settings-1",
    orgId: "org-1",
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
}

function settings(current: Record<string, unknown> = {}) {
  const stored = storedSettings(current);
  return {
    get: vi.fn(async () => stored),
    // The adapter returns the stored row, so a PUT that changes one field still answers with every column.
    upsert: vi.fn(async (_orgId: string, next: Record<string, unknown>) => ({
      ...stored,
      ...next,
    })),
  };
}

function siteDomain(current: Record<string, unknown> = {}) {
  const stored = storedSettings(current);
  return {
    change: vi.fn(
      async (input: {
        orgId: string;
        slug: string;
        patch?: Record<string, unknown>;
      }): Promise<{ domain: { orgId: string; slug: string | null }; settings: unknown }> => ({
        domain: { orgId: input.orgId, slug: input.slug },
        // One write: the service composes the whole document from the patch and the slug.
        settings: { ...stored, ...input.patch, slug: input.slug },
      }),
    ),
  };
}

function app(tenantSettings: ReturnType<typeof settings>, domain?: ReturnType<typeof siteDomain>) {
  const routes = new Hono();
  routes.use("*", async (c, next) => {
    c.set("orgId", "org-1");
    c.set("userId", "user-1");
    await next();
  });
  registerTenantSettingsRoutes(routes, {
    service: { tenantSettings } as never,
    ...(domain ? { siteDomain: domain } : {}),
  } as never);
  return routes;
}

function put(routes: Hono, body: unknown) {
  return routes.request("/tenant_settings/default", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("tenant settings extensions (EXT-04)", () => {
  beforeEach(() => {
    denyUnlessMock.mockReset();
    denyUnlessMock.mockResolvedValue(undefined);
  });

  it("refuses to write extensions through the settings document", async () => {
    const tenantSettings = settings();

    const response = await put(app(tenantSettings), { extensions: ["commerce", "marketing"] });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "extensions_moved" });
    expect(tenantSettings.upsert).not.toHaveBeenCalled();
  });

  it("leaves the stored list alone while updating other settings", async () => {
    const tenantSettings = settings({ extensions: ["commerce"] });

    const response = await put(app(tenantSettings), { defaultLocale: "fr-FR" });

    expect(response.status).toBe(200);
    expect(tenantSettings.upsert).toHaveBeenCalledWith(
      "org-1",
      expect.objectContaining({ extensions: ["commerce"], defaultLocale: "fr-FR" }),
    );
  });
});

describe("tenant settings slug write (G1)", () => {
  beforeEach(() => {
    denyUnlessMock.mockReset();
    denyUnlessMock.mockResolvedValue(undefined);
  });

  it("delegates the whole write to the site-domain service, so there is one upsert and not two", async () => {
    const tenantSettings = settings({ slug: "yogastore" });
    const domain = siteDomain({ slug: "yogastore" });

    const response = await put(app(tenantSettings, domain), {
      slug: "yogastore-new",
      defaultLocale: "fr-FR",
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: { slug: "yogastore-new" } });
    expect(domain.change).toHaveBeenCalledWith({
      orgId: "org-1",
      actorOrgId: "org-1",
      slug: "yogastore-new",
      actorId: "user-1",
      actorType: "user",
      via: "tenant",
      patch: expect.objectContaining({ defaultLocale: "fr-FR" }),
    });
    // The P2: the route used to write the document again after the service had written the slug.
    expect(tenantSettings.upsert).not.toHaveBeenCalled();
    // Two permission gates: the settings document, then the site identity it now carries.
    expect(denyUnlessMock).toHaveBeenCalledTimes(2);
    expect(denyUnlessMock.mock.calls[1]?.[1]).toBe("tenant:manage");
  });

  it("refuses a slug write when the site-domain service is not wired", async () => {
    const tenantSettings = settings();

    const response = await put(app(tenantSettings), { slug: "new-site" });

    expect(response.status).toBe(503);
    expect(tenantSettings.upsert).not.toHaveBeenCalled();
  });

  it("refuses a null slug: releasing a hostname has no replacement to purge", async () => {
    const tenantSettings = settings();
    const domain = siteDomain();

    const response = await put(app(tenantSettings, domain), { slug: null });

    expect(response.status).toBe(400);
    expect(domain.change).not.toHaveBeenCalled();
    expect(tenantSettings.upsert).not.toHaveBeenCalled();
  });

  it("refuses the slug write when the caller may not manage the tenant", async () => {
    const tenantSettings = settings();
    const domain = siteDomain();
    denyUnlessMock
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(new Response(null, { status: 403 }));

    const response = await put(app(tenantSettings, domain), { slug: "new-site" });

    expect(response.status).toBe(403);
    expect(domain.change).not.toHaveBeenCalled();
  });
});
