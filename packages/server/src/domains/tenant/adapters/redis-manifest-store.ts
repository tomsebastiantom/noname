import Redis from "ioredis";
import { getRedisConnection } from "../../../shared/redis";
import type { CatalogManifest, CatalogManifestRemote } from "../ports";
import type { BuildStatus, ManifestStore } from "./manifest-store";

const MANIFEST_PREFIX = "tenant:manifest:";
const BUILD_PREFIX = "tenant:build:";
const BUILD_TTL_SEC = 86_400;

/**
 * The tenant manifest has **no durable source today**: the only writer is the catalog route and nothing
 * rebuilds it from Postgres, so in practice it is durable state, not a cache. Two consequences, both
 * deliberate:
 *
 * - it uses the **queue connection** (the persistent instance), never the evicting cache instance;
 * - it is written **without an expiry**. A TTL would delete the only copy, and reads would silently
 *   fall back to the empty default manifest — losing the private extension entry until someone
 *   re-pushes it.
 *
 * When the manifest gains a durable store (B4's aggregate, or a documents row), it becomes a real
 * cache: move it to `getRedisCacheConnection()` and add `SET ... EX` with a jittered TTL in the same
 * change. Until then, expiry is a data-loss bug, not a cache policy.
 *
 * `tenant:build:<id>` is different — build status is transient by nature, so it keeps its 1-day TTL.
 */
export type ManifestRedis = {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, secondsToken?: "EX", seconds?: number): Promise<unknown>;
};

export function createRedisManifestStore(
  // ioredis's `set` is overloaded per argument shape; the structural seam below is deliberately narrower
  // (one optional-EX signature), so the concrete client is adapted here rather than widening the seam.
  redis: ManifestRedis = new Redis(getRedisConnection()) as unknown as ManifestRedis,
): ManifestStore {
  return {
    async get(orgId) {
      const raw = await redis.get(`${MANIFEST_PREFIX}${orgId}`);
      if (!raw) return null;
      return JSON.parse(raw) as CatalogManifest;
    },
    async set(orgId, manifest) {
      await redis.set(`${MANIFEST_PREFIX}${orgId}`, JSON.stringify(manifest));
    },
    async addComponent(orgId, entry: CatalogManifestRemote) {
      const existing = await redis.get(`${MANIFEST_PREFIX}${orgId}`);
      const manifest: CatalogManifest = existing
        ? (JSON.parse(existing) as CatalogManifest)
        : { platform: { version: "1", hash: "init" }, extensions: [] };
      manifest.private = entry;
      await redis.set(`${MANIFEST_PREFIX}${orgId}`, JSON.stringify(manifest));
    },
    async removeComponent(orgId, _name) {
      const raw = await redis.get(`${MANIFEST_PREFIX}${orgId}`);
      if (!raw) return;
      const manifest = JSON.parse(raw) as CatalogManifest;
      manifest.private = undefined;
      await redis.set(`${MANIFEST_PREFIX}${orgId}`, JSON.stringify(manifest));
    },
    async setBuildStatus(buildId, status, result) {
      const payload: BuildStatus = { status, result };
      await redis.set(`${BUILD_PREFIX}${buildId}`, JSON.stringify(payload), "EX", BUILD_TTL_SEC);
    },
    async getBuildStatus(buildId) {
      const raw = await redis.get(`${BUILD_PREFIX}${buildId}`);
      if (!raw) return null;
      return JSON.parse(raw) as BuildStatus;
    },
  };
}
