import { randomUUID } from "node:crypto";
import {
  createPostgresLlmSeedStore,
  type LlmSeedPolicyWrite,
  type LlmSeedStore,
} from "../../../../server/src/domains/llm";
import { createDatabase } from "../../../../server/src/drizzle";
import { noteSwallowed } from "../../../../server/src/platform/swallowed";

/**
 * LLM seed records (LLM RFC plan v3 §L1; owner decision (a): no env fallback).
 *
 * Seeds the **catalogue**, not keys: platform providers, manual model ids and the platform policy.
 * No credential row and no secret is written — the operator adds the first platform key in the
 * platform UI (which also exercises the key flow), and runtime never reads `.env` provider keys.
 *
 * The seeded values replace the removed code/env defaults (`gpt-4o-mini`, `claude-sonnet-*`,
 * `AGENT_PLANNER_MODEL`, `AGENT_ALLOWED_MODELS`) with data an administrator can edit.
 *
 * Idempotent: providers match by name, models by (provider, model id), and the platform policy row is
 * inserted only when absent so a re-seed never overwrites platform-admin edits. The drizzle store
 * lives in `domains/llm/seed-store.ts` so this package needs no direct `drizzle-orm` dependency.
 */

export interface LlmSeedProvider {
  name: string;
  kind: "openai_compatible" | "anthropic";
  baseUrl: string;
  models: Array<{ modelId: string; displayName: string }>;
}

export const LLM_SEED_PROVIDERS: readonly LlmSeedProvider[] = [
  {
    name: "OpenAI",
    kind: "openai_compatible",
    baseUrl: "https://api.openai.com/v1",
    models: [{ modelId: "gpt-4o-mini", displayName: "GPT-4o mini" }],
  },
  {
    name: "Anthropic",
    kind: "anthropic",
    baseUrl: "https://api.anthropic.com",
    models: [{ modelId: "claude-sonnet-4-20250514", displayName: "Claude Sonnet 4" }],
  },
];

/** The platform policy shape derived from the seeded providers/models. */
export function llmSeedPolicy(input: {
  openAiProviderId: string;
  anthropicProviderId: string;
  openAiModelId: string;
  anthropicModelId: string;
}): LlmSeedPolicyWrite {
  return {
    defaultModel: { providerId: input.openAiProviderId, modelId: input.openAiModelId },
    defaultCredentialId: null,
    allowedModels: [
      { providerId: input.openAiProviderId, modelId: input.openAiModelId },
      { providerId: input.anthropicProviderId, modelId: input.anthropicModelId },
    ],
    allowedProviders: [input.openAiProviderId, input.anthropicProviderId],
    limitDefaults: { monthlyTokens: 500_000, runTokens: 50_000, ratePerMinute: 60, concurrency: 4 },
    hardCaps: { monthlyTokens: 5_000_000, runTokens: 200_000, ratePerMinute: 300, concurrency: 20 },
    userDefaults: { monthlyTokens: 100_000, runTokens: 25_000 },
    alertThresholds: { monthlyTokensPercent: 80 },
  };
}

export interface LlmSeedSummary {
  providers: { created: number; existing: number };
  models: { created: number; existing: number; renamed: number };
  policy: "created" | "existing";
}

/** Seed the LLM catalogue through an injectable store (tests use an in-memory store). */
export async function seedLlmRecords(store: LlmSeedStore): Promise<LlmSeedSummary> {
  const summary: LlmSeedSummary = {
    providers: { created: 0, existing: 0 },
    models: { created: 0, existing: 0, renamed: 0 },
    policy: "existing",
  };
  const byName = new Map<string, string>();
  for (const seedProvider of LLM_SEED_PROVIDERS) {
    const existing = (await store.listPlatformProviders()).find(
      (provider) => provider.name.toLowerCase() === seedProvider.name.toLowerCase(),
    );
    if (existing) {
      summary.providers.existing += 1;
      byName.set(seedProvider.name, existing.id);
      continue;
    }
    const id = randomUUID();
    await store.insertProvider({
      id,
      name: seedProvider.name,
      kind: seedProvider.kind,
      baseUrl: seedProvider.baseUrl,
    });
    summary.providers.created += 1;
    byName.set(seedProvider.name, id);
  }

  for (const seedProvider of LLM_SEED_PROVIDERS) {
    const providerId = byName.get(seedProvider.name);
    if (!providerId) continue;
    const existingModels = await store.listModels(providerId);
    for (const seedModel of seedProvider.models) {
      const existing = existingModels.find((model) => model.modelId === seedModel.modelId);
      if (existing) {
        summary.models.existing += 1;
        if (!existing.displayName) {
          await store.updateModelDisplayName(providerId, seedModel.modelId, seedModel.displayName);
          summary.models.renamed += 1;
        }
        continue;
      }
      await store.insertModel({
        providerId,
        modelId: seedModel.modelId,
        displayName: seedModel.displayName,
      });
      summary.models.created += 1;
    }
  }

  if (await store.hasPlatformPolicy()) {
    summary.policy = "existing";
    return summary;
  }
  const openAiProviderId = byName.get("OpenAI")!;
  const anthropicProviderId = byName.get("Anthropic")!;
  await store.insertPlatformPolicy(
    llmSeedPolicy({
      openAiProviderId,
      anthropicProviderId,
      openAiModelId: LLM_SEED_PROVIDERS[0]!.models[0]!.modelId,
      anthropicModelId: LLM_SEED_PROVIDERS[1]!.models[0]!.modelId,
    }),
  );
  summary.policy = "created";
  return summary;
}

/** Convenience for the seed CLI: connect with DATABASE_URL and seed the catalogue. */
export async function seedLlmRecordsFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): Promise<LlmSeedSummary | null> {
  const url = env.DATABASE_URL?.trim();
  if (!url) return null;
  const db = createDatabase(url);
  try {
    return await seedLlmRecords(createPostgresLlmSeedStore(db));
  } finally {
    const client = (db as unknown as { $client?: { end?: () => Promise<void> } }).$client;
    try {
      await client?.end?.();
    } catch (cause) {
      // Observable pool-close failure; the seed result is already computed.
      noteSwallowed("seeding.llm-seed#pool-close", cause);
    }
  }
}
