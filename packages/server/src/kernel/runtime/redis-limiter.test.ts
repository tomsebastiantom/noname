import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetMetricsForTests } from "./metrics";
import { createTenantRuntimeLimiter, type LimiterRedis } from "./redis-limiter";

const DEFAULTS = {
  maxConcurrentRuns: 1,
  runsPerMinute: 60,
  burst: 60,
  allowedModels: null,
  allowedProviders: null,
};

function failingRedis(): LimiterRedis {
  return { eval: vi.fn(async () => Promise.reject(new Error("redis down"))) };
}

describe("tenant runtime limiter on Redis failure", () => {
  beforeEach(() => resetMetricsForTests());

  it("fails closed with a bounded retry delay instead of allowing or spinning", async () => {
    const limiter = createTenantRuntimeLimiter({
      redis: failingRedis(),
      defaults: DEFAULTS,
      outageBackoffMs: 4_000,
    });
    const result = await limiter.acquire({
      orgId: "org-1",
      channel: "worker",
      scope: "agent_worker",
    });
    expect(result).toEqual({ ok: false, reason: "unavailable", retryAfterMs: 4_000 });
  });

  it("fails closed when the tenant policy cannot be read", async () => {
    const redis: LimiterRedis = { eval: vi.fn(async () => [1, 0, 0]) };
    const limiter = createTenantRuntimeLimiter({
      redis,
      defaults: DEFAULTS,
      settings: {
        get: async () => {
          throw new Error("settings store down");
        },
      },
    });
    const result = await limiter.acquire({ orgId: "org-1", scope: "agent_worker" });
    expect(result).toMatchObject({ ok: false, reason: "unavailable" });
    expect(redis.eval).not.toHaveBeenCalled();
  });

  it("maps a Redis denial reply to the reason and retry-after", async () => {
    const redis: LimiterRedis = { eval: vi.fn(async () => [0, 1_250, 2]) };
    const limiter = createTenantRuntimeLimiter({ redis, defaults: DEFAULTS });
    const result = await limiter.acquire({ orgId: "org-1", scope: "agent_worker" });
    expect(result).toEqual({ ok: false, reason: "concurrency", retryAfterMs: 1_250 });
  });

  it("keys the acquire by org and by agent/channel dimensions with a hash tag", async () => {
    const evalMock = vi.fn(async () => [1, 0, 0]);
    const limiter = createTenantRuntimeLimiter({
      redis: { eval: evalMock },
      defaults: DEFAULTS,
      clock: () => 1_000_000,
    });
    const result = await limiter.acquire({
      orgId: "org-1",
      agentType: "analyst",
      channel: "worker",
      scope: "agent_worker",
      ttlMs: 10_000,
    });
    expect(result.ok).toBe(true);
    const [script, numKeys, ...rest] = evalMock.mock.calls[0] ?? [];
    expect(script).toContain("redis.call('ZADD'");
    expect(numKeys).toBe(4);
    expect(rest.slice(0, 4)).toEqual([
      "noname:rt:{org-1}:rate:org",
      "noname:rt:{org-1}:rate:agent:analyst:channel:worker:provider:*",
      "noname:rt:{org-1}:lease:org",
      "noname:rt:{org-1}:lease:agent:analyst:channel:worker:provider:*",
    ]);
    if (result.ok) {
      await result.lease.release();
      expect(evalMock).toHaveBeenCalledTimes(2);
    }
  });

  it("does not consume a token on the read-only admission check", async () => {
    const evalMock = vi.fn(async () => [1, 0, 0]);
    const limiter = createTenantRuntimeLimiter({ redis: { eval: evalMock }, defaults: DEFAULTS });
    const result = await limiter.checkRate({
      orgId: "org-1",
      agentType: "analyst",
      channel: "worker",
      scope: "agent_enqueue",
    });
    expect(result).toEqual({ ok: true });
    const [, numKeys, ...rest] = evalMock.mock.calls[0] ?? [];
    expect(numKeys).toBe(2);
    // ARGV after the 2 keys: now, ttl, leaseId, commit=0, bucketCount=2, rates/bursts, leaseCount=0
    expect(rest[5]).toBe(0);
    expect(rest[11]).toBe(0);
  });

  it("checks only the rate buckets and reports a rate denial", async () => {
    const redis: LimiterRedis = { eval: vi.fn(async () => [0, 500, 1]) };
    const limiter = createTenantRuntimeLimiter({ redis, defaults: DEFAULTS });
    expect(
      await limiter.checkRate({ orgId: "org-1", channel: "worker", scope: "agent_enqueue" }),
    ).toEqual({ ok: false, reason: "rate", retryAfterMs: 500 });
  });
});
