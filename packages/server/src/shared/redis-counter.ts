import IORedis from "ioredis";
import { getRedisConnection } from "./redis";

/** Fixed-window counter used for admission/rate limiting. Structurally identical to the notifications counter. */
export interface RedisCounter {
  /** Increments the counter, setting its TTL on first use. Returns the value after increment. */
  increment(key: string, ttlMs: number): Promise<number>;
}

let client: IORedis | null = null;

/**
 * Lazily created so importing this module in a test does not open a socket. Commands are queued by ioredis while the
 * connection is down; callers that must not fail closed should catch and allow (see forms submissions).
 */
function redis(): IORedis {
  if (!client) client = new IORedis(getRedisConnection());
  return client;
}

export const redisCounter: RedisCounter = {
  async increment(key, ttlMs) {
    const connection = redis();
    const value = await connection.incr(key);
    // Set the TTL only on creation: a late increment must not extend the window.
    if (value === 1) await connection.pexpire(key, ttlMs);
    return value;
  },
};
