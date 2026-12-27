import { describe, expect, it, vi } from "vitest";
import { llmCredentials, llmModels, llmProviders } from "../schema";
import { credential, provider, T0 } from "../testing/fixtures";
import { createPostgresLlmStorage } from "./postgres";

/**
 * L116: `insertProviderSetup` must write the provider, its first credential and the selected
 * fetched models inside ONE `db.transaction`. This unit fake proves the transaction wrapper and
 * the exact row payloads; the sibling integration test proves the real rollback.
 */
describe("LLM Postgres insertProviderSetup (L116)", () => {
  const now = new Date("2026-12-26T12:00:00.000Z");
  const providerRow = {
    id: "prov-new",
    scope: "platform",
    orgId: null,
    name: "New platform provider",
    kind: "openai_compatible",
    baseUrl: "https://api.openai.com/v1",
    status: "active",
    capabilities: {},
    createdBy: "operator-1",
    createdAt: T0,
    updatedAt: T0,
  };
  const credentialRow = {
    id: "cred-new",
    providerId: "prov-new",
    scope: "platform",
    orgId: null,
    label: "Primary key",
    vaultPath: "noname/platform/llm/cred-new",
    vaultKey: "apiKey",
    funding: "platform",
    status: "active",
    trial: false,
    expiresAt: null,
    modelAllowlist: null,
    defaultModel: null,
    limits: {},
    governance: {},
    last4: "3456",
    createdBy: "operator-1",
    updatedBy: "operator-1",
    createdAt: T0,
    updatedAt: T0,
  };
  const modelRows = [
    {
      id: "model-new",
      providerId: "prov-new",
      modelId: "gpt-a",
      displayName: "GPT A",
      source: "fetched",
      available: true,
      lastSeenAt: now,
      metadata: {},
      createdAt: now,
      updatedAt: now,
    },
  ];

  function fakeDb() {
    const providerReturning = vi.fn(async () => [providerRow]);
    const credentialReturning = vi.fn(async () => [credentialRow]);
    const modelReturning = vi.fn(async () => modelRows);
    const providerValues = vi.fn(() => ({ returning: providerReturning }));
    const credentialValues = vi.fn(() => ({ returning: credentialReturning }));
    const modelValues = vi.fn(() => ({ returning: modelReturning }));
    const insert = vi.fn((table: unknown) => {
      if (table === llmProviders) return { values: providerValues };
      if (table === llmCredentials) return { values: credentialValues };
      if (table === llmModels) return { values: modelValues };
      throw new Error("unexpected table");
    });
    const tx = { insert };
    const transaction = vi.fn(async (callback: (value: typeof tx) => Promise<unknown>) =>
      callback(tx),
    );
    return {
      db: { transaction } as never,
      transaction,
      insert,
      providerValues,
      credentialValues,
      modelValues,
      providerReturning,
      credentialReturning,
      modelReturning,
    };
  }

  it("writes provider, credential and fetched models inside one db.transaction", async () => {
    const fake = fakeDb();
    const storage = createPostgresLlmStorage(fake.db);
    const setup = await storage.insertProviderSetup({
      provider: provider({
        id: "prov-new",
        name: "New platform provider",
        createdBy: "operator-1",
      }),
      credential: credential({
        id: "cred-new",
        providerId: "prov-new",
        vaultPath: "noname/platform/llm/cred-new",
        createdBy: "operator-1",
        updatedBy: "operator-1",
      }),
      models: [{ modelId: "gpt-a", displayName: "GPT A", source: "fetched" }],
      at: now,
    });

    expect(fake.transaction).toHaveBeenCalledTimes(1);
    expect(fake.insert).toHaveBeenCalledTimes(3);
    expect(fake.insert.mock.calls.map(([table]) => table)).toEqual([
      llmProviders,
      llmCredentials,
      llmModels,
    ]);
    expect(fake.providerValues).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "prov-new",
        scope: "platform",
        orgId: null,
        name: "New platform provider",
        createdBy: "operator-1",
        createdAt: T0,
      }),
    );
    expect(fake.credentialValues).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "cred-new",
        providerId: "prov-new",
        vaultPath: "noname/platform/llm/cred-new",
        funding: "platform",
        createdAt: T0,
      }),
    );
    expect(fake.modelValues).toHaveBeenCalledWith([
      expect.objectContaining({
        providerId: "prov-new",
        modelId: "gpt-a",
        displayName: "GPT A",
        source: "fetched",
        available: true,
        lastSeenAt: now,
        metadata: {},
        createdAt: now,
        updatedAt: now,
      }),
    ]);
    expect(setup).toMatchObject({
      provider: { id: "prov-new" },
      credential: { id: "cred-new" },
      models: [{ modelId: "gpt-a", source: "fetched", available: true }],
    });
  });

  it("propagates a failure from the transaction callback so the database rolls every row back", async () => {
    const fake = fakeDb();
    fake.modelReturning.mockRejectedValueOnce(new Error("injected model insert failure"));
    const storage = createPostgresLlmStorage(fake.db);
    await expect(
      storage.insertProviderSetup({
        provider: provider({ id: "prov-new", name: "New platform provider" }),
        credential: credential({
          id: "cred-new",
          providerId: "prov-new",
          vaultPath: "noname/platform/llm/cred-new",
        }),
        models: [{ modelId: "gpt-a", source: "fetched" }],
        at: now,
      }),
    ).rejects.toThrow("injected model insert failure");
    // The adapter never catches inside the transaction callback: the failure rejects the
    // transaction promise so Postgres rolls back the already-inserted provider/credential rows.
    expect(fake.transaction).toHaveBeenCalledTimes(1);
    expect(fake.insert).toHaveBeenCalledTimes(3);
  });

  it("maps insertProvider 23505 on a provider-name unique index to LLM_PROVIDER_CONFLICT", async () => {
    const record = provider({
      id: "prov-name-race",
      name: "Platform OpenAI",
      createdBy: "operator-1",
    });
    for (const constraint of [
      "llm_providers_platform_name_unique",
      "llm_providers_platform_name_ci_unique",
      "llm_providers_org_name_ci_unique",
    ]) {
      const values = vi.fn(() => {
        throw { cause: { code: "23505", constraint } };
      });
      const insert = vi.fn(() => ({ values }));
      const storage = createPostgresLlmStorage({ insert } as never);
      await expect(storage.insertProvider(record), constraint).rejects.toMatchObject({
        code: "LLM_PROVIDER_CONFLICT",
        httpStatus: 409,
      });
    }
    // A non-name unique violation (e.g. a future provider column) is not mislabeled as a name
    // conflict; the original error propagates unchanged.
    const unrelated = { cause: { code: "23505", constraint: "llm_credentials_vault_path_unique" } };
    const values = vi.fn(() => {
      throw unrelated;
    });
    const insert = vi.fn(() => ({ values }));
    const storage = createPostgresLlmStorage({ insert } as never);
    await expect(storage.insertProvider(record)).rejects.toBe(unrelated);
  });

  it("maps insertProviderSetup 23505 on a provider-name unique index to LLM_PROVIDER_CONFLICT", async () => {
    for (const constraint of [
      "llm_providers_platform_name_unique",
      "llm_providers_org_name_unique",
      "llm_providers_platform_name_ci_unique",
      "llm_providers_org_name_ci_unique",
    ]) {
      const fake = fakeDb();
      fake.providerReturning.mockRejectedValueOnce({
        cause: { code: "23505", constraint },
      });
      const storage = createPostgresLlmStorage(fake.db);
      await expect(
        storage.insertProviderSetup({
          provider: provider({ id: "prov-new", name: "Platform OpenAI" }),
          credential: credential({
            id: "cred-new",
            providerId: "prov-new",
            vaultPath: "noname/platform/llm/cred-new",
          }),
          models: [{ modelId: "gpt-a", source: "fetched" }],
          at: now,
        }),
        constraint,
      ).rejects.toMatchObject({ code: "LLM_PROVIDER_CONFLICT", httpStatus: 409 });
    }
    // A model unique violation inside the same transaction is not a provider-name conflict.
    const fake = fakeDb();
    fake.modelReturning.mockRejectedValueOnce({
      cause: { code: "23505", constraint: "llm_models_provider_model_unique" },
    });
    const storage = createPostgresLlmStorage(fake.db);
    const unrelated = {
      cause: { code: "23505", constraint: "llm_models_provider_model_unique" },
    };
    await expect(
      storage.insertProviderSetup({
        provider: provider({ id: "prov-new", name: "Platform OpenAI" }),
        credential: credential({
          id: "cred-new",
          providerId: "prov-new",
          vaultPath: "noname/platform/llm/cred-new",
        }),
        models: [{ modelId: "gpt-a", source: "fetched" }],
        at: now,
      }),
    ).rejects.toMatchObject(unrelated);
  });

  it("maps updateProvider 23505 on a provider-name unique index to LLM_PROVIDER_CONFLICT", async () => {
    function fakeUpdateDb(error: unknown) {
      const returning = vi.fn(async () => {
        throw error;
      });
      const where = vi.fn(() => ({ returning }));
      const set = vi.fn(() => ({ where }));
      const update = vi.fn(() => ({ set }));
      return { db: { update } as never, update, set, where, returning };
    }

    for (const constraint of [
      "llm_providers_platform_name_unique",
      "llm_providers_platform_name_ci_unique",
      "llm_providers_org_name_ci_unique",
    ]) {
      const fake = fakeUpdateDb({ cause: { code: "23505", constraint } });
      const storage = createPostgresLlmStorage(fake.db);
      await expect(
        storage.updateProvider("prov-new", { name: "PLATFORM OPENAI" }, now),
        constraint,
      ).rejects.toMatchObject({ code: "LLM_PROVIDER_CONFLICT", httpStatus: 409 });
      expect(fake.update).toHaveBeenCalledTimes(1);
    }

    // A non-name unique violation is not mislabeled; the original error propagates unchanged.
    const unrelated = { cause: { code: "23505", constraint: "llm_credentials_vault_path_unique" } };
    const fake = fakeUpdateDb(unrelated);
    const storage = createPostgresLlmStorage(fake.db);
    await expect(storage.updateProvider("prov-new", { name: "x" }, now)).rejects.toBe(unrelated);
  });
});

describe("LLM Postgres insertCredentialSetup (L119)", () => {
  const now = new Date("2026-12-26T12:00:00.000Z");
  const credentialRow = {
    id: "cred-added",
    providerId: "prov-existing",
    scope: "platform",
    orgId: null,
    label: "Added key",
    vaultPath: "noname/platform/llm/cred-added",
    vaultKey: "apiKey",
    funding: "platform",
    status: "active",
    trial: false,
    expiresAt: null,
    modelAllowlist: null,
    defaultModel: null,
    limits: {},
    governance: {},
    last4: "3456",
    createdBy: "operator-1",
    updatedBy: "operator-1",
    createdAt: T0,
    updatedAt: T0,
  };
  const modelRows = [
    {
      id: "model-manual",
      providerId: "prov-existing",
      modelId: "gpt-manual",
      displayName: "Manual",
      source: "manual",
      available: true,
      lastSeenAt: null,
      metadata: {},
      createdAt: now,
      updatedAt: now,
    },
    {
      id: "model-fetched",
      providerId: "prov-existing",
      modelId: "gpt-fetched",
      displayName: "Fetched",
      source: "fetched",
      available: true,
      lastSeenAt: now,
      metadata: {},
      createdAt: now,
      updatedAt: now,
    },
  ];

  function fakeDb() {
    const credentialReturning = vi.fn(async () => [credentialRow]);
    const credentialValues = vi.fn(() => ({ returning: credentialReturning }));
    const conflictUpdate = vi.fn(async () => undefined);
    const conflictNothing = vi.fn(async () => undefined);
    const modelValues = vi.fn(() => ({
      onConflictDoUpdate: conflictUpdate,
      onConflictDoNothing: conflictNothing,
    }));
    const insert = vi.fn((table: unknown) => {
      if (table === llmCredentials) return { values: credentialValues };
      if (table === llmModels) return { values: modelValues };
      throw new Error("unexpected table");
    });
    const orderBy = vi.fn(async () => modelRows);
    const where = vi.fn(() => ({ orderBy }));
    const from = vi.fn(() => ({ where }));
    const select = vi.fn(() => ({ from }));
    const tx = { insert, select };
    const transaction = vi.fn(async (callback: (value: typeof tx) => Promise<unknown>) =>
      callback(tx),
    );
    return {
      db: { transaction } as never,
      transaction,
      insert,
      select,
      credentialValues,
      credentialReturning,
      modelValues,
      conflictUpdate,
      conflictNothing,
    };
  }

  function write() {
    return {
      providerId: "prov-existing",
      credential: credential({
        id: "cred-added",
        providerId: "prov-existing",
        vaultPath: "noname/platform/llm/cred-added",
        label: "Added key",
        createdBy: "operator-1",
        updatedBy: "operator-1",
      }),
      models: [
        { modelId: "gpt-fetched", displayName: "Fetched", source: "fetched" as const },
        { modelId: "gpt-manual", displayName: "Manual", source: "manual" as const },
      ],
      at: now,
    };
  }

  it("writes the credential and merged fetched/manual rows in one transaction without a provider insert", async () => {
    const fake = fakeDb();
    const storage = createPostgresLlmStorage(fake.db);
    const result = await storage.insertCredentialSetup(write());

    expect(fake.transaction).toHaveBeenCalledTimes(1);
    expect(fake.insert.mock.calls.map(([table]) => table)).toEqual([
      llmCredentials,
      llmModels,
      llmModels,
    ]);
    expect(fake.credentialValues).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "cred-added",
        providerId: "prov-existing",
        vaultPath: "noname/platform/llm/cred-added",
        funding: "platform",
      }),
    );
    // Fetched rows are one upsert batch; manual rows are a separate insert-only batch.
    expect(fake.modelValues).toHaveBeenCalledTimes(2);
    const fetchedRows = fake.modelValues.mock.calls[0]?.[0] as unknown as Array<
      Record<string, unknown>
    >;
    const manualRows = fake.modelValues.mock.calls[1]?.[0] as unknown as Array<
      Record<string, unknown>
    >;
    expect(fetchedRows).toEqual([
      expect.objectContaining({
        providerId: "prov-existing",
        modelId: "gpt-fetched",
        displayName: "Fetched",
        source: "fetched",
        available: true,
        lastSeenAt: now,
      }),
    ]);
    expect(manualRows).toEqual([
      expect.objectContaining({
        providerId: "prov-existing",
        modelId: "gpt-manual",
        displayName: "Manual",
        source: "manual",
        available: true,
        lastSeenAt: null,
      }),
    ]);
    // The fetched conflict update is filtered to existing fetched rows and preserves availability;
    // the manual conflict does nothing.
    expect(fake.conflictUpdate).toHaveBeenCalledTimes(1);
    expect(fake.conflictUpdate.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({
        target: expect.anything(),
        set: expect.objectContaining({ lastSeenAt: now, updatedAt: now }),
        setWhere: expect.anything(),
      }),
    );
    expect(fake.conflictNothing).toHaveBeenCalledTimes(1);
    expect(fake.select).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      credential: { id: "cred-added" },
      models: [
        { modelId: "gpt-manual", source: "manual", lastSeenAt: null },
        { modelId: "gpt-fetched", source: "fetched", lastSeenAt: now },
      ],
    });
  });

  it("propagates a model write failure so the credential insert rolls back with it", async () => {
    const fake = fakeDb();
    fake.conflictUpdate.mockRejectedValueOnce(new Error("injected model merge failure"));
    const storage = createPostgresLlmStorage(fake.db);
    await expect(storage.insertCredentialSetup(write())).rejects.toThrow(
      "injected model merge failure",
    );
    // The adapter never catches inside the transaction callback: the failure rejects the
    // transaction promise, so Postgres rolls the already-inserted credential row back.
    expect(fake.transaction).toHaveBeenCalledTimes(1);
    expect(fake.insert.mock.calls.map(([table]) => table)).toEqual([llmCredentials, llmModels]);
  });

  it("writes manual provider setup models with source manual and null lastSeenAt", async () => {
    const modelReturning = vi.fn(async () => []);
    const modelValues = vi.fn(() => ({ returning: modelReturning }));
    const providerRow = provider({ id: "prov-manual", name: "Manual provider" });
    const providerReturning = vi.fn(async () => [providerRow]);
    const credentialReturning = vi.fn(async () => [
      credential({ id: "cred-manual", providerId: "prov-manual", vaultPath: "v" }),
    ]);
    const insert = vi.fn((table: unknown) => {
      if (table === llmProviders)
        return { values: vi.fn(() => ({ returning: providerReturning })) };
      if (table === llmCredentials)
        return { values: vi.fn(() => ({ returning: credentialReturning })) };
      if (table === llmModels) return { values: modelValues };
      throw new Error("unexpected table");
    });
    const tx = { insert };
    const transaction = vi.fn(async (callback: (value: typeof tx) => Promise<unknown>) =>
      callback(tx),
    );
    const storage = createPostgresLlmStorage({ transaction } as never);
    await storage.insertProviderSetup({
      provider: providerRow,
      credential: credential({ id: "cred-manual", providerId: "prov-manual", vaultPath: "v" }),
      models: [
        { modelId: "gpt-manual", displayName: "Manual", source: "manual" },
        { modelId: "gpt-fetched", source: "fetched" },
      ],
      at: now,
    });
    expect(modelValues).toHaveBeenCalledWith([
      expect.objectContaining({
        modelId: "gpt-manual",
        source: "manual",
        available: true,
        lastSeenAt: null,
      }),
      expect.objectContaining({
        modelId: "gpt-fetched",
        source: "fetched",
        available: true,
        lastSeenAt: now,
      }),
    ]);
  });
});
