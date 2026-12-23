import { describe, expect, it } from "vitest";
import type { LlmSeedStore } from "../../../../server/src/domains/llm/seed-store";
import { LLM_SEED_PROVIDERS, type llmSeedPolicy, seedLlmRecords } from "./llm-seed";

/**
 * LLM seed records (plan v3 §L1): providers + manual model ids + the platform policy, never a key.
 * Idempotent re-runs reuse providers by name, models by (provider, model id) and never overwrite an
 * existing platform policy (a platform admin's edits survive a re-seed).
 */

function memoryStore() {
  const providers: Array<{ id: string; name: string }> = [];
  const models: Array<{ providerId: string; modelId: string; displayName: string | null }> = [];
  let policy: ReturnType<typeof llmSeedPolicy> | null = null;
  const calls = { providerInserts: 0, modelInserts: 0, policyInserts: 0, renames: 0 };
  const store: LlmSeedStore = {
    async listPlatformProviders() {
      return providers.map((entry) => ({ ...entry }));
    },
    async insertProvider(input) {
      calls.providerInserts += 1;
      providers.push({ id: input.id, name: input.name });
    },
    async listModels(providerId) {
      return models
        .filter((entry) => entry.providerId === providerId)
        .map((entry) => ({ modelId: entry.modelId, displayName: entry.displayName }));
    },
    async insertModel(input) {
      calls.modelInserts += 1;
      models.push({ ...input });
    },
    async updateModelDisplayName(providerId, modelId, displayName) {
      calls.renames += 1;
      const found = models.find(
        (entry) => entry.providerId === providerId && entry.modelId === modelId,
      );
      if (found) found.displayName = displayName;
    },
    async hasPlatformPolicy() {
      return policy !== null;
    },
    async insertPlatformPolicy(write) {
      calls.policyInserts += 1;
      policy = write;
    },
  };
  return { store, providers, models, calls, policy: () => policy };
}

describe("LLM seed records", () => {
  it("seeds no key material — providers, models and policy only", () => {
    const serialized = JSON.stringify(LLM_SEED_PROVIDERS);
    expect(serialized).not.toMatch(/apiKey|sk-|token|secret/i);
    for (const provider of LLM_SEED_PROVIDERS) {
      expect(provider.models.length).toBeGreaterThan(0);
    }
    expect(LLM_SEED_PROVIDERS.map((entry) => entry.kind)).toContain("openai_compatible");
    expect(LLM_SEED_PROVIDERS.map((entry) => entry.kind)).toContain("anthropic");
  });

  it("creates the catalogue and a platform policy that replaces the removed code/env defaults", async () => {
    const { store, providers, models, calls, policy } = memoryStore();
    const summary = await seedLlmRecords(store);
    expect(summary).toEqual({
      providers: { created: 2, existing: 0 },
      models: { created: 2, existing: 0, renamed: 0 },
      policy: "created",
    });
    expect(providers.map((entry) => entry.name).sort()).toEqual(["Anthropic", "OpenAI"]);
    expect(models.map((entry) => entry.modelId).sort()).toEqual([
      "claude-sonnet-4-20250514",
      "gpt-4o-mini",
    ]);
    const written = policy();
    expect(written).not.toBeNull();
    const openAi = providers.find((entry) => entry.name === "OpenAI")!;
    const anthropic = providers.find((entry) => entry.name === "Anthropic")!;
    expect(written!.defaultModel).toEqual({ providerId: openAi.id, modelId: "gpt-4o-mini" });
    expect(written!.allowedModels).toEqual([
      { providerId: openAi.id, modelId: "gpt-4o-mini" },
      { providerId: anthropic.id, modelId: "claude-sonnet-4-20250514" },
    ]);
    expect(written!.allowedProviders).toEqual([openAi.id, anthropic.id]);
    expect(written!.hardCaps.monthlyTokens).toBeGreaterThan(
      written!.limitDefaults.monthlyTokens ?? 0,
    );
    expect(written!.alertThresholds).toEqual({ monthlyTokensPercent: 80 });
    expect(calls).toEqual({ providerInserts: 2, modelInserts: 2, policyInserts: 1, renames: 0 });
  });

  it("is idempotent on a re-run and never overwrites an existing policy", async () => {
    const { store, calls, policy } = memoryStore();
    await seedLlmRecords(store);
    const firstPolicy = policy();
    const second = await seedLlmRecords(store);
    expect(second).toEqual({
      providers: { created: 0, existing: 2 },
      models: { created: 0, existing: 2, renamed: 0 },
      policy: "existing",
    });
    expect(calls).toEqual({ providerInserts: 2, modelInserts: 2, policyInserts: 1, renames: 0 });
    expect(policy()).toBe(firstPolicy);
  });

  it("reuses a provider matched by name and backfills a missing model display name", async () => {
    const { store, providers, models, calls } = memoryStore();
    providers.push({ id: "existing-openai", name: "openai" });
    models.push({ providerId: "existing-openai", modelId: "gpt-4o-mini", displayName: null });
    const summary = await seedLlmRecords(store);
    expect(summary.providers).toEqual({ created: 1, existing: 1 });
    expect(summary.models).toEqual({ created: 1, existing: 1, renamed: 1 });
    expect(calls.renames).toBe(1);
    const renamed = models.find(
      (entry) => entry.providerId === "existing-openai" && entry.modelId === "gpt-4o-mini",
    );
    expect(renamed?.displayName).toBe("GPT-4o mini");
    // The policy's default references the reused provider id, not a fresh one.
    expect((await store.listPlatformProviders()).find((entry) => entry.name === "openai")?.id).toBe(
      "existing-openai",
    );
  });
});
