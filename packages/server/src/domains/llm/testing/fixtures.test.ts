import { describe, expect, it } from "vitest";
import { createMemoryLlmStorage, credential, model, provider, T0 } from "./fixtures";

describe("memory LLM storage insertProviderSetup (L116)", () => {
  it("commits provider, credential and fetched model rows together", async () => {
    const storage = createMemoryLlmStorage();
    const setup = await storage.insertProviderSetup({
      provider: provider({ id: "prov-setup", name: "Setup provider" }),
      credential: credential({
        id: "cred-setup",
        providerId: "prov-setup",
        vaultPath: "noname/platform/llm/cred-setup",
      }),
      models: [
        { modelId: "gpt-b", displayName: "GPT B", source: "fetched" as const },
        { modelId: "gpt-a", source: "fetched" as const },
      ],
      at: T0,
    });
    expect(setup.provider.id).toBe("prov-setup");
    expect(setup.credential.id).toBe("cred-setup");
    expect(setup.models.map((entry) => entry.modelId).sort()).toEqual(["gpt-a", "gpt-b"]);
    expect(setup.models[0]).toMatchObject({
      source: "fetched",
      available: true,
      lastSeenAt: T0,
      metadata: {},
      createdAt: T0,
      updatedAt: T0,
    });
    expect(storage.state.providers.has("prov-setup")).toBe(true);
    expect(storage.state.credentials.has("cred-setup")).toBe(true);
    expect(storage.state.models.size).toBe(2);
    expect(storage.state.models.get("prov-setup\u0000gpt-a")).toMatchObject({
      providerId: "prov-setup",
      available: true,
      source: "fetched",
    });
  });

  it("commits nothing when a model row conflicts, mirroring the Postgres transaction rollback", async () => {
    const storage = createMemoryLlmStorage();
    await expect(
      storage.insertProviderSetup({
        provider: provider({ id: "prov-atomic", name: "Atomic provider" }),
        credential: credential({
          id: "cred-atomic",
          providerId: "prov-atomic",
          vaultPath: "noname/platform/llm/cred-atomic",
        }),
        models: [
          { modelId: "gpt-a", source: "fetched" as const },
          { modelId: "gpt-a", source: "fetched" as const },
        ],
        at: T0,
      }),
    ).rejects.toMatchObject({ code: "LLM_MODEL_NOT_ALLOWED" });
    expect(storage.state.providers.has("prov-atomic")).toBe(false);
    expect(storage.state.credentials.has("cred-atomic")).toBe(false);
    expect(storage.state.models.size).toBe(0);
  });

  it("commits nothing when the provider row already exists", async () => {
    const existing = provider({ id: "prov-existing", name: "Existing provider" });
    const storage = createMemoryLlmStorage({ providers: [existing] });
    await expect(
      storage.insertProviderSetup({
        provider: provider({ id: "prov-existing", name: "Existing provider" }),
        credential: credential({
          id: "cred-new",
          providerId: "prov-existing",
          vaultPath: "noname/platform/llm/cred-new",
        }),
        models: [{ modelId: "gpt-a", source: "fetched" }],
        at: T0,
      }),
    ).rejects.toMatchObject({ code: "LLM_PROVIDER_CONFLICT" });
    expect(storage.state.providers.size).toBe(1);
    expect(storage.state.providers.get("prov-existing")?.name).toBe("Existing provider");
    expect(storage.state.credentials.has("cred-new")).toBe(false);
    expect(storage.state.models.size).toBe(0);
  });

  it("mirrors case-insensitive provider-name uniqueness on insert, update and setup", async () => {
    const existing = provider({ id: "prov-existing", name: "Platform OpenAI" });
    const storage = createMemoryLlmStorage({
      providers: [existing, provider({ id: "prov-other", name: "Other provider" })],
    });
    await expect(
      storage.insertProvider(
        provider({ id: "prov-dup", name: "platform openai", createdBy: "operator-1" }),
      ),
    ).rejects.toMatchObject({ code: "LLM_PROVIDER_CONFLICT" });
    expect(storage.state.providers.has("prov-dup")).toBe(false);

    await expect(
      storage.updateProvider("prov-other", { name: "PLATFORM OPENAI" }, T0),
    ).rejects.toMatchObject({ code: "LLM_PROVIDER_CONFLICT" });
    expect(storage.state.providers.get("prov-other")?.name).toBe("Other provider");

    await expect(
      storage.insertProviderSetup({
        provider: provider({ id: "prov-setup-ci", name: "platform openai" }),
        credential: credential({
          id: "cred-setup-ci",
          providerId: "prov-setup-ci",
          vaultPath: "noname/platform/llm/cred-setup-ci",
        }),
        models: [{ modelId: "gpt-a", source: "fetched" }],
        at: T0,
      }),
    ).rejects.toMatchObject({ code: "LLM_PROVIDER_CONFLICT" });
    expect(storage.state.providers.has("prov-setup-ci")).toBe(false);
    expect(storage.state.credentials.has("cred-setup-ci")).toBe(false);
    expect(storage.state.models.size).toBe(0);
  });

  it("stores manual provider setup models as manual with available true and null lastSeenAt", async () => {
    const storage = createMemoryLlmStorage();
    const setup = await storage.insertProviderSetup({
      provider: provider({ id: "prov-manual", name: "Manual provider" }),
      credential: credential({
        id: "cred-manual",
        providerId: "prov-manual",
        vaultPath: "noname/platform/llm/cred-manual",
      }),
      models: [
        { modelId: "gpt-manual", displayName: "Manual GPT", source: "manual" },
        { modelId: "gpt-fetched", source: "fetched" },
      ],
      at: T0,
    });
    expect(setup.models.find((entry) => entry.modelId === "gpt-manual")).toMatchObject({
      source: "manual",
      available: true,
      lastSeenAt: null,
    });
    expect(setup.models.find((entry) => entry.modelId === "gpt-fetched")).toMatchObject({
      source: "fetched",
      available: true,
      lastSeenAt: T0,
    });
  });
});

describe("memory LLM storage insertCredentialSetup (L119)", () => {
  const existingProvider = provider({ id: "prov-setup", name: "Setup provider" });
  const at = new Date("2026-12-26T12:00:00.000Z");
  const setupSeed = {
    providers: [existingProvider],
    models: [
      model("prov-setup", "gpt-disabled", { available: false }),
      model("prov-setup", "gpt-manual", { source: "manual", lastSeenAt: null }),
      model("prov-setup", "gpt-fetched", { displayName: "Fetched" }),
    ],
  };

  it("commits the credential and merges fetched/manual rows without flipping source or re-enabling", async () => {
    const storage = createMemoryLlmStorage(setupSeed);
    const setup = await storage.insertCredentialSetup({
      providerId: "prov-setup",
      credential: credential({
        id: "cred-new",
        providerId: "prov-setup",
        vaultPath: "noname/platform/llm/cred-new",
      }),
      models: [
        { modelId: "gpt-disabled", source: "fetched" },
        { modelId: "gpt-manual", source: "fetched" },
        { modelId: "gpt-fetched", source: "manual" },
        { modelId: "gpt-new-fetched", displayName: "New F", source: "fetched" },
        { modelId: "gpt-new-manual", displayName: "New M", source: "manual" },
      ],
      at,
    });
    expect(setup.credential.id).toBe("cred-new");
    expect(setup.models.map((entry) => entry.modelId)).toEqual([
      "gpt-disabled",
      "gpt-fetched",
      "gpt-manual",
      "gpt-new-fetched",
      "gpt-new-manual",
    ]);
    expect(storage.state.credentials.has("cred-new")).toBe(true);
    expect(storage.state.models.size).toBe(5);
    expect(storage.state.models.get("prov-setup\u0000gpt-disabled")).toMatchObject({
      source: "fetched",
      available: false,
      lastSeenAt: at,
    });
    expect(storage.state.models.get("prov-setup\u0000gpt-manual")).toMatchObject({
      source: "manual",
      available: true,
      lastSeenAt: null,
      updatedAt: T0,
    });
    expect(storage.state.models.get("prov-setup\u0000gpt-fetched")).toMatchObject({
      source: "fetched",
      displayName: "Fetched",
      updatedAt: T0,
    });
    expect(storage.state.models.get("prov-setup\u0000gpt-new-fetched")).toMatchObject({
      source: "fetched",
      available: true,
      lastSeenAt: at,
    });
    expect(storage.state.models.get("prov-setup\u0000gpt-new-manual")).toMatchObject({
      source: "manual",
      available: true,
      lastSeenAt: null,
      displayName: "New M",
    });
  });

  it("commits nothing when the provider is missing, the credential exists or a selection repeats", async () => {
    const storage = createMemoryLlmStorage({
      ...setupSeed,
      credentials: [credential({ id: "cred-existing", providerId: "prov-setup" })],
    });
    const write = (overrides: Record<string, unknown> = {}) => ({
      providerId: "prov-setup",
      credential: credential({
        id: "cred-new",
        providerId: "prov-setup",
        vaultPath: "noname/platform/llm/cred-new",
      }),
      models: [{ modelId: "gpt-new", source: "fetched" as const }],
      at,
      ...overrides,
    });
    await expect(
      storage.insertCredentialSetup(write({ providerId: "prov-missing" })),
    ).rejects.toMatchObject({ code: "LLM_PROVIDER_NOT_FOUND" });
    await expect(
      storage.insertCredentialSetup(
        write({
          credential: credential({
            id: "cred-existing",
            providerId: "prov-setup",
            vaultPath: "noname/platform/llm/cred-existing",
          }),
        }),
      ),
    ).rejects.toMatchObject({ code: "LLM_CREDENTIAL_INVALID" });
    await expect(
      storage.insertCredentialSetup(
        write({
          models: [
            { modelId: "gpt-new", source: "fetched" },
            { modelId: "gpt-new", source: "fetched" },
          ],
        }),
      ),
    ).rejects.toMatchObject({ code: "LLM_MODEL_NOT_ALLOWED" });
    expect(storage.state.credentials.has("cred-new")).toBe(false);
    expect(storage.state.credentials.size).toBe(1);
    expect(storage.state.models.size).toBe(3);
  });
});
