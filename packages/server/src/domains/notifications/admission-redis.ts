import IORedis from "ioredis";
import { getRedisConnection } from "../../shared/redis";
import type { Counter } from "./admission";

let client: IORedis | null = null;

/**
 * Lazily created so importing this module in a test does not open a socket. Commands are queued by
 * ioredis while the connection is down (`maxRetriesPerRequest: null`), and `createAdmission`
 * fails open if the command never completes.
 */
function redis(): IORedis {
  if (!client) client = new IORedis(getRedisConnection());
  return client;
}

export const redisCounter: Counter = {
  async increment(key, ttlMs) {
    const connection = redis();
    const value = await connection.incr(key);
    // Setting the TTL only on creation keeps the window fixed: a late increment must not extend it.
    if (value === 1) await connection.pexpire(key, ttlMs);
    return value;
  },
};
