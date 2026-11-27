import { describe, expect, it } from "vitest";
import type { ManifestStore } from "./adapters/manifest-store";
import type { CatalogManifest } from "./ports";
import { createTenantCatalogService } from "./service";

const STORED: CatalogManifest = { platform: { version: "1", hash: "abc123" }, extensions: [] };
const DEFAULT_MANIFEST: CatalogManifest = {
  platform: { version: "1", hash: "init" },
  extensions: [],
};

function store(overrides: Partial<ManifestStore> = {}): ManifestStore {
  return {
    async get() {
      return null;
    },
    async set() {},
    async addComponent() {},
    async removeComponent() {},
    async setBuildStatus() {},
    async getBuildStatus() {
      return null;
    },
    ...overrides,
  };
}

describe("getManifest", () => {
  it("returns the stored manifest", async () => {
    const service = createTenantCatalogService(
      store({
        async get() {
          return STORED;
        },
      }),
    );

    await expect(service.getManifest("org-1")).resolves.toEqual(STORED);
  });

  it("returns the default manifest on a miss", async () => {
    const service = createTenantCatalogService(store());

    await expect(service.getManifest("org-1")).resolves.toEqual(DEFAULT_MANIFEST);
  });

  it("treats a cache outage as a miss instead of failing the request", async () => {
    // The cache connection rejects fast while Redis is down (maxRetriesPerRequest: 1). A tenant
    // manifest is a cache, so that rejection must not turn into a failed storefront request.
    const service = createTenantCatalogService(
      store({
        async get() {
          throw new Error("Reached the max retries per request limit (which is 1)");
        },
      }),
    );

    await expect(service.getManifest("org-1")).resolves.toEqual(DEFAULT_MANIFEST);
  });
});
