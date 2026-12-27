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
import { createLlmService } from "../service";
import { createPostgresLlmStorage } from "./postgres";
import { createMemoryVault } from "./vault";

const databaseUrl = process.env.DATABASE_URL;

describe.skipIf(!databaseUrl)("LLM Postgres insertProviderSetup (L116 real DB)", () => {
  let db: Database;
  let storage: ReturnType<typeof createPostgresLlmStorage>;
  const T0 = new Date("2026-12-26T10:00:00.000Z");
  const T1 = new Date("2026-12-26T12:00:00.000Z");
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
        { modelId: "gpt-b", displayName: "GPT B", source: "fetched" },
        { modelId: "gpt-a", displayName: "GPT A", source: "fetched" },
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
        models: [
          { modelId: "gpt-dup", source: "fetched" },
          { modelId: "gpt-dup", source: "fetched" },
        ],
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

  it("writes a credential for an existing provider and merges selected fetched/manual rows in one transaction", async () => {
    const providerId = randomUUID();
    const initialCredentialId = randomUUID();
    const credentialId = randomUUID();
    cleanupProviderIds.push(providerId);
    cleanupCredentialIds.push(initialCredentialId, credentialId);
    await storage.insertProviderSetup({
      provider: providerRecord(providerId, `existing-main-${randomUUID()}`),
      credential: credentialRecord(
        initialCredentialId,
        providerId,
        `noname/platform/llm/${initialCredentialId}`,
      ),
      models: [
        { modelId: "gpt-existing", displayName: "Existing", source: "fetched" },
        { modelId: "gpt-manual-existing", displayName: "Manual existing", source: "manual" },
      ],
      at: T0,
    });
    await storage.setModelAvailable(providerId, "gpt-existing", false, T0);

    const setup = await storage.insertCredentialSetup({
      providerId,
      credential: credentialRecord(credentialId, providerId, `noname/platform/llm/${credentialId}`),
      models: [
        { modelId: "gpt-existing", source: "fetched" },
        { modelId: "gpt-manual-existing", source: "fetched" },
        { modelId: "gpt-new-fetched", displayName: "New fetched", source: "fetched" },
        { modelId: "gpt-new-manual", displayName: "New manual", source: "manual" },
      ],
      at: T1,
    });
    expect(setup.credential).toMatchObject({ id: credentialId, providerId });
    expect(setup.models.map((entry) => entry.modelId)).toEqual([
      "gpt-existing",
      "gpt-manual-existing",
      "gpt-new-fetched",
      "gpt-new-manual",
    ]);
    const rows = await storage.listModels({ providerId });
    const byId = new Map(rows.map((row) => [row.modelId, row]));
    // Fetched merge keeps an admin-disabled row disabled and refreshes lastSeenAt.
    expect(byId.get("gpt-existing")).toMatchObject({
      source: "fetched",
      available: false,
      lastSeenAt: T1,
    });
    // A fetched selection never touches an existing manual row.
    expect(byId.get("gpt-manual-existing")).toMatchObject({
      source: "manual",
      displayName: "Manual existing",
      lastSeenAt: null,
      updatedAt: T0,
    });
    expect(byId.get("gpt-new-fetched")).toMatchObject({
      source: "fetched",
      available: true,
      lastSeenAt: T1,
    });
    expect(byId.get("gpt-new-manual")).toMatchObject({
      source: "manual",
      available: true,
      lastSeenAt: null,
    });
    expect((await storage.getCredential(credentialId))?.providerId).toBe(providerId);
  });

  it("rolls the credential back when a model row fails inside the credential setup transaction", async () => {
    const providerId = randomUUID();
    const initialCredentialId = randomUUID();
    const credentialId = randomUUID();
    cleanupProviderIds.push(providerId);
    cleanupCredentialIds.push(initialCredentialId, credentialId);
    await storage.insertProviderSetup({
      provider: providerRecord(providerId, `existing-rollback-${randomUUID()}`),
      credential: credentialRecord(
        initialCredentialId,
        providerId,
        `noname/platform/llm/${initialCredentialId}`,
      ),
      models: [{ modelId: "gpt-existing", source: "fetched" }],
      at: T0,
    });
    await expect(
      storage.insertCredentialSetup({
        providerId,
        credential: credentialRecord(
          credentialId,
          providerId,
          `noname/platform/llm/${credentialId}`,
        ),
        // Duplicate fetched rows make the model merge fail after the credential insert ran.
        models: [
          { modelId: "gpt-dup", source: "fetched" },
          { modelId: "gpt-dup", source: "fetched" },
        ],
        at: T1,
      }),
    ).rejects.toThrow();
    expect(await storage.getCredential(credentialId)).toBeNull();
    const rows = await storage.listModels({ providerId });
    expect(rows.map((entry) => entry.modelId)).toEqual(["gpt-existing"]);
  });

  it("service + real Postgres: a disabled fetched row selected as fetched cannot be default/allowlist, and the SQL merge binds manual/fetched semantics", async () => {
    const providerId = randomUUID();
    const initialCredentialId = randomUUID();
    const credentialId = randomUUID();
    cleanupProviderIds.push(providerId);
    cleanupCredentialIds.push(initialCredentialId, credentialId);
    await storage.insertProviderSetup({
      provider: providerRecord(providerId, `service-setup-${randomUUID()}`),
      credential: credentialRecord(
        initialCredentialId,
        providerId,
        `noname/platform/llm/${initialCredentialId}`,
      ),
      models: [
        { modelId: "gpt-disabled", displayName: "Disabled", source: "fetched" },
        { modelId: "gpt-fetched", displayName: "Fetched", source: "fetched" },
        { modelId: "gpt-manual", displayName: "Manual", source: "manual" },
      ],
      at: T0,
    });
    await storage.setModelAvailable(providerId, "gpt-disabled", false, T0);
    const vault = createMemoryVault();
    const service = createLlmService({
      storage,
      vault,
      endpoint: {
        listModels: async () => {
          throw new Error("the credential setup service proof must not fetch a listing");
        },
        verifyCredential: async () => ({
          credentialVerified: true,
          verificationMethod: "models-endpoint" as const,
        }),
      },
      now: () => T1,
      randomId: () => credentialId,
    });
    const baseCredential = {
      label: "Add key",
      apiKey: "sk-integration-test-key-123456",
      trial: false,
      expiresAt: null,
      limits: {},
      defaultModel: null,
      modelAllowlist: null,
    };

    // The service's merge helper keeps the selected disabled fetched row unavailable, so neither a
    // default nor an allowlist reference to it passes validation. Both fail before Vault/storage.
    for (const credential of [
      { ...baseCredential, defaultModel: { modelId: "gpt-disabled" } },
      { ...baseCredential, modelAllowlist: [{ modelId: "gpt-disabled" }] },
    ]) {
      await expect(
        service.createPlatformCredentialSetup({
          body: {
            providerId,
            credential,
            models: [{ modelId: "gpt-disabled", source: "fetched" }],
            verification: "required",
          },
          actorId: "integration",
        }),
      ).rejects.toMatchObject({ code: "LLM_MODEL_NOT_ALLOWED" });
    }
    expect(await storage.getCredential(credentialId)).toBeNull();
    expect(await vault.get(`noname/platform/llm/${credentialId}`)).toBeNull();
    expect(
      (await storage.listModels({ providerId })).find((row) => row.modelId === "gpt-disabled"),
    ).toMatchObject({ available: false, source: "fetched", updatedAt: T0 });

    // A successful service commit: the service validated this selection with the pure helper, and
    // the read-back rows prove the Postgres SQL applies the same manual/fetched merge rules.
    const setup = await service.createPlatformCredentialSetup({
      body: {
        providerId,
        credential: baseCredential,
        models: [
          { modelId: "gpt-disabled", source: "fetched" },
          { modelId: "gpt-manual", source: "fetched" },
          { modelId: "gpt-fetched", source: "manual" },
          { modelId: "gpt-new-manual", displayName: "New manual", source: "manual" },
          { modelId: "gpt-new-fetched", displayName: "New fetched", source: "fetched" },
        ],
        verification: "required",
      },
      actorId: "integration",
    });
    expect(setup.credential).toMatchObject({ id: credentialId, providerId });
    expect(setup.models.map((entry) => entry.modelId)).toEqual([
      "gpt-disabled",
      "gpt-fetched",
      "gpt-manual",
      "gpt-new-fetched",
      "gpt-new-manual",
    ]);
    const rows = await storage.listModels({ providerId });
    const byId = new Map(rows.map((row) => [row.modelId, row]));
    // Fetched SQL refresh preserves the admin-disabled availability and refreshes lastSeenAt.
    expect(byId.get("gpt-disabled")).toMatchObject({
      source: "fetched",
      available: false,
      lastSeenAt: T1,
    });
    // A fetched selection leaves an existing manual row untouched.
    expect(byId.get("gpt-manual")).toMatchObject({
      source: "manual",
      displayName: "Manual",
      lastSeenAt: null,
      updatedAt: T0,
    });
    // A manual selection is insert-only: the existing fetched row is not flipped or refreshed.
    expect(byId.get("gpt-fetched")).toMatchObject({
      source: "fetched",
      displayName: "Fetched",
      updatedAt: T0,
    });
    expect(byId.get("gpt-new-manual")).toMatchObject({
      source: "manual",
      available: true,
      lastSeenAt: null,
    });
    expect(byId.get("gpt-new-fetched")).toMatchObject({
      source: "fetched",
      available: true,
      lastSeenAt: T1,
    });
    expect(await vault.get(`noname/platform/llm/${credentialId}`)).toEqual({
      apiKey: baseCredential.apiKey,
    });
  });
});
