import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { registerOrgLocaleRoutes } from "./site-locales";

const { denyUnlessMock } = vi.hoisted(() => ({ denyUnlessMock: vi.fn() }));

vi.mock("../../../auth/http/middleware", () => ({ denyUnless: denyUnlessMock }));

const SETTINGS = {
  locales: ["en-US", "fr-CA"],
  defaultLocale: "en-US",
  missingLocalePolicy: "redirect" as const,
};

function app(service: Record<string, unknown>) {
  const routes = new Hono();
  routes.use("*", async (c, next) => {
    c.set("orgId", "org-1");
    c.set("userId", "user-1");
    await next();
  });
  registerOrgLocaleRoutes(routes, { service: { siteLocales: service } } as never);
  return routes;
}

function service() {
  return {
    read: vi.fn(async () => SETTINGS),
    update: vi.fn(async () => SETTINGS),
    previewDefaultLocale: vi.fn(async () => ({
      currentDefaultLocale: "en-US",
      targetDefaultLocale: "fr-CA",
      digest: "digest",
      counts: {
        totalRoutes: 0,
        defaultRoutesPrefixed: 0,
        targetRoutesPromoted: 0,
        routesUnchanged: 0,
        unprefixedUrlsReplaced: 0,
        unprefixedUrlsBecomingMissing: 0,
        conflicts: 0,
      },
      changes: [],
      changesTruncated: false,
      conflicts: [],
    })),
    migrateDefaultLocale: vi.fn(async () => ({ ...SETTINGS, defaultLocale: "fr-CA" })),
  };
}

describe("tenant locale routes", () => {
  beforeEach(() => {
    denyUnlessMock.mockReset();
    denyUnlessMock.mockResolvedValue(undefined);
  });

  it("reads and updates the locale registry through the tenant permission", async () => {
    const locales = service();
    const routes = app(locales);

    const read = await routes.request("/tenant_settings/locales");
    expect(read.status).toBe(200);
    expect(await read.json()).toMatchObject({ data: SETTINGS });
    expect(denyUnlessMock).toHaveBeenCalledWith(expect.anything(), "tenant:manage");

    const update = await routes.request("/tenant_settings/locales", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ locales: ["en-US", "de-DE"], missingLocalePolicy: "not_found" }),
    });
    expect(update.status).toBe(200);
    expect(locales.update).toHaveBeenCalledWith(
      "org-1",
      { locales: ["en-US", "de-DE"], missingLocalePolicy: "not_found" },
      { actorId: "user-1", actorType: "user", via: "tenant" },
    );
  });

  it("rejects an unknown field such as a smuggled orgId", async () => {
    const locales = service();

    const update = await app(locales).request("/tenant_settings/locales", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ locales: ["en-US"], orgId: "org-2" }),
    });

    expect(update.status).toBe(400);
    expect(locales.update).not.toHaveBeenCalled();
  });

  it("forwards an initial-set defaultLocale to the locale service", async () => {
    const locales = service();
    const response = await app(locales).request("/tenant_settings/locales", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        locales: ["fr-CA"],
        defaultLocale: "fr-CA",
        missingLocalePolicy: "not_found",
        slug: "yogastore",
      }),
    });
    expect(response.status).toBe(200);
    expect(locales.update).toHaveBeenCalledWith(
      "org-1",
      {
        locales: ["fr-CA"],
        defaultLocale: "fr-CA",
        missingLocalePolicy: "not_found",
        slug: "yogastore",
      },
      { actorId: "user-1", actorType: "user", via: "tenant" },
    );
  });

  it("previews and applies the guided default-locale migration", async () => {
    const locales = service();
    const routes = app(locales);

    const preview = await routes.request(
      "/tenant_settings/default-locale/preview?defaultLocale=fr-CA",
    );
    expect(preview.status).toBe(200);
    expect(locales.previewDefaultLocale).toHaveBeenCalledWith("org-1", "fr-CA");

    const apply = await routes.request("/tenant_settings/default-locale/migrate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ defaultLocale: "fr-CA", digest: "digest" }),
    });
    expect(apply.status).toBe(200);
    expect(locales.migrateDefaultLocale).toHaveBeenCalledWith("org-1", {
      defaultLocale: "fr-CA",
      digest: "digest",
    });
  });
});
