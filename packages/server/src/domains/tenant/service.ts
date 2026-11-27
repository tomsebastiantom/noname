import { randomUUID } from "node:crypto";
import { injectTraceCarrier } from "../../shared/bullmq-trace";
import type { ManifestStore } from "./adapters/manifest-store";
import type { CatalogManifest, TenantCatalogService } from "./ports";
import { getCatalogBuildQueue } from "./queue";

export function createTenantCatalogService(manifestStore: ManifestStore): TenantCatalogService {
  return {
    async getManifest(orgId): Promise<CatalogManifest> {
      // The manifest is a cache, so a Redis outage must not become a tenant outage. The cache
      // connection rejects fast (see shared/redis.ts) instead of queueing; catching that here turns
      // a failed read into the same default a miss produces, which is what keeps the storefront up
      // while Redis is briefly unavailable.
      let existing: CatalogManifest | null = null;
      try {
        existing = await manifestStore.get(orgId);
      } catch {
        existing = null;
      }
      if (existing) return existing;

      return {
        platform: { version: "1", hash: "init" },
        extensions: [],
      };
    },

    async setManifest(orgId, manifest) {
      await manifestStore.set(orgId, manifest);
    },

    async publishComponent(orgId, name, source) {
      const buildId = randomUUID();

      await manifestStore.setBuildStatus(buildId, "pending");

      const queue = getCatalogBuildQueue();
      await queue.add(
        `build-${orgId}-${name}`,
        {
          buildId,
          orgId,
          name,
          source,
          ...injectTraceCarrier(),
        },
        {
          attempts: 3,
          backoff: { type: "exponential", delay: 5000 },
        },
      );

      return { buildId };
    },

    async getBuildStatus(_orgId, buildId) {
      return manifestStore.getBuildStatus(buildId);
    },

    async removeComponent(orgId, _name) {
      await manifestStore.removeComponent(orgId, _name);
    },
  };
}
