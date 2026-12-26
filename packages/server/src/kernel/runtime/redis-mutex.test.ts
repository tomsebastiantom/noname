import { describe, expect, it } from "vitest";
import {
  createRedisMutex,
  REDIS_MUTEX_RELEASE_SCRIPT,
  type RedisMutexConnection,
} from "./redis-mutex";

/**
 * Fake single-node Redis for the mutex: `SET ... PX ttl NX` semantics, and a compare-delete `EVAL`
 * for the release script. It records the exact commands so the atomic NX/PX and token contract is
 * pinned, not inferred.
 */
class FakeRedis implements RedisMutexConnection {
  readonly values = new Map<string, string>();
  readonly setCalls: Array<{ key: string; value: string; args: Array<string | number> }> = [];
  readonly evalCalls: Array<{ script: string; numKeys: number; args: Array<string | number> }> = [];
  setError: Error | null = null;
  evalError: Error | null = null;
  setReply: ((key: string, value: string) => unknown) | null = null;

  async set(key: string, value: string, ...args: Array<string | number>): Promise<unknown> {
    this.setCalls.push({ key, value, args });
    if (this.setError) throw this.setError;
    if (this.setReply) return this.setReply(key, value);
    const ttlIndex = args.indexOf("PX");
    if (ttlIndex === -1 || typeof args[ttlIndex + 1] !== "number") {
      throw new Error("expected PX ttl");
    }
    const nx = args.includes("NX");
    if (nx && this.values.has(key)) return null;
    this.values.set(key, value);
    return "OK";
  }

  async eval(script: string, numKeys: number, ...args: Array<string | number>): Promise<unknown> {
    this.evalCalls.push({ script, numKeys, args });
    if (this.evalError) throw this.evalError;
    // The script is a compare-delete: only the current token holder deletes the key.
    const [key, token] = args;
    if (typeof key !== "string" || typeof token !== "string") return 0;
    if (this.values.get(key) === token) {
      this.values.delete(key);
      return 1;
    }
    return 0;
  }
}

describe("bounded keyed Redis mutex", () => {
  it("acquires with one atomic SET key token PX ttl NX and releases via compare-delete", async () => {
    const redis = new FakeRedis();
    const mutex = createRedisMutex({
      client: redis,
      keyPrefix: "test:lock",
      ttlMs: 2_500,
      waitMs: 0,
      newToken: () => "owner-1",
    });

    const lease = await mutex.acquire("provider-1");
    expect(lease).not.toBeNull();
    expect(lease?.key).toBe("test:lock:provider-1");
    expect(redis.setCalls).toEqual([
      { key: "test:lock:provider-1", value: "owner-1", args: ["PX", 2_500, "NX"] },
    ]);
    expect(redis.values.get("test:lock:provider-1")).toBe("owner-1");

    await expect(lease!.release()).resolves.toBe(true);
    expect(redis.evalCalls).toEqual([
      {
        script: REDIS_MUTEX_RELEASE_SCRIPT,
        numKeys: 1,
        args: ["test:lock:provider-1", "owner-1"],
      },
    ]);
    expect(redis.values.has("test:lock:provider-1")).toBe(false);
    // Releasing twice is safe: the second compare-delete finds no key.
    await expect(lease!.release()).resolves.toBe(false);
  });

  it("never deletes a newer holder's token when an expired lease releases late", async () => {
    const redis = new FakeRedis();
    const mutex = createRedisMutex({
      client: redis,
      waitMs: 0,
      newToken: () => "owner-1",
    });
    const lease = await mutex.acquire("provider-1");
    expect(lease).not.toBeNull();

    // The TTL expired and another replica acquired the key with a fresh token.
    redis.values.set("noname:mutex:provider-1", "owner-2");
    await expect(lease!.release()).resolves.toBe(false);
    expect(redis.values.get("noname:mutex:provider-1")).toBe("owner-2");
  });

  it("retries within the bounded wait window and acquires once the holder releases", async () => {
    const redis = new FakeRedis();
    let attempts = 0;
    redis.setReply = () => {
      attempts += 1;
      return attempts <= 2 ? null : "OK";
    };
    let clock = 0;
    const sleeps: number[] = [];
    const mutex = createRedisMutex({
      client: redis,
      waitMs: 100,
      retryDelayMs: 25,
      now: () => clock,
      sleep: async (ms) => {
        sleeps.push(ms);
        clock += ms;
      },
    });

    const lease = await mutex.acquire("provider-1");
    expect(lease).not.toBeNull();
    expect(redis.setCalls).toHaveLength(3);
    expect(sleeps).toEqual([25, 25]);
  });

  it("returns null when the key stays held past the bounded wait", async () => {
    const redis = new FakeRedis();
    let clock = 0;
    const sleeps: number[] = [];
    const mutex = createRedisMutex({
      client: redis,
      waitMs: 50,
      retryDelayMs: 25,
      now: () => clock,
      sleep: async (ms) => {
        sleeps.push(ms);
        clock += ms;
      },
      newToken: () => "owner-a",
    });
    redis.values.set("noname:mutex:provider-1", "another-owner");

    await expect(mutex.acquire("provider-1")).resolves.toBeNull();
    // Attempts at t=0, 25, 50; the next check has no remaining wait budget.
    expect(redis.setCalls).toHaveLength(3);
    expect(sleeps).toEqual([25, 25]);
    expect(redis.values.get("noname:mutex:provider-1")).toBe("another-owner");
  });

  it("fails closed when Redis errors on acquire or release", async () => {
    const redis = new FakeRedis();
    let token = 0;
    const mutex = createRedisMutex({
      client: redis,
      waitMs: 100,
      retryDelayMs: 25,
      newToken: () => `owner-${++token}`,
      sleep: async () => {
        throw new Error("acquire must not retry a hard Redis failure");
      },
    });
    redis.setError = new Error("redis down");
    await expect(mutex.acquire("provider-1")).resolves.toBeNull();
    expect(redis.setCalls).toHaveLength(1);

    redis.setError = null;
    const lease = await mutex.acquire("provider-1");
    expect(lease).not.toBeNull();
    redis.evalError = new Error("redis down during release");
    await expect(lease!.release()).resolves.toBe(false);
    // The TTL backstop still owns the key; a failed release is reported, not thrown.
    expect(redis.values.has("noname:mutex:provider-1")).toBe(true);
  });

  it("rejects invalid bounds instead of silently disabling the TTL or wait", () => {
    const redis = new FakeRedis();
    expect(() => createRedisMutex({ client: redis, ttlMs: 0 })).toThrow(RangeError);
    expect(() => createRedisMutex({ client: redis, waitMs: -1 })).toThrow(RangeError);
    expect(() => createRedisMutex({ client: redis, retryDelayMs: 0 })).toThrow(RangeError);
  });
});
