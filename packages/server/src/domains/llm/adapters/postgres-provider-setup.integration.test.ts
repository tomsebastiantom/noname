/**
 * L116 real-Postgres proof for `insertProviderSetup`.
 *
 * Skipped unless `DATABASE_URL` points at a migrated database:
 *
 *   DATABASE_URL=postgres://... pnpm vitest run packages/server/src/domains/llm/adapters/postgres-provider-setup.integration.test.ts
 *
 * The unit test pins the single `db.transaction` wrapper; this proof executes the actual rows
 * against Postgres and shows a model-row failure rolls back the provider and credential too.
 */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase, type Database } from "../../../drizzle";
import type { LlmCredentialRecord, LlmProviderRecord } from "../entity";
import { llmCredentials, llmModels, llmProviders } from "../schema";
import { createPostgresLlmStorage } from "./postgres";

const databaseUrl = process.env.DATABASE_URL;

describe.skipIf(!databaseUrl)("LLM Postgres insertProviderSetup (L116 real DB)", () => {
  let db: Database;
  let storage: ReturnType<typeof createPostgresLlmStorage>;
  const T0 = new Date("2026-12-26T10:00:00.000Z");
  const cleanupProviderIds: string[] = [];
  const cleanupCredentialIds: string[] = [];

  function providerRecord(id: string, name: string): LlmProviderRecord {
    return {
      id,
      scope: "platform",
      orgId: null,
      name,
      kind: "openai_compatible",
      baseUrl: "https://api.openai.com/v1",
      status: "active",
      capabilities: {},
      createdBy: "integration",
      createdAt: T0,
      updatedAt: T0,
    };
  }

  function credentialRecord(
    id: string,
    providerId: string,
    vaultPath: string,
  ): LlmCredentialRecord {
    return {
      id,
      providerId,
      scope: "platform",
      orgId: null,
      label: "Integration key",
      vaultPath,
      vaultKey: "apiKey",
      funding: "platform",
      status: "active",
      trial: false,
      expiresAt: null,
      modelAllowlist: null,
      defaultModel: null,
      limits: {},
      governance: {},
      last4: "1234",
      createdBy: "integration",
      updatedBy: "integration",
      createdAt: T0,
      updatedAt: T0,
    };
  }

  beforeAll(() => {
    db = createDatabase(databaseUrl as string);
    storage = createPostgresLlmStorage(db);
  });

  afterAll(async () => {
    for (const credentialId of cleanupCredentialIds) {
      await db.delete(llmCredentials).where(eq(llmCredentials.id, credentialId));
    }
    for (const providerId of cleanupProviderIds) {
      await db.delete(llmProviders).where(eq(llmProviders.id, providerId));
    }
    await db.$client.end({ timeout: 5 });
  });

  it("commits provider, credential and fetched model rows in one transaction", async () => {
    const providerId = randomUUID();
    const credentialId = randomUUID();
    cleanupProviderIds.push(providerId);
    cleanupCredentialIds.push(credentialId);
    const setup = await storage.insertProviderSetup({
      provider: providerRecord(providerId, `setup-main-${randomUUID()}`),
      credential: credentialRecord(credentialId, providerId, `noname/platform/llm/${credentialId}`),
      models: [
        { modelId: "gpt-b", displayName: "GPT B" },
        { modelId: "gpt-a", displayName: "GPT A" },
      ],
      at: T0,
    });
    expect(setup.provider.id).toBe(providerId);
    expect(setup.credential.id).toBe(credentialId);
    expect(setup.models.map((entry) => entry.modelId)).toEqual(["gpt-a", "gpt-b"]);
    expect(setup.models).toEqual([
      expect.objectContaining({
        providerId,
        modelId: "gpt-a",
        displayName: "GPT A",
        source: "fetched",
        available: true,
        lastSeenAt: T0,
      }),
      expect.objectContaining({
        providerId,
        modelId: "gpt-b",
        displayName: "GPT B",
        source: "fetched",
        available: true,
        lastSeenAt: T0,
      }),
    ]);
    expect(await storage.getProvider(providerId)).toMatchObject({
      id: providerId,
      baseUrl: "https://api.openai.com/v1",
    });
    expect(await storage.getCredential(credentialId)).toMatchObject({
      id: credentialId,
      providerId,
      vaultPath: `noname/platform/llm/${credentialId}`,
    });
    expect(await storage.listModels({ providerId })).toHaveLength(2);
  });

  it("rolls back the provider and credential when a model row fails inside the transaction", async () => {
    const providerId = randomUUID();
    const credentialId = randomUUID();
    await expect(
      storage.insertProviderSetup({
        provider: providerRecord(providerId, `setup-rollback-${randomUUID()}`),
        credential: credentialRecord(
          credentialId,
          providerId,
          `noname/platform/llm/${credentialId}`,
        ),
        // Duplicate (provider_id, model_id) makes the third insert fail after the provider and
        // credential inserts have already run inside the transaction.
        models: [{ modelId: "gpt-dup" }, { modelId: "gpt-dup" }],
        at: T0,
      }),
    ).rejects.toThrow();
    const providerRows = await db
      .select()
      .from(llmProviders)
      .where(eq(llmProviders.id, providerId));
    const credentialRows = await db
      .select()
      .from(llmCredentials)
      .where(eq(llmCredentials.id, credentialId));
    const modelRows = await db.select().from(llmModels).where(eq(llmModels.providerId, providerId));
    expect(providerRows).toEqual([]);
    expect(credentialRows).toEqual([]);
    expect(modelRows).toEqual([]);
  });
});
