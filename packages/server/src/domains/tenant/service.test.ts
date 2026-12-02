import { describe, expect, it } from "vitest";
import type { TenantSettingsService, TenantSettingsView } from "../../kernel/documents/ports";
import type { ClientBundleRef } from "../release/ports";
import type { CatalogBuildStore } from "./adapters/build-store";
import type { TenantManifest } from "./ports";
import { createTenantCatalogService } from "./service";

/** No installs unless a test says otherwise — the manifest projects this, not the settings document. */
const noInstalls = {
  async enabledNames() {
    return [] as string[];
  },
};

const DEFAULT_MANIFEST: TenantManifest = {
  platform: { version: "1", hash: "init" },
  extensions: [],
};

const buildStore: CatalogBuildStore = {
  async setBuildStatus() {},
  async getBuildStatus() {
    return null;
  },
};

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
    extensions: [],
    privateEntry: null,
    publishableKey: null,
    ...overrides,
  };
  return {
    async get() {
      return view;
    },
    async upsert() {
      return { ...view, id: "doc-1" };
    },
    async resolveStoreSlug() {
      return null;
    },
    async findOrgIdByOAuthConnectionId() {
      return null;
    },
  };
}

function bundle(overrides: Partial<ClientBundleRef> = {}): () => Promise<ClientBundleRef> {
  return async () => ({
    releaseId: "r_1",
    url: "tenants/org-1/releases/r_1/remoteEntry.js",
    hash: "sha256:r_1",
    version: "r_1",
    platformVersion: "v7",
    ...overrides,
  });
}

describe("getManifest (composed, never stored)", () => {
  it("returns the default manifest with no settings and no release", async () => {
    const service = createTenantCatalogService({ buildStore, extensionInstalls: noInstalls });

    await expect(service.getManifest("org-1")).resolves.toEqual(DEFAULT_MANIFEST);
  });

  it("reports the enabled installs, not the settings document", async () => {
    const service = createTenantCatalogService({
      buildStore,
      extensionInstalls: {
        async enabledNames() {
          return ["commerce"];
        },
      },
      // A stale settings field must not resurrect an extension that is not installed.
      tenantSettings: settings({ extensions: [] }),
    });

    await expect(service.getManifest("org-1")).resolves.toEqual({
      platform: { version: "1", hash: "init" },
      extensions: ["commerce"],
    });
  });

  it("projects platform and private from the release pointer", async () => {
    const service = createTenantCatalogService({
      buildStore,
      extensionInstalls: {
        async enabledNames() {
          return ["commerce"];
        },
      },
      clientBundle: bundle(),
    });

    await expect(service.getManifest("org-1")).resolves.toEqual({
      platform: { version: "v7", hash: "sha256:r_1" },
      extensions: ["commerce"],
      private: {
        name: "release",
        url: "tenants/org-1/releases/r_1/remoteEntry.js",
        hash: "sha256:r_1",
        version: "r_1",
      },
    });
  });

  it("falls back to the tenant's own built entry when there is no release", async () => {
    const service = createTenantCatalogService({
      buildStore,
      extensionInstalls: noInstalls,
      tenantSettings: settings({
        privateEntry: {
          name: "org-1",
          url: "tenants/org-1/remoteEntry.js",
          hash: "h1",
          version: 1,
        },
      }),
    });

    const manifest = await service.getManifest("org-1");
    expect(manifest.private).toEqual({
      name: "org-1",
      url: "tenants/org-1/remoteEntry.js",
      hash: "h1",
      version: 1,
    });
  });

  it("prefers the release over the tenant's own entry", async () => {
    const service = createTenantCatalogService({
      buildStore,
      extensionInstalls: noInstalls,
      tenantSettings: settings({
        privateEntry: {
          name: "org-1",
          url: "tenants/org-1/remoteEntry.js",
          hash: "h1",
          version: 1,
        },
      }),
      clientBundle: bundle(),
    });

    const manifest = await service.getManifest("org-1");
    expect(manifest.private?.name).toBe("release");
  });

  it("degrades to the default manifest when settings fail", async () => {
    // A settings outage must not fail the storefront boot; the manifest is a view over data that
    // may be briefly unavailable.
    const service = createTenantCatalogService({
      buildStore,
      extensionInstalls: noInstalls,
      tenantSettings: {
        ...settings(),
        async get() {
          throw new Error("settings unavailable");
        },
      },
    });

    await expect(service.getManifest("org-1")).resolves.toEqual(DEFAULT_MANIFEST);
  });
});

describe("removeComponent", () => {
  it("clears privateEntry with an explicit null (a release pointer is untouched)", async () => {
    let written: unknown;
    const service = createTenantCatalogService({
      buildStore,
      extensionInstalls: noInstalls,
      tenantSettings: {
        ...settings({
          privateEntry: {
            name: "org-1",
            url: "tenants/org-1/remoteEntry.js",
            hash: "h1",
            version: 1,
          },
        }),
        async upsert(_orgId, data) {
          written = data;
          return { ...settings().get("org-1") } as never;
        },
      },
    });

    await service.removeComponent("org-1", "org-1");

    expect((written as { privateEntry: unknown }).privateEntry).toBeNull();
  });
});
