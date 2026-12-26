import { randomUUID } from "node:crypto";
import Redis from "ioredis";
import { noteSwallowed } from "../../platform/swallowed";
import { getRedisConnection } from "./redis";

/**
 * Bounded keyed Redis mutex (SET NX PX token + compare-delete Lua).
 *
 * This is the repository's first cross-replica mutex primitive. It exists for short critical
 * sections that need a single writer per key across API/worker replicas without holding a database
 * transaction (e.g. the LLM model-refresh terminal replace). The design follows the standard
 * single-instance Redis lock (SET NX PX + Lua compare-delete) used by BullMQ's own schedulers and
 * Redlock's single-node step:
 *
 * - acquisition is one atomic `SET key token PX ttl NX`, so two replicas cannot both acquire;
 * - release is a compare-delete script, so an expired lease can never delete a newer holder's token;
 * - the wait is bounded (a few short retries, then `null`), and the TTL bounds a crashed holder;
 * - a Redis error fails closed (`null`), never falling back to an in-process lock that would not
 *   coordinate replicas. The caller decides how the absence of the lock maps onto a typed retryable
 *   error; this module owns no policy.
 *
 * The connection must be a bounded command connection, not BullMQ's queue connection: the queue
 * connection sets `maxRetriesPerRequest: null`, which would let a lock attempt wait forever during
 * an outage. `createRedisMutexClient` therefore mirrors the runtime limiter's bounded client.
 */

export const REDIS_MUTEX_KEY_PREFIX = "noname:mutex";
export const REDIS_MUTEX_DEFAULT_TTL_MS = 5_000;
export const REDIS_MUTEX_DEFAULT_WAIT_MS = 1_000;
export const REDIS_MUTEX_DEFAULT_RETRY_MS = 25;

/** The subset of ioredis this module needs; tests inject a fake without Redis. */
export interface RedisMutexConnection {
  set(key: string, value: string, ...args: Array<string | number>): Promise<unknown>;
  eval(script: string, numKeys: number, ...args: Array<string | number>): Promise<unknown>;
}

/** Compare-and-delete: only the current token holder may release the key. */
export const REDIS_MUTEX_RELEASE_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
`;

export interface RedisMutexLease {
  key: string;
  token: string;
  /** Release only if this lease still owns the key; false when expired/reclaimed or Redis failed. */
  release(): Promise<boolean>;
}

export interface RedisMutex {
  /**
   * Try to acquire `key`, retrying for at most `waitMs`. Returns `null` when another holder keeps
   * the key past the window or Redis is unavailable; callers surface their own typed retryable error.
   */
  acquire(key: string): Promise<RedisMutexLease | null>;
}

export interface RedisMutexOptions {
  client: RedisMutexConnection;
  keyPrefix?: string;
  ttlMs?: number;
  waitMs?: number;
  retryDelayMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  newToken?: () => string;
}

function positiveMs(name: string, value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive finite number of milliseconds`);
  }
  return value;
}

function sleepFor(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    (timer as { unref?: () => void }).unref?.();
  });
}

export function createRedisMutex(options: RedisMutexOptions): RedisMutex {
  const ttlMs = positiveMs("ttlMs", options.ttlMs ?? REDIS_MUTEX_DEFAULT_TTL_MS);
  const waitMs = options.waitMs ?? REDIS_MUTEX_DEFAULT_WAIT_MS;
  if (!Number.isFinite(waitMs) || waitMs < 0) {
    throw new RangeError("waitMs must be a non-negative finite number of milliseconds");
  }
  const retryDelayMs = positiveMs(
    "retryDelayMs",
    options.retryDelayMs ?? REDIS_MUTEX_DEFAULT_RETRY_MS,
  );
  const keyPrefix = options.keyPrefix ?? REDIS_MUTEX_KEY_PREFIX;
  const now = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? sleepFor;
  const newToken = options.newToken ?? (() => randomUUID());

  return {
    async acquire(key) {
      const fullKey = `${keyPrefix}:${key}`;
      const deadline = now() + waitMs;
      for (;;) {
        const token = newToken();
        try {
          const reply = await options.client.set(fullKey, token, "PX", ttlMs, "NX");
          if (reply === "OK") {
            return {
              key: fullKey,
              token,
              async release() {
                try {
                  const removed = await options.client.eval(
                    REDIS_MUTEX_RELEASE_SCRIPT,
                    1,
                    fullKey,
                    token,
                  );
                  return Number(removed) === 1;
                } catch (cause) {
                  // The TTL is the backstop; a failed release must not turn a completed critical
                  // section into a caller-visible failure. It is counted/logged, never silent.
                  noteSwallowed("redis-mutex.release", cause);
                  return false;
                }
              },
            };
          }
        } catch (cause) {
          // Fail closed: no local fallback, so replicas cannot diverge during a Redis outage.
          noteSwallowed("redis-mutex.acquire", cause);
          return null;
        }
        const remaining = deadline - now();
        if (remaining <= 0) return null;
        await sleep(Math.min(retryDelayMs, remaining));
      }
    },
  };
}

/**
 * Dedicated bounded command client on the queue Redis. The mutex protects queue state, so it must
 * share `REDIS_URL` with BullMQ (never the evictable cache instance). One retry and command/connect
 * timeouts turn a Redis outage into a bounded typed failure instead of an infinite wait.
 */
export function createRedisMutexClient(): RedisMutexConnection {
  const client = new Redis({
    ...getRedisConnection(),
    maxRetriesPerRequest: 1,
    commandTimeout: 5_000,
    connectTimeout: 5_000,
  });
  // ioredis emits an `error` event on failed reconnects; without a listener Node reports it unhandled.
  client.on("error", (cause) => noteSwallowed("redis-mutex.redis", cause));
  return client as unknown as RedisMutexConnection;
}
