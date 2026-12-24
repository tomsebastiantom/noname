import { describe, expect, it, vi } from "vitest";
import { createTenantRuntimeLimiter, type LimiterRedis } from "../../kernel/runtime/redis-limiter";
import {
  LLM_CHANNELS,
  type LlmEffectiveLimits,
  type LlmRunSelection,
  runTokenCeilingOf,
} from "../llm";
import {
  runTreeTokenLimit,
  runtimeLimitsFromSelection,
  UNCAPPED_RUN_TOKEN_LIMIT,
} from "./run-limits";

/**
 * Run-limit mappings (LLM RFC 6.3): org limiter tier = un-narrowed org/platform layers, agent/channel
 * narrowing = scope tier, user/member = user tier; run-tree ceiling = the single shared
 * `min(user.runTokens, credential.runTokens)` rule (review round 1 P1-2 / P2-7).
 */

function limits(overrides: Partial<LlmEffectiveLimits> = {}): LlmEffectiveLimits {
  return {
    monthlyTokens: null,
    runTokens: null,
    ratePerMinute: null,
    concurrency: null,
    ...overrides,
  };
}

function selection(overrides: Partial<LlmRunSelection> = {}): LlmRunSelection {
  return {
    orgId: "org-1",
    userId: "user-1",
    agentType: "analyst",
    channel: LLM_CHANNELS.worker,
    model: { providerId: "prov-openai", modelId: "gpt-a" },
    modelSource: "org",
    funding: "platform",
    path: "platform",
    explicitCredentialId: null,
    defaultCredentialId: "cred-1",
    credentials: [],
    limits: {
      // Agent/channel-narrowed (org + agent/channel layers): concurrency 1 / rate 6.
      org: limits({ runTokens: 500, ratePerMinute: 6, concurrency: 1 }),
      user: limits({ runTokens: 700, ratePerMinute: 4, concurrency: 1 }),
      credential: limits({ runTokens: 900, ratePerMinute: 3, concurrency: 1 }),
    },
    // Un-narrowed org/platform layers: concurrency 4 / rate 8, run 600.
    orgLimits: limits({ runTokens: 600, ratePerMinute: 8, concurrency: 4 }),
    // Un-narrowed shared user/key tiers (org + member/userDefaults / org + key cap, no agent/channel).
    userLimits: limits({ runTokens: 750, ratePerMinute: 5, concurrency: 2 }),
    credentialLimits: limits({ runTokens: 850, ratePerMinute: 7, concurrency: 3 }),
    usage: { org: 0, user: 0, credential: 0 },
    policy: {} as never,
    override: {} as never,
    alert: { notify: false, percentUsed: null, thresholdPercent: null },
    ...overrides,
  };
}

describe("runTreeTokenLimit (one shared min-of-caps rule)", () => {
  it("is min(user.runTokens, credential.runTokens) when both caps exist", () => {
    const limitsWith = selection().limits;
    expect(runTokenCeilingOf(limitsWith)).toBe(700);
    expect(runTreeTokenLimit(limitsWith)).toBe(700);
  });

  it("falls back to whichever cap exists, and maps an uncapped policy to the envelope sentinel", () => {
    const userOnly = selection({
      limits: {
        org: limits(),
        user: limits({ runTokens: 42 }),
        credential: limits(),
      },
      orgLimits: limits(),
    }).limits;
    expect(runTokenCeilingOf(userOnly)).toBe(42);
    const keyOnly = selection({
      limits: {
        org: limits(),
        user: limits(),
        credential: limits({ runTokens: 7 }),
      },
      orgLimits: limits(),
    }).limits;
    expect(runTokenCeilingOf(keyOnly)).toBe(7);
    const uncapped = selection({
      limits: { org: limits(), user: limits(), credential: limits() },
      orgLimits: limits(),
    }).limits;
    expect(runTokenCeilingOf(uncapped)).toBeNull();
    expect(runTreeTokenLimit(uncapped)).toBe(UNCAPPED_RUN_TOKEN_LIMIT);
  });
});

describe("runtimeLimitsFromSelection (only the scope tier is agent/channel-narrowed)", () => {
  it("maps un-narrowed org/user/credential tiers and narrows only scope", () => {
    const tiers = runtimeLimitsFromSelection(selection());
    expect(tiers).toEqual({
      org: { ratePerMinute: 8, concurrency: 4 },
      scope: { ratePerMinute: 6, concurrency: 1 },
      user: { ratePerMinute: 5, concurrency: 2 },
      credential: { ratePerMinute: 7, concurrency: 3 },
    });
  });

  it("omits the user tier when no user acts", () => {
    const tiers = runtimeLimitsFromSelection(selection({ userId: null }));
    expect(tiers).not.toHaveProperty("user");
    expect(tiers.org).toEqual({ ratePerMinute: 8, concurrency: 4 });
    expect(tiers.scope).toEqual({ ratePerMinute: 6, concurrency: 1 });
  });

  it("passes un-narrowed org/user/key lease limits, not the agent override, to the shared keys", async () => {
    const evalMock = vi.fn(async () => [1, 0, 0]);
    const limiter = createTenantRuntimeLimiter({
      redis: { eval: evalMock } as LimiterRedis,
      resolveLimits: async () => runtimeLimitsFromSelection(selection()),
      clock: () => 1_000_000,
    });
    const tiers = runtimeLimitsFromSelection(selection());
    const result = await limiter.acquire({
      orgId: "org-1",
      agentType: "analyst",
      channel: "worker",
      userId: "user-1",
      credentialId: "cred-1",
      scope: "agent_worker",
      limits: tiers,
    });
    expect(result.ok).toBe(true);
    const [script, numKeys, ...rest] = evalMock.mock.calls[0] as unknown as [
      string,
      number,
      ...Array<string | number>,
    ];
    expect(script).toContain("redis.call('ZADD'");
    // 4 tiers × (rate bucket + lease) = 8 keys: org, scope(agent/channel), user, credential.
    expect(numKeys).toBe(8);
    expect(rest.slice(0, 8)).toEqual([
      "noname:rt:{org-1}:rate:org",
      "noname:rt:{org-1}:rate:agent:analyst:channel:worker:provider:*",
      "noname:rt:{org-1}:rate:user:user-1",
      "noname:rt:{org-1}:rate:credential:cred-1",
      "noname:rt:{org-1}:lease:org",
      "noname:rt:{org-1}:lease:agent:analyst:channel:worker:provider:*",
      "noname:rt:{org-1}:lease:user:user-1",
      "noname:rt:{org-1}:lease:credential:cred-1",
    ]);
    // ARGV after the 8 keys: now, ttl, leaseId, commit, bucketCount,
    // (rate, burst) × 4, leaseCount, lease limits × 4.
    const bucketCount = rest[8 + 4] as number;
    expect(bucketCount).toBe(4);
    const bucketPairs = rest.slice(8 + 5, 8 + 5 + 8);
    // Burst = per-minute rate; org/user/key use the un-narrowed shared tiers (8/5/7), scope uses 6.
    expect(bucketPairs.filter((_, index) => index % 2 === 1)).toEqual([8, 6, 5, 7]);
    const leaseCountIndex = 8 + 5 + 8;
    expect(rest[leaseCountIndex]).toBe(4);
    // Lease limits: org 4, scope 1 (agent override), shared user 2, shared key 3.
    expect(rest.slice(leaseCountIndex + 1, leaseCountIndex + 5)).toEqual([4, 1, 2, 3]);
  });
});
