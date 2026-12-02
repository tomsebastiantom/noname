import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import type { TenantSettingsService, TenantSettingsView } from "../../../../kernel/documents/ports";
import type { TenantCatalogService } from "../../ports";
import { registerTenantBootstrapRoutes } from "./bootstrap";

function settings(overrides: Partial<TenantSettingsView> = {}): TenantSettingsService {
  const view: TenantSettingsView = {
    id: "doc-1",
    orgId: "org-1",
    slug: "yogastore",
    locales: ["en-US"],
    defaultLocale: "en-US",
    seo: {},
    integrations: {},
    auth: {} as TenantSettingsView["auth"],
    branding: {},
    extensions: ["commerce"],
    privateEntry: null,
    publishableKey: "pk_test_abc",
    ...overrides,
  };
  return {
    async get() {
      return view;
    },
    async upsert() {
      return { ...view, id: "doc-1" };
    },
    async resolveStoreSlug(slug) {
      return slug === "yogastore" ? "org-1" : null;
    },
    async findOrgIdByOAuthConnectionId() {
      return null;
    },
  };
}

function app(service: TenantCatalogService, tenantSettings?: TenantSettingsService) {
  const routes = new Hono();
  registerTenantBootstrapRoutes(routes, { service, tenantSettings });
  return routes;
}

const service = {
  async getManifest() {
    return { platform: { version: "v7", hash: "sha256:r_1" }, extensions: ["commerce"] };
  },
} as unknown as TenantCatalogService;

describe("GET /:id/bootstrap", () => {
  it("returns the composed boot document and the publishable key", async () => {
    const res = await app(service, settings()).request("/yogastore/bootstrap");

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      data: {
        platform: { version: "v7", hash: "sha256:r_1" },
        extensions: ["commerce"],
        publishableKey: "pk_test_abc",
      },
    });
  });

  it("is not cacheable — the key rotates", async () => {
    const res = await app(service, settings()).request("/yogastore/bootstrap");

    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("returns publishableKey: null when no key is issued", async () => {
    const res = await app(service, settings({ publishableKey: null })).request(
      "/yogastore/bootstrap",
    );

    const body = (await res.json()) as { data: { publishableKey: unknown } };
    expect(body.data.publishableKey).toBeNull();
  });

  it("404s for an unknown slug", async () => {
    const res = await app(service, settings()).request("/nope/bootstrap");

    expect(res.status).toBe(404);
  });
});
