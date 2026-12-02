import IORedis from "ioredis";
import { getRedisCacheConnection } from "./redis";

/** Fixed-window counter used for admission/rate limiting. Structurally identical to the notifications counter. */
export interface RedisCounter {
  /** Increments the counter, setting its TTL on first use. Returns the value after increment. */
  increment(key: string, ttlMs: number): Promise<number>;
}

/**
 * The subset of ioredis this counter needs. Narrowing it keeps the module testable without a Redis
 * server (and without a testcontainer): the tests pass a fake that records the commands.
 */
export interface CounterConnection {
  incr(key: string): Promise<number>;
  pttl(key: string): Promise<number>;
  pexpire(key: string, ttlMs: number): Promise<number>;
}

/**
 * Builds a counter over the given connection factory.
 *
 * A fixed window must not slide, so a normal increment (value > 1 on a key that already has a TTL)
 * leaves the TTL alone. But a key can exist with no TTL at all — written by an older version, by
 * hand, or by a crash between `INCR` and `PEXPIRE` — and such a key would otherwise be permanent,
 * which for a rate limiter is a permanent block. `PTTL` is therefore checked only in that suspicious
 * case, keeping the common path at two round-trips.
 */
export function createRedisCounter(getConnection: () => CounterConnection): RedisCounter {
  return {
    async increment(key, ttlMs) {
      const connection = getConnection();
      const value = await connection.incr(key);
      if (value === 1) {
        await connection.pexpire(key, ttlMs);
      } else if ((await connection.pttl(key)) < 0) {
        // PTTL is -1 for a key without a TTL and -2 for a missing key; both need one set.
        await connection.pexpire(key, ttlMs);
      }
      return value;
    },
  };
}

/** The module's process-wide mutable state, in one named object rather than a loose binding. */
const moduleState: { client: IORedis | null } = { client: null };

/**
 * Lazily created so importing this module in a test does not open a socket. This uses the cache
 * connection (`maxRetriesPerRequest: 1`), so a Redis outage makes `increment` reject within about
 * half a second instead of leaving the caller waiting forever; callers that must not fail closed
 * catch it (see forms submissions).
 */
function redis(): CounterConnection {
  if (!moduleState.client) moduleState.client = new IORedis(getRedisCacheConnection());
  return moduleState.client;
}

export const redisCounter: RedisCounter = createRedisCounter(redis);
