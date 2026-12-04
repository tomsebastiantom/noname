import IORedis from "ioredis";
import { getRedisCacheConnection } from "../../kernel/runtime/redis";
import type { Counter } from "./admission";
import type { BreakerStore } from "./breaker";

/** The module's process-wide mutable state, in one named object rather than a loose binding. */
const moduleState: { client: IORedis | null } = { client: null };

/**
 * Lazily created so importing this module in a test does not open a socket. This uses the cache
 * connection (`maxRetriesPerRequest: 1`), so a Redis outage rejects the command within about half a
 * second instead of queueing it forever — `createAdmission` and `createBreaker` already fail open
 * when the command throws, which is what keeps a Redis outage from becoming a communications outage.
 */
function redis(): IORedis {
  if (!moduleState.client) moduleState.client = new IORedis(getRedisCacheConnection());
  return moduleState.client;
}

export const redisCounter: Counter = {
  async increment(key, ttlMs) {
    const connection = redis();
    const value = await connection.incr(key);
    // A fixed window must not slide, so the TTL is set on the first increment and never refreshed.
    // It is also set when the key already exists without any TTL (older version, manual write, a
    // crash between INCR and PEXPIRE): otherwise the window becomes permanent — a permanent block.
    if (value === 1 || (await connection.pttl(key)) < 0) {
      await connection.pexpire(key, ttlMs);
    }
    return value;
  },
};

export const redisBreakerStore: BreakerStore = {
  async increment(key, ttlMs) {
    const connection = redis();
    const value = await connection.incr(key);
    // Same sticky-TTL guard as above: a breaker counter without a TTL would never cool down.
    if (value === 1 || (await connection.pttl(key)) < 0) {
      await connection.pexpire(key, ttlMs);
    }
    return value;
  },
  async read(key) {
    const value = await redis().get(key);
    return value ? Number(value) : 0;
  },
  async clear(key) {
    await redis().del(key);
  },
};
