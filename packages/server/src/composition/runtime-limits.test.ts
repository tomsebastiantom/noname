import { describe, expect, it, vi } from "vitest";
import { runtimeLimitsFromSelection } from "../domains/agent/run-limits";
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
    credentials: [
      credential({
        id: "cred-p1",
        providerId: "prov-openai",
        limits: { ratePerMinute: 10, concurrency: 3 },
      }),
    ],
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

  it("keeps user and key limiter tiers identical across agent types for the same user/key (only scope narrows)", async () => {
    const llm = llmWith();
    const base = { orgId: "org-1", userId: "user-1", channel: "worker", model: GPT_A } as const;
    const analyst = await llm.selection.resolveRunSelection({ ...base, agentType: "analyst" });
    const siteBuilder = await llm.selection.resolveRunSelection({
      ...base,
      agentType: "site_builder",
    });
    const analystTiers = runtimeLimitsFromSelection(analyst);
    const siteBuilderTiers = runtimeLimitsFromSelection(siteBuilder);

    // Shared keys rate:user:<id> / lease:user:<id> and rate:credential:<key>/lease:credential:<key>
    // are not narrowed by an agent override: analyst 1/1 must not deny site_builder's runs.
    expect(analystTiers.user).toEqual({ ratePerMinute: 2, concurrency: 1 });
    expect(analystTiers.credential).toEqual({ ratePerMinute: 8, concurrency: 3 });
    expect(siteBuilderTiers.user).toEqual(analystTiers.user);
    expect(siteBuilderTiers.credential).toEqual(analystTiers.credential);
    expect(siteBuilderTiers.org).toEqual(analystTiers.org);
    // Only the scope tier carries the agent override.
    expect(analystTiers.scope).toEqual({ ratePerMinute: 4, concurrency: 1 });
    expect(siteBuilderTiers.scope).toEqual({ ratePerMinute: 8, concurrency: 4 });

    // The runtime-limits resolver used by workflow/MCP reports the same shared user tier for both.
    const resolve = createRuntimeLimitsResolver(llm);
    const analystResolved = await resolve({
      orgId: "org-1",
      userId: "user-1",
      agentType: "analyst",
    });
    const siteResolved = await resolve({
      orgId: "org-1",
      userId: "user-1",
      agentType: "site_builder",
    });
    expect(analystResolved.user).toEqual({ ratePerMinute: 2, concurrency: 1 });
    expect(siteResolved.user).toEqual(analystResolved.user);
    expect(analystResolved.scope).toEqual({ ratePerMinute: 4, concurrency: 1 });
    expect(siteResolved.scope).toEqual({ ratePerMinute: 8, concurrency: 4 });
  });

  it("isolates per-key limiter tiers: one key's cap never narrows another key, and agent overrides narrow neither", async () => {
    const llm = llmWith({
      orgPolicy: orgPolicy({
        defaultModel: GPT_A,
        allowPlatformFallback: false,
        limits: { monthlyTokens: 2000, runTokens: 200, ratePerMinute: 8, concurrency: 4 },
        agentTypeOverrides: { analyst: { limits: { ratePerMinute: 1, concurrency: 1 } } },
      }),
      platformPolicy: platformPolicy({
        defaultModel: GPT_A,
        limitDefaults: { monthlyTokens: 10, runTokens: 10, ratePerMinute: 1, concurrency: 1 },
        hardCaps: { monthlyTokens: 10, runTokens: 10, ratePerMinute: 1, concurrency: 1 },
      }),
      credentials: [
        credential({ id: "cred-p1", providerId: "prov-openai", limits: {} }),
        byokCredential({
          id: "cred-a",
          providerId: "prov-openai",
          defaultModel: GPT_A,
          limits: { ratePerMinute: 2, concurrency: 1 },
        }),
        byokCredential({
          id: "cred-b",
          providerId: "prov-openai",
          defaultModel: GPT_A,
          limits: { ratePerMinute: 9, concurrency: 5 },
        }),
      ],
    });
    const base = { orgId: "org-1", userId: "user-1", channel: "worker", model: GPT_A } as const;
    const keyA = await llm.selection.resolveRunSelection({
      ...base,
      agentType: "analyst",
      credentialId: "cred-a",
    });
    const keyB = await llm.selection.resolveRunSelection({
      ...base,
      agentType: "analyst",
      credentialId: "cred-b",
    });
    const tiersA = runtimeLimitsFromSelection(keyA);
    const tiersB = runtimeLimitsFromSelection(keyB);
    // key A (2/1) and key B (9/5) each get their own un-narrowed key tier over the org layers (8/4);
    // the analyst override (1/1) narrows only scope, never another key's shared bucket.
    expect(tiersA.credential).toEqual({ ratePerMinute: 2, concurrency: 1 });
    expect(tiersB.credential).toEqual({ ratePerMinute: 8, concurrency: 4 });
    expect(tiersA.user).toEqual(tiersB.user);
    expect(tiersA.org).toEqual(tiersB.org);
    expect(tiersA.scope).toEqual({ ratePerMinute: 1, concurrency: 1 });
  });
});
