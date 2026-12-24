import Redis from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getRedisConnection } from "./redis";
import {
  createTenantRuntimeLimiter,
  type LimiterRedis,
  type ResolvedRuntimeLimits,
  RUNTIME_LIMITER_PREFIX,
  type RuntimeTierLimits,
  type TenantRuntimeLimiter,
} from "./redis-limiter";

/**
 * AR-F1 limiter against the shared Redis. Runs only when REDIS_URL is set (the lane harness sets it
 * from the root .env without printing it). Every key is namespaced under a per-run prefix and is
 * deleted in afterAll; no production/quota keys are touched.
 */
const redisUrl = process.env.REDIS_URL;
const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const prefix = `test:${RUNTIME_LIMITER_PREFIX}:${runId}`;

const HIGH_RATE = { runsPerMinute: 6000 };

interface TestPolicy {
  runsPerMinute?: number;
  maxConcurrentRuns?: number;
  channels?: Record<string, { runsPerMinute?: number; maxConcurrentRuns?: number }>;
}

describe.skipIf(!redisUrl)("shared Redis tenant limiter (integration)", () => {
  let raw: Redis;
  let redis: LimiterRedis;
  let clock = 1_000_000_000_000;

  beforeAll(() => {
    const base = getRedisConnection();
    raw = new Redis({ ...base, maxRetriesPerRequest: 1 });
    redis = {
      eval: (script, numKeys, ...args) => raw.eval(script, numKeys, ...args) as Promise<unknown>,
    };
  });

  afterAll(async () => {
    if (!raw) return;
    const keys = await raw.keys(`${prefix}*`);
    if (keys.length > 0) await raw.del(...keys);
    await raw.quit();
  });

  function limiter(policy: TestPolicy): TenantRuntimeLimiter {
    const base: RuntimeTierLimits = {
      ratePerMinute: policy.runsPerMinute ?? 6000,
      concurrency: policy.maxConcurrentRuns ?? 100,
    };
    return createTenantRuntimeLimiter({
      redis,
      clock: () => clock,
      prefix,
      resolveLimits: async (input): Promise<ResolvedRuntimeLimits> => {
        const override = input.channel ? policy.channels?.[input.channel] : undefined;
        const scope = override
          ? {
              ratePerMinute: override.runsPerMinute ?? base.ratePerMinute,
              concurrency: override.maxConcurrentRuns ?? base.concurrency,
            }
          : base;
        return { org: base, scope };
      },
    });
  }

  it("is all-or-nothing: concurrent acquires beyond the cap are refused, never over-granted", async () => {
    clock += 1_000;
    const limit = limiter({ ...HIGH_RATE, maxConcurrentRuns: 2 });
    const results = await Promise.all(
      Array.from({ length: 8 }, () =>
        limit.acquire({ orgId: "org-atomic", channel: "worker", scope: "test" }),
      ),
    );
    const allowed = results.filter((result) => result.ok);
    expect(allowed).toHaveLength(2);
    for (const result of results) {
      if (!result.ok) expect(result.reason).toBe("concurrency");
    }
    for (const result of allowed) {
      if (result.ok) await result.lease.release();
    }
    const after = await limit.acquire({ orgId: "org-atomic", channel: "worker", scope: "test" });
    expect(after.ok).toBe(true);
    if (after.ok) await after.lease.release();
  });

  it("refills a token bucket at runsPerMinute with the configured burst", async () => {
    clock += 1_000;
    const limit = limiter({ ...HIGH_RATE, runsPerMinute: 2 });
    const acquire = () =>
      limit.acquire({ orgId: "org-rate", channel: "worker", scope: "test" }).then((result) => {
        if (result.ok) void result.lease.release();
        return result;
      });
    expect((await acquire()).ok).toBe(true);
    expect((await acquire()).ok).toBe(true);
    const denied = await acquire();
    expect(denied).toMatchObject({ ok: false, reason: "rate" });
    if (!denied.ok) expect(denied.retryAfterMs).toBeGreaterThan(25_000);
    clock += 30_000;
    expect((await acquire()).ok).toBe(true);
    expect((await acquire()).ok).toBe(false);
  });

  it("expires a crashed worker's lease by TTL and releases idempotently", async () => {
    clock += 1_000;
    const limit = limiter({ ...HIGH_RATE, maxConcurrentRuns: 1 });
    const first = await limit.acquire({
      orgId: "org-ttl",
      channel: "worker",
      scope: "test",
      ttlMs: 1_000,
    });
    expect(first.ok).toBe(true);
    const blocked = await limit.acquire({ orgId: "org-ttl", channel: "worker", scope: "test" });
    expect(blocked).toMatchObject({ ok: false, reason: "concurrency" });
    // No release: the process crashed. Time alone frees the slot.
    clock += 1_500;
    const second = await limit.acquire({
      orgId: "org-ttl",
      channel: "worker",
      scope: "test",
      ttlMs: 1_000,
    });
    expect(second.ok).toBe(true);
    if (first.ok) {
      await first.lease.release();
      await expect(first.lease.release()).resolves.toBeUndefined();
    }
    if (second.ok) await second.lease.release();
  });

  it("renews a live lease and lets it expire again without release", async () => {
    clock += 1_000;
    const limit = limiter({ ...HIGH_RATE, maxConcurrentRuns: 1 });
    const lease = await limit.acquire({
      orgId: "org-renew",
      channel: "worker",
      scope: "test",
      ttlMs: 1_000,
    });
    expect(lease.ok).toBe(true);
    if (!lease.ok) return;
    clock += 600;
    expect(await lease.lease.renew()).toBe(true);
    clock += 600;
    // Past the original expiry, inside the renewed one.
    expect(
      await limit.acquire({ orgId: "org-renew", channel: "worker", scope: "test" }),
    ).toMatchObject({ ok: false, reason: "concurrency" });
    clock += 600;
    expect(
      await limit.acquire({ orgId: "org-renew", channel: "worker", scope: "test" }),
    ).toMatchObject({ ok: true });
  });

  it("nests agent/channel scopes inside the org-wide lease set", async () => {
    clock += 1_000;
    const limit = limiter({
      ...HIGH_RATE,
      maxConcurrentRuns: 2,
      channels: { worker: { maxConcurrentRuns: 1 } },
    });
    const a1 = await limit.acquire({
      orgId: "org-scope",
      agentType: "analyst",
      channel: "worker",
      scope: "test",
    });
    expect(a1.ok).toBe(true);
    const a2 = await limit.acquire({
      orgId: "org-scope",
      agentType: "analyst",
      channel: "worker",
      scope: "test",
    });
    expect(a2).toMatchObject({ ok: false, reason: "concurrency" });
    // Another agent in another channel still has the org's second slot.
    const b = await limit.acquire({
      orgId: "org-scope",
      agentType: "ops",
      channel: "mcp",
      scope: "test",
    });
    expect(b.ok).toBe(true);
    const c = await limit.acquire({
      orgId: "org-scope",
      agentType: "site_builder",
      channel: "mcp",
      scope: "test",
    });
    expect(c).toMatchObject({ ok: false, reason: "concurrency" });
    if (a1.ok) await a1.lease.release();
    if (b.ok) await b.lease.release();
  });

  it("does not consume a token on checkRate", async () => {
    clock += 1_000;
    const limit = limiter({ ...HIGH_RATE, runsPerMinute: 1 });
    expect(await limit.checkRate({ orgId: "org-check", channel: "worker", scope: "test" })).toEqual(
      { ok: true },
    );
    expect(await limit.checkRate({ orgId: "org-check", channel: "worker", scope: "test" })).toEqual(
      { ok: true },
    );
    const acquired = await limit.acquire({
      orgId: "org-check",
      channel: "worker",
      scope: "test",
    });
    expect(acquired.ok).toBe(true);
    if (acquired.ok) await acquired.lease.release();
    expect(
      await limit.checkRate({ orgId: "org-check", channel: "worker", scope: "test" }),
    ).toMatchObject({ ok: false, reason: "rate" });
  });
});
