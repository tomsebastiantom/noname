import Redis from "ioredis";
import { getRedisConnection } from "../../../kernel/runtime/redis";
import type { BuildStatus } from "../ports";
import type { CatalogBuildStore } from "./build-store";

const BUILD_PREFIX = "tenant:build:";
/** Transient by nature: a build status nobody polled for a day is not worth keeping. */
const BUILD_TTL_SEC = 86_400;

/**
 * The build-status half of the old manifest store. It stays on the durable connection because a
 * status write and its read are part of the same build, and it keeps its one-day expiry because it
 * is the one thing here that really is a cache.
 */
export type BuildRedis = {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, secondsToken?: "EX", seconds?: number): Promise<unknown>;
};

export function createRedisBuildStore(
  redis: BuildRedis = new Redis(getRedisConnection()) as unknown as BuildRedis,
): CatalogBuildStore {
  return {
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
