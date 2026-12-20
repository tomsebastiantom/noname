import { describe, expect, it } from "vitest";
import {
  DEFAULT_MAX_CONCURRENT_RUNS,
  DEFAULT_RUNS_PER_MINUTE,
  defaultRuntimePolicy,
  enterpriseRuntimeOverridesFromEnv,
  isModelAllowedByPolicy,
  providerOfModelSpec,
  resolveRuntimeLimits,
  resolveRuntimePolicy,
} from "./runtime-policy";

const DEFAULTS = {
  maxConcurrentRuns: 4,
  runsPerMinute: 6,
  burst: 6,
  allowedModels: null,
  allowedProviders: null,
};

describe("tenant runtime policy resolution", () => {
  it("uses the shipped defaults when the tenant has no policy", () => {
    expect(resolveRuntimePolicy({ settings: null, defaults: DEFAULTS })).toEqual({
      maxConcurrentRuns: DEFAULT_MAX_CONCURRENT_RUNS,
      runsPerMinute: DEFAULT_RUNS_PER_MINUTE,
      burst: DEFAULT_RUNS_PER_MINUTE,
      allowedModels: null,
      allowedProviders: null,
    });
  });

  it("lets the org, per-agent and per-channel blocks override field by field", () => {
    const resolved = resolveRuntimePolicy({
      settings: {
        agentRuntimePolicy: {
          maxConcurrentRuns: 8,
          runsPerMinute: 20,
          allowedProviders: ["openai"],
          channels: { worker: { runsPerMinute: 3, burst: 1 } },
        },
        agentPolicies: {
          analyst: { maxConcurrentRuns: 2, allowedModels: ["openai/gpt-4o-mini"] },
        },
      },
      agentType: "analyst",
      channel: "worker",
      defaults: DEFAULTS,
    });
    expect(resolved).toEqual({
      maxConcurrentRuns: 2,
      runsPerMinute: 3,
      burst: 1,
      allowedModels: ["openai/gpt-4o-mini"],
      allowedProviders: ["openai"],
    });
  });

  it("derives burst from a rate only when the layer did not name a burst", () => {
    const resolved = resolveRuntimePolicy({
      settings: { agentRuntimePolicy: { runsPerMinute: 2 } },
      defaults: DEFAULTS,
    });
    expect(resolved.runsPerMinute).toBe(2);
    expect(resolved.burst).toBe(2);
  });

  it("applies the enterprise override last, including its per-agent and per-channel blocks", () => {
    const resolved = resolveRuntimePolicy({
      settings: {
        agentRuntimePolicy: {
          maxConcurrentRuns: 2,
          runsPerMinute: 5,
          channels: { worker: { maxConcurrentRuns: 1 } },
        },
        agentPolicies: { analyst: { maxConcurrentRuns: 1 } },
      },
      agentType: "analyst",
      channel: "worker",
      enterprise: {
        maxConcurrentRuns: 20,
        runsPerMinute: 100,
        agents: { analyst: { maxConcurrentRuns: 10 } },
        channels: { worker: { runsPerMinute: 50 } },
      },
      defaults: DEFAULTS,
    });
    // Enterprise root wins over the tenant org; enterprise agent/channel win over the tenant's
    // agent/channel and over the enterprise root for the fields they name.
    expect(resolved).toMatchObject({
      maxConcurrentRuns: 10,
      runsPerMinute: 50,
      burst: 50,
    });
  });

  it("keeps the org tier free of agent/channel overrides so fairness stays org-wide", () => {
    const limits = resolveRuntimeLimits({
      settings: {
        agentRuntimePolicy: { maxConcurrentRuns: 5, runsPerMinute: 10 },
        agentPolicies: { analyst: { maxConcurrentRuns: 1, runsPerMinute: 2 } },
      },
      agentType: "analyst",
      channel: "worker",
      defaults: DEFAULTS,
    });
    expect(limits.org).toMatchObject({ maxConcurrentRuns: 5, runsPerMinute: 10 });
    expect(limits.scope).toMatchObject({ maxConcurrentRuns: 1, runsPerMinute: 2 });
  });

  it("parses enterprise overrides from env and refuses malformed configuration", () => {
    expect(
      enterpriseRuntimeOverridesFromEnv({
        AGENT_RUNTIME_ENTERPRISE_OVERRIDES: JSON.stringify({
          "org-1": { maxConcurrentRuns: 30, channels: { mcp: { runsPerMinute: 120 } } },
        }),
      }),
    ).toEqual({
      "org-1": { maxConcurrentRuns: 30, channels: { mcp: { runsPerMinute: 120 } } },
    });
    expect(() =>
      enterpriseRuntimeOverridesFromEnv({ AGENT_RUNTIME_ENTERPRISE_OVERRIDES: "not-json" }),
    ).toThrow(/JSON object/);
    expect(() =>
      enterpriseRuntimeOverridesFromEnv({
        AGENT_RUNTIME_ENTERPRISE_OVERRIDES: JSON.stringify({ "org-1": { maxConcurrentRuns: -1 } }),
      }),
    ).toThrow(/does not match/);
  });

  it("reads deployment default knobs and rejects nonsense", () => {
    expect(defaultRuntimePolicy({ AGENT_RUNTIME_MAX_CONCURRENT_RUNS: "9" })).toMatchObject({
      maxConcurrentRuns: 9,
      runsPerMinute: DEFAULT_RUNS_PER_MINUTE,
      burst: DEFAULT_RUNS_PER_MINUTE,
    });
    expect(() => defaultRuntimePolicy({ AGENT_RUNTIME_RUNS_PER_MINUTE: "0" })).toThrow(
      /positive integers/,
    );
  });
});

describe("model/provider policy", () => {
  it("allows everything when no list is configured and enforces providers and models when set", () => {
    expect(isModelAllowedByPolicy({ allowedModels: null, allowedProviders: null }, "x/y")).toBe(
      true,
    );
    expect(
      isModelAllowedByPolicy(
        { allowedModels: ["openai/gpt-4o-mini"], allowedProviders: ["openai"] },
        "OpenAI/GPT-4o-mini",
      ),
    ).toBe(true);
    expect(
      isModelAllowedByPolicy({ allowedModels: null, allowedProviders: ["anthropic"] }, "openai/x"),
    ).toBe(false);
    expect(
      isModelAllowedByPolicy(
        { allowedModels: ["openai/gpt-4o-mini"], allowedProviders: null },
        "openai/other",
      ),
    ).toBe(false);
    // A bare tenant entry uses the gateway's default provider, so it matches the configured spec
    // instead of silently never matching it.
    expect(
      isModelAllowedByPolicy(
        { allowedModels: ["gpt-4o-mini"], allowedProviders: null },
        "openai/gpt-4o-mini",
      ),
    ).toBe(true);
    expect(
      isModelAllowedByPolicy(
        { allowedModels: ["gpt-4o-mini"], allowedProviders: null },
        "openai/other",
      ),
    ).toBe(false);
    // The candidate is normalized too: a bare configured spec matches a provider-qualified list.
    expect(
      isModelAllowedByPolicy(
        { allowedModels: ["openai/gpt-4o-mini"], allowedProviders: null },
        "gpt-4o-mini",
      ),
    ).toBe(true);
    expect(providerOfModelSpec("gpt-4o-mini")).toBe("openai");
  });
});
