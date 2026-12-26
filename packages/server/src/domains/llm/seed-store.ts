import { and, eq } from "drizzle-orm";
import type { Database } from "../../drizzle";
import { throwProviderNameConflict } from "./adapters/provider-name-conflict";
import { llmModels, llmProviders, platformPolicy } from "./schema";

/**
 * Postgres store for the LLM catalogue seed (LLM RFC plan v3 §L1).
 *
 * The seed *data* and idempotence live in `packages/seeding/src/profiles/platform/llm-seed.ts`; this
 * module owns only the drizzle reads/writes so the seeding package does not need a direct `drizzle-orm`
 * dependency. It writes providers, manual model ids and the platform policy — never a credential row
 * and never a secret (operator keys are added through the platform UI into Vault).
 */

export interface LlmSeedPolicyWrite {
  defaultModel: { providerId: string; modelId: string };
  defaultCredentialId: null;
  allowedModels: Array<{ providerId: string; modelId: string }>;
  allowedProviders: string[];
  limitDefaults: {
    monthlyTokens?: number;
    runTokens?: number;
    ratePerMinute?: number;
    concurrency?: number;
  };
  hardCaps: {
    monthlyTokens?: number;
    runTokens?: number;
    ratePerMinute?: number;
    concurrency?: number;
  };
  userDefaults: { monthlyTokens?: number; runTokens?: number };
  alertThresholds: { monthlyTokensPercent?: number };
}

export interface LlmSeedStore {
  listPlatformProviders(): Promise<Array<{ id: string; name: string }>>;
  insertProvider(input: {
    id: string;
    name: string;
    kind: "openai_compatible" | "anthropic";
    baseUrl: string;
  }): Promise<void>;
  listModels(providerId: string): Promise<Array<{ modelId: string; displayName: string | null }>>;
  insertModel(input: { providerId: string; modelId: string; displayName: string }): Promise<void>;
  updateModelDisplayName(providerId: string, modelId: string, displayName: string): Promise<void>;
  hasPlatformPolicy(): Promise<boolean>;
  insertPlatformPolicy(write: LlmSeedPolicyWrite): Promise<void>;
}

/** Drizzle-backed seed store; writes only the LLM catalogue tables (no credentials, no secrets). */
export function createPostgresLlmSeedStore(db: Database, now: Date = new Date()): LlmSeedStore {
  return {
    async listPlatformProviders() {
      const rows = await db
        .select({ id: llmProviders.id, name: llmProviders.name })
        .from(llmProviders)
        .where(eq(llmProviders.scope, "platform"));
      return rows;
    },
    async insertProvider(input) {
      try {
        await db.insert(llmProviders).values({
          id: input.id,
          scope: "platform",
          orgId: null,
          name: input.name,
          kind: input.kind,
          baseUrl: input.baseUrl,
          status: "active",
          capabilities: {},
          createdBy: "seed:llm",
          createdAt: now,
          updatedAt: now,
        });
      } catch (cause) {
        throwProviderNameConflict(cause);
      }
    },
    async listModels(providerId) {
      return db
        .select({ modelId: llmModels.modelId, displayName: llmModels.displayName })
        .from(llmModels)
        .where(eq(llmModels.providerId, providerId));
    },
    async insertModel(input) {
      await db.insert(llmModels).values({
        providerId: input.providerId,
        modelId: input.modelId,
        displayName: input.displayName,
        source: "manual",
        available: true,
        metadata: { seeded: true },
        createdAt: now,
        updatedAt: now,
      });
    },
    async updateModelDisplayName(providerId, modelId, displayName) {
      await db
        .update(llmModels)
        .set({ displayName, updatedAt: now })
        .where(and(eq(llmModels.providerId, providerId), eq(llmModels.modelId, modelId)));
    },
    async hasPlatformPolicy() {
      const rows = await db
        .select({ id: platformPolicy.id })
        .from(platformPolicy)
        .where(eq(platformPolicy.id, "default"))
        .limit(1);
      return rows.length > 0;
    },
    async insertPlatformPolicy(write) {
      await db
        .insert(platformPolicy)
        .values({
          id: "default",
          defaultModel: write.defaultModel,
          defaultCredentialId: null,
          allowedModels: write.allowedModels,
          allowedProviders: write.allowedProviders,
          limitDefaults: write.limitDefaults,
          hardCaps: write.hardCaps,
          userDefaults: write.userDefaults,
          alertThresholds: write.alertThresholds,
          updatedBy: "seed:llm",
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing();
    },
  };
}
