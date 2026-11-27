import Redis from "ioredis";
import { getRedisCacheConnection } from "../../../shared/redis";
import { jitteredTtlMs } from "../../../shared/ttl";
import type { CatalogManifest, CatalogManifestRemote } from "../ports";
import type { BuildStatus, ManifestStore } from "./manifest-store";

const MANIFEST_PREFIX = "tenant:manifest:";
const BUILD_PREFIX = "tenant:build:";
const BUILD_TTL_SEC = 86_400;

/**
 * A tenant manifest is a cache, not durable state: if the database is the source of truth, an entry
 * nobody has rewritten for a week is stale by default. Before this, the key was written with no
 * expiry at all, so a deleted or renamed manifest was served forever.
 *
 * Seven days, jittered by ±10% at write time so a fleet of processes does not expire every tenant's
 * manifest in the same second.
 */
const MANIFEST_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** The subset of ioredis this store needs, so a test can assert the expiry without a Redis server. */
export type ManifestRedis = {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, secondsToken: "EX", seconds: number): Promise<unknown>;
};

/**
 * `SET ... EX` in one command, never `SET` followed by `EXPIRE`: a crash between the two would leave
 * the key without a TTL again — exactly the bug this replaces.
 */
function manifestTtlSeconds(): number {
  // EX takes whole seconds; the ±10% jitter is far larger than the sub-second rounding.
  return Math.max(1, Math.round(jitteredTtlMs(MANIFEST_TTL_MS) / 1000));
}

export function createRedisManifestStore(
  redis: ManifestRedis = new Redis(getRedisCacheConnection()),
): ManifestStore {
  return {
    async get(orgId) {
      const raw = await redis.get(`${MANIFEST_PREFIX}${orgId}`);
      if (!raw) return null;
      return JSON.parse(raw) as CatalogManifest;
    },
    async set(orgId, manifest) {
      await redis.set(
        `${MANIFEST_PREFIX}${orgId}`,
        JSON.stringify(manifest),
        "EX",
        manifestTtlSeconds(),
      );
    },
    async addComponent(orgId, entry: CatalogManifestRemote) {
      const existing = await redis.get(`${MANIFEST_PREFIX}${orgId}`);
      const manifest: CatalogManifest = existing
        ? (JSON.parse(existing) as CatalogManifest)
        : { platform: { version: "1", hash: "init" }, extensions: [] };
      manifest.private = entry;
      await redis.set(
        `${MANIFEST_PREFIX}${orgId}`,
        JSON.stringify(manifest),
        "EX",
        manifestTtlSeconds(),
      );
    },
    async removeComponent(orgId, _name) {
      const raw = await redis.get(`${MANIFEST_PREFIX}${orgId}`);
      if (!raw) return;
      const manifest = JSON.parse(raw) as CatalogManifest;
      manifest.private = undefined;
      await redis.set(
        `${MANIFEST_PREFIX}${orgId}`,
        JSON.stringify(manifest),
        "EX",
        manifestTtlSeconds(),
      );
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
