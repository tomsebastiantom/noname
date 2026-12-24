import { describe, expect, it, vi } from "vitest";
import { createLlmDomain } from "../domains/llm";
import {
  byokCredential,
  createMemoryLlmStorage,
  credential,
  model,
  NOW,
  orgPolicy,
  platformPolicy,
  provider,
  ref,
} from "../domains/llm/testing/fixtures";
import { createRuntimeLimitsResolver, RUNTIME_LIMITS_CACHE_TTL_MS } from "./runtime-limits";

/**
 * Limiter policy resolution over the real `llm` selection (review round 1 P1-2 / P2-6 / P2-7):
 * - the org tier is the un-narrowed org/platform limit; agent/channel overrides narrow `scope`;
 *   user/member limits narrow `user`;
 * - workflow/MCP channel overrides do not narrow the shared org tier;
 * - the active path follows `activeFundingPath` (BYOK without a valid default + fallback allowed =>
 *   platform), so the limiter and run-tree agree with selection;
 * - BYOK orgs are isolated from platform rate/concurrency caps;
 * - repeated resolves are cached for a short TTL.
 */

const GPT_A = ref("prov-openai", "gpt-a");
const OPENAI = provider({ id: "prov-openai", name: "OpenAI" });
const MODELS = [model("prov-openai", "gpt-a"), model("prov-openai", "gpt-b")];

function llmWith(seed: Parameters<typeof createMemoryLlmStorage>[0] = {}) {
  const storage = createMemoryLlmStorage({
    providers: [OPENAI],
    models: MODELS,
    platformPolicy: platformPolicy({
      defaultModel: GPT_A,
      limitDefaults: { monthlyTokens: 1000, runTokens: 100, ratePerMinute: 10, concurrency: 4 },
      hardCaps: { monthlyTokens: 5000, runTokens: 500, ratePerMinute: 20, concurrency: 5 },
    }),
    orgPolicy: orgPolicy({
      limits: { monthlyTokens: 2000, runTokens: 200, ratePerMinute: 8, concurrency: 4 },
      agentTypeOverrides: { analyst: { limits: { ratePerMinute: 4, concurrency: 1 } } },
      channelOverrides: { workflow: { limits: { ratePerMinute: 3, concurrency: 1 } } },
      userDefaults: { ratePerMinute: 2, concurrency: 1 },
    }),
    credentials: [credential({ id: "cred-p1", providerId: "prov-openai", limits: {} })],
    ...seed,
  });
  return createLlmDomain({
    storage,
    vault: {
      get: async () => ({ apiKey: "key" }),
      put: async () => {},
      retire: async () => {},
    },
    now: () => NOW,
  });
}

describe("createRuntimeLimitsResolver (org tier un-narrowed)", () => {
  it("keeps the org tier at org/platform levels and puts agent/channel narrowing in scope", async () => {
    const llm = llmWith();
    const resolve = createRuntimeLimitsResolver(llm);

    const org = await resolve({ orgId: "org-1" });
    expect(org).toMatchObject({
      org: { ratePerMinute: 8, concurrency: 4 },
      scope: { ratePerMinute: 8, concurrency: 4 },
    });

    // Workflow/MCP channel override narrows only the channel scope; the shared org tier is unchanged.
    const workflow = await resolve({ orgId: "org-1", channel: "workflow" });
    expect(workflow).toMatchObject({
      org: { ratePerMinute: 8, concurrency: 4 },
      scope: { ratePerMinute: 3, concurrency: 1 },
    });

    // Agent-type override narrows only the agent scope; the org tier is unchanged (an agent override
    // no longer blocks unrelated runs through rate:org / lease:org).
    const analyst = await resolve({ orgId: "org-1", agentType: "analyst", channel: "worker" });
    expect(analyst).toMatchObject({
      org: { ratePerMinute: 8, concurrency: 4 },
      scope: { ratePerMinute: 4, concurrency: 1 },
    });

    // A named user gets the user/member tier; org/scope stay as above.
    const withUser = await resolve({
      orgId: "org-1",
      channel: "workflow",
      userId: "user-1",
    });
    expect(withUser).toMatchObject({
      org: { ratePerMinute: 8, concurrency: 4 },
      scope: { ratePerMinute: 3, concurrency: 1 },
      user: { ratePerMinute: 2, concurrency: 1 },
    });
  });

  it("picks the platform path for BYOK-without-valid-default when fallback is allowed (no divergence from selection)", async () => {
    // Org has a BYOK credential but no default model anywhere; allowPlatformFallback=true. Selection
    // falls back to the platform default chain, so the limiter's active path must be platform too.
    // Platform hard caps (6/2) differ from the org limits (8/4) to make a BYOK pick observable.
    const llm = llmWith({
      orgPolicy: orgPolicy({
        allowPlatformFallback: true,
        limits: { monthlyTokens: 2000, runTokens: 200, ratePerMinute: 8, concurrency: 4 },
      }),
      platformPolicy: platformPolicy({
        defaultModel: GPT_A,
        limitDefaults: { monthlyTokens: 1000, runTokens: 100, ratePerMinute: 10, concurrency: 2 },
        hardCaps: { monthlyTokens: 5000, runTokens: 500, ratePerMinute: 6, concurrency: 2 },
      }),
      credentials: [
        credential({ id: "cred-p1", providerId: "prov-openai", limits: {} }),
        byokCredential({ id: "cred-byok", providerId: "prov-openai", limits: {} }),
      ],
    });
    const resolve = createRuntimeLimitsResolver(llm);
    const tiers = await resolve({ orgId: "org-1", channel: "worker" });
    expect(tiers.org).toEqual({ ratePerMinute: 6, concurrency: 2 });
    expect(tiers.scope).toEqual({ ratePerMinute: 6, concurrency: 2 });
  });

  it("does not apply platform rate/concurrency caps to a BYOK org", async () => {
    const llm = llmWith({
      orgPolicy: orgPolicy({
        defaultModel: GPT_A,
        allowPlatformFallback: false,
        limits: { monthlyTokens: 2000, runTokens: 200, ratePerMinute: 8, concurrency: 4 },
      }),
      platformPolicy: platformPolicy({
        defaultModel: GPT_A,
        limitDefaults: { monthlyTokens: 10, runTokens: 10, ratePerMinute: 1, concurrency: 1 },
        hardCaps: { monthlyTokens: 10, runTokens: 10, ratePerMinute: 1, concurrency: 1 },
      }),
      credentials: [
        credential({ id: "cred-p1", providerId: "prov-openai", limits: {} }),
        byokCredential({
          id: "cred-byok",
          providerId: "prov-openai",
          defaultModel: GPT_A,
          limits: {},
        }),
      ],
    });
    const resolve = createRuntimeLimitsResolver(llm);
    const tiers = await resolve({ orgId: "org-1", channel: "worker" });
    // BYOK active path: platform hard caps (1/1) must not narrow the tenant-owned path.
    expect(tiers.org).toEqual({ ratePerMinute: 8, concurrency: 4 });
    expect(tiers.scope).toEqual({ ratePerMinute: 8, concurrency: 4 });
  });

  it("caches repeated resolves for the short TTL and expires them", async () => {
    let at = 1_000;
    const resolveActivePathLimits = vi.fn(async () => {
      const tier = { monthlyTokens: null, runTokens: 100, ratePerMinute: 5, concurrency: 2 };
      return { path: "platform" as const, org: tier, scope: tier, user: tier };
    });
    const resolver = createRuntimeLimitsResolver(
      { selection: { resolveActivePathLimits } } as never,
      { now: () => at },
    );
    await resolver({ orgId: "org-1", channel: "worker" });
    await resolver({ orgId: "org-1", channel: "worker" });
    expect(resolveActivePathLimits).toHaveBeenCalledTimes(1);
    await resolver({ orgId: "org-1", channel: "mcp" });
    expect(resolveActivePathLimits).toHaveBeenCalledTimes(2);
    at += RUNTIME_LIMITS_CACHE_TTL_MS + 1;
    await resolver({ orgId: "org-1", channel: "worker" });
    expect(resolveActivePathLimits).toHaveBeenCalledTimes(3);
  });
});
