import Redis from "ioredis";
import { getRedisCacheConnection } from "../../../kernel/runtime/redis";
import { jitteredTtlMs } from "../../../platform/utils/ttl";
import type { EvalResultStore } from "../ports";

const PREFIX = "eval:result:";
const TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Redis adapter for `EvalResultStore`.
 *
 * The client is created on first use, not at construction: the composition root builds this store
 * eagerly, and on a process where `RUN_WORKERS` is false no sweep will ever read it. Opening a
 * connection at boot for that case was the other half of the F5 finding.
 */
export function createEvalResultStore(): EvalResultStore {
  let client: Redis | null = null;
  const redis = () => (client ??= new Redis(getRedisCacheConnection()));

  return {
    async get(key) {
      const raw = await redis().get(`${PREFIX}${key}`);
      return raw ? (JSON.parse(raw) as unknown) : null;
    },
    async put(key, value) {
      // Jittered: a fleet that warms the same results in one sweep would otherwise expire them
      // together and re-run every check at once.
      await redis().set(
        `${PREFIX}${key}`,
        JSON.stringify(value),
        "EX",
        Math.round(jitteredTtlMs(TTL_MS) / 1000),
      );
    },
  };
}
