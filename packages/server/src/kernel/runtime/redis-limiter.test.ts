import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetMetricsForTests } from "./metrics";
import {
  createTenantRuntimeLimiter,
  type LimiterRedis,
  type ResolvedRuntimeLimits,
  type RuntimeLimitsResolver,
} from "./redis-limiter";

const TIER = { ratePerMinute: 60, concurrency: 1 };
const LIMITS: ResolvedRuntimeLimits = { org: TIER, scope: TIER };
const resolveLimits: RuntimeLimitsResolver = async () => LIMITS;

function failingRedis(): LimiterRedis {
  return { eval: vi.fn(async () => Promise.reject(new Error("redis down"))) };
}

describe("tenant runtime limiter (llm-resolved limits mechanism)", () => {
  beforeEach(() => resetMetricsForTests());

  it("fails closed with a bounded retry delay instead of allowing or spinning", async () => {
    const limiter = createTenantRuntimeLimiter({
      redis: failingRedis(),
      resolveLimits,
      outageBackoffMs: 4_000,
    });
    const result = await limiter.acquire({
      orgId: "org-1",
      channel: "worker",
      scope: "agent_worker",
    });
    expect(result).toEqual({ ok: false, reason: "unavailable", retryAfterMs: 4_000 });
  });

  it("fails closed when the llm policy cannot be read", async () => {
    const redis: LimiterRedis = { eval: vi.fn(async () => [1, 0, 0]) };
    const limiter = createTenantRuntimeLimiter({
      redis,
      resolveLimits: async () => {
        throw new Error("llm policy store down");
      },
    });
    const result = await limiter.acquire({ orgId: "org-1", scope: "agent_worker" });
    expect(result).toMatchObject({ ok: false, reason: "unavailable" });
    expect(redis.eval).not.toHaveBeenCalled();
  });

  it("maps a Redis denial reply to the reason and retry-after", async () => {
    const redis: LimiterRedis = { eval: vi.fn(async () => [0, 1_250, 2]) };
    const limiter = createTenantRuntimeLimiter({ redis, resolveLimits });
    const result = await limiter.acquire({ orgId: "org-1", scope: "agent_worker" });
    expect(result).toEqual({ ok: false, reason: "concurrency", retryAfterMs: 1_250 });
  });

  it("keys the acquire by org, agent/channel, user and credential scopes with a hash tag", async () => {
    const evalMock = vi.fn(async () => [1, 0, 0]);
    const limiter = createTenantRuntimeLimiter({
      redis: { eval: evalMock },
      resolveLimits,
      clock: () => 1_000_000,
    });
    const result = await limiter.acquire({
      orgId: "org-1",
      agentType: "analyst",
      channel: "worker",
      userId: "user-9",
      credentialId: "cred-7",
      scope: "agent_worker",
      ttlMs: 10_000,
      limits: {
        org: TIER,
        scope: TIER,
        user: { ratePerMinute: 20, concurrency: 1 },
        credential: { ratePerMinute: 10, concurrency: 1 },
      },
    });
    expect(result.ok).toBe(true);
    const [script, numKeys, ...rest] = evalMock.mock.calls[0] ?? [];
    expect(script).toContain("redis.call('ZADD'");
    // 4 tiers x (1 rate bucket + 1 lease) = 8 keys.
    expect(numKeys).toBe(8);
    expect(rest.slice(0, 8)).toEqual([
      "noname:rt:{org-1}:rate:org",
      "noname:rt:{org-1}:rate:agent:analyst:channel:worker:provider:*",
      "noname:rt:{org-1}:rate:user:user-9",
      "noname:rt:{org-1}:rate:credential:cred-7",
      "noname:rt:{org-1}:lease:org",
      "noname:rt:{org-1}:lease:agent:analyst:channel:worker:provider:*",
      "noname:rt:{org-1}:lease:user:user-9",
      "noname:rt:{org-1}:lease:credential:cred-7",
    ]);
    if (result.ok) {
      await result.lease.release();
      expect(evalMock).toHaveBeenCalledTimes(2);
    }
  });

  it("emits no Redis state when every tier is uncapped", async () => {
    const evalMock = vi.fn(async () => [1, 0, 0]);
    const limiter = createTenantRuntimeLimiter({
      redis: { eval: evalMock },
      resolveLimits: async () => ({
        org: { ratePerMinute: null, concurrency: null },
        scope: { ratePerMinute: null, concurrency: null },
      }),
    });
    const result = await limiter.acquire({ orgId: "org-1", scope: "agent_worker" });
    expect(result.ok).toBe(true);
    expect(evalMock).toHaveBeenCalledTimes(1);
    const [, numKeys] = evalMock.mock.calls[0] ?? [];
    expect(numKeys).toBe(0);
  });

  it("does not consume a token on the read-only admission check", async () => {
    const evalMock = vi.fn(async () => [1, 0, 0]);
    const limiter = createTenantRuntimeLimiter({ redis: { eval: evalMock }, resolveLimits });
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
    const limiter = createTenantRuntimeLimiter({ redis, resolveLimits });
    expect(
      await limiter.checkRate({ orgId: "org-1", channel: "worker", scope: "agent_enqueue" }),
    ).toEqual({ ok: false, reason: "rate", retryAfterMs: 500 });
  });
});
