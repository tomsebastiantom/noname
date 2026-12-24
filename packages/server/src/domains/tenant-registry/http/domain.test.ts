import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OrgLocaleSettingsPort, TenantDirectoryService, TenantSiteDomainPort } from "../ports";
import { createTenantDirectoryRoutes } from "./api";

/**
 * G1's platform override: a platform operator renames a tenant that is not their own org.
 *
 * This is the one route allowed to name another tenant, so the permission split is the assertion —
 * read is `releases:platform_read`, the write is `releases:platform_write` — and an unknown or
 * soft-deleted target is a 404 like every other platform route, not a settings row invented for a typo.
 */
type Entry = { orgId: string; slug: string; status: string } | null;

let directoryEntry: Entry = { orgId: "org-2", slug: "tenant-site", status: "active" };

const directory = {
  get: vi.fn(async () => directoryEntry),
  list: vi.fn(async () => []),
} as unknown as TenantDirectoryService;

const { requirePlatformOperatorMock } = vi.hoisted(() => ({
  requirePlatformOperatorMock: vi.fn(),
}));

vi.mock("../../auth/http/middleware", async () => {
  const actual = await vi.importActual<typeof import("../../auth/http/middleware")>(
    "../../auth/http/middleware",
  );
  return { ...actual, requirePlatformOperator: requirePlatformOperatorMock };
});

function domain(): TenantSiteDomainPort {
  return {
    read: vi.fn(async (orgId: string) => ({ orgId, slug: "tenant-site" })),
    change: vi.fn(async (input: { orgId: string; slug: string }) => ({
      domain: { orgId: input.orgId, slug: input.slug },
    })),
  } as TenantSiteDomainPort;
}

function localePort(): OrgLocaleSettingsPort {
  const settings = {
    locales: ["en-US", "fr-CA"],
    defaultLocale: "en-US",
    missingLocalePolicy: "redirect" as const,
  };
  return {
    read: vi.fn(async () => settings),
    initialize: vi.fn(async () => ({ settings, initialized: false, slug: "tenant-site" })),
    update: vi.fn(async () => settings),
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
    migrateDefaultLocale: vi.fn(async () => ({ ...settings, defaultLocale: "fr-CA" })),
  } as unknown as OrgLocaleSettingsPort;
}

function app(siteDomain: TenantSiteDomainPort | undefined, locales?: OrgLocaleSettingsPort) {
  const root = new Hono();
  root.use("*", async (c, next) => {
    c.set("orgId", "platform-org");
    await next();
  });
  root.route(
    "/api/platform/tenants",
    createTenantDirectoryRoutes(directory, {
      ...(siteDomain ? { domain: siteDomain } : {}),
      ...(locales ? { locales } : {}),
    }),
  );
  return root;
}

describe("platform site domain override", () => {
  beforeEach(() => {
    directoryEntry = { orgId: "org-2", slug: "tenant-site", status: "active" };
    requirePlatformOperatorMock.mockReset();
    requirePlatformOperatorMock.mockResolvedValue({
      userId: "operator-1",
      roles: ["platform_operator"],
      permissions: ["releases:platform_read", "releases:platform_write"],
    });
  });

  it("reads another tenant's site slug", async () => {
    const siteDomain = domain();

    const response = await app(siteDomain).request("/api/platform/tenants/org-2/domain");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      data: { orgId: "org-2", slug: "tenant-site" },
    });
    expect(siteDomain.read).toHaveBeenCalledWith("org-2");
  });

  it("renames another tenant as the platform operator", async () => {
    const siteDomain = domain();

    const response = await app(siteDomain).request("/api/platform/tenants/org-2/domain", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug: "renamed-site" }),
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { orgId: "org-2", slug: "renamed-site" } });
    expect(siteDomain.change).toHaveBeenCalledWith({
      orgId: "org-2",
      actorOrgId: "platform-org",
      slug: "renamed-site",
      actorId: "operator-1",
      actorType: "user",
      via: "platform",
    });
  });

  it("404s an unknown tenant instead of creating a settings row for a typo", async () => {
    directoryEntry = null;
    const siteDomain = domain();

    const read = await app(siteDomain).request("/api/platform/tenants/nope/domain");
    const write = await app(siteDomain).request("/api/platform/tenants/nope/domain", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug: "renamed-site" }),
    });

    expect(read.status).toBe(404);
    expect(write.status).toBe(404);
    expect(siteDomain.read).not.toHaveBeenCalled();
    expect(siteDomain.change).not.toHaveBeenCalled();
  });

  it("404s a soft-deleted tenant", async () => {
    directoryEntry = { orgId: "org-2", slug: "tenant-site", status: "deleted" };
    const siteDomain = domain();

    const response = await app(siteDomain).request("/api/platform/tenants/org-2/domain", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug: "renamed-site" }),
    });

    expect(response.status).toBe(404);
    expect(siteDomain.change).not.toHaveBeenCalled();
  });

  it("refuses an operator without the platform write permission", async () => {
    requirePlatformOperatorMock.mockResolvedValue({
      userId: "operator-1",
      roles: ["platform_operator"],
      permissions: ["releases:platform_read"],
    });
    const siteDomain = domain();

    const response = await app(siteDomain).request("/api/platform/tenants/org-2/domain", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug: "renamed-site" }),
    });

    expect(response.status).toBe(403);
    expect(siteDomain.change).not.toHaveBeenCalled();
  });

  it("refuses a non-operator before parsing the body", async () => {
    requirePlatformOperatorMock.mockResolvedValue(new Response(null, { status: 403 }));
    const siteDomain = domain();

    const response = await app(siteDomain).request("/api/platform/tenants/org-2/domain", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug: "renamed-site" }),
    });

    expect(response.status).toBe(403);
    expect(siteDomain.change).not.toHaveBeenCalled();
  });

  it("answers 400 for a malformed change body", async () => {
    const siteDomain = domain();

    const response = await app(siteDomain).request("/api/platform/tenants/org-2/domain", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug: "" }),
    });

    expect(response.status).toBe(400);
    expect(siteDomain.change).not.toHaveBeenCalled();
  });

  it("answers 503 when the domain service is not wired", async () => {
    const response = await app(undefined).request("/api/platform/tenants/org-2/domain");

    expect(response.status).toBe(503);
  });
});

describe("platform locale settings override", () => {
  beforeEach(() => {
    directoryEntry = { orgId: "org-2", slug: "tenant-site", status: "active" };
    requirePlatformOperatorMock.mockReset();
    requirePlatformOperatorMock.mockResolvedValue({
      userId: "operator-1",
      roles: ["platform_operator"],
      permissions: ["releases:platform_read", "releases:platform_write"],
    });
  });

  it("reads and updates another tenant's locale registry", async () => {
    const locales = localePort();
    const routes = app(undefined, locales);

    const read = await routes.request("/api/platform/tenants/org-2/locales");
    expect(read.status).toBe(200);
    expect(await read.json()).toMatchObject({
      data: {
        locales: ["en-US", "fr-CA"],
        defaultLocale: "en-US",
        missingLocalePolicy: "redirect",
      },
    });
    expect(locales.read).toHaveBeenCalledWith("org-2");

    const update = await routes.request("/api/platform/tenants/org-2/locales", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ locales: ["en-US", "de-DE"], missingLocalePolicy: "not_found" }),
    });
    expect(update.status).toBe(200);
    expect(locales.update).toHaveBeenCalledWith(
      "org-2",
      { locales: ["en-US", "de-DE"], missingLocalePolicy: "not_found" },
      { actorId: "operator-1", actorType: "user", via: "platform" },
    );
  });

  it("previews and migrates the default through the same locale service", async () => {
    const locales = localePort();
    const routes = app(undefined, locales);

    const preview = await routes.request(
      "/api/platform/tenants/org-2/locales/default-locale/preview?defaultLocale=fr-CA",
    );
    expect(preview.status).toBe(200);
    expect(locales.previewDefaultLocale).toHaveBeenCalledWith("org-2", "fr-CA");

    const migrate = await routes.request(
      "/api/platform/tenants/org-2/locales/default-locale/migrate",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ defaultLocale: "fr-CA", digest: "digest" }),
      },
    );
    expect(migrate.status).toBe(200);
    expect(locales.migrateDefaultLocale).toHaveBeenCalledWith("org-2", {
      defaultLocale: "fr-CA",
      digest: "digest",
    });
  });

  it("forwards an initial-set defaultLocale through the same locale update", async () => {
    const locales = localePort();
    const routes = app(undefined, locales);

    const update = await routes.request("/api/platform/tenants/org-2/locales", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        locales: ["fr-CA"],
        defaultLocale: "fr-CA",
        missingLocalePolicy: "not_found",
        slug: "yogastore",
      }),
    });

    expect(update.status).toBe(200);
    expect(locales.update).toHaveBeenCalledWith(
      "org-2",
      {
        locales: ["fr-CA"],
        defaultLocale: "fr-CA",
        missingLocalePolicy: "not_found",
        slug: "yogastore",
      },
      { actorId: "operator-1", actorType: "user", via: "platform" },
    );
  });

  it("requires the platform write permission and refuses an unwired service", async () => {
    requirePlatformOperatorMock.mockResolvedValue({
      userId: "operator-1",
      roles: ["platform_operator"],
      permissions: ["releases:platform_read"],
    });
    const locales = localePort();
    const routes = app(undefined, locales);

    const forbidden = await routes.request("/api/platform/tenants/org-2/locales", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ locales: ["en-US"] }),
    });
    expect(forbidden.status).toBe(403);
    expect(locales.update).not.toHaveBeenCalled();

    const unconfigured = await app(undefined).request("/api/platform/tenants/org-2/locales");
    expect(unconfigured.status).toBe(503);
  });
});
