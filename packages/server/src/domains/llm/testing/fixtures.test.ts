import { describe, expect, it } from "vitest";
import { createMemoryLlmStorage, credential, provider, T0 } from "./fixtures";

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
      models: [{ modelId: "gpt-b", displayName: "GPT B" }, { modelId: "gpt-a" }],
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
        models: [{ modelId: "gpt-a" }, { modelId: "gpt-a" }],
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
        models: [{ modelId: "gpt-a" }],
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
        models: [{ modelId: "gpt-a" }],
        at: T0,
      }),
    ).rejects.toMatchObject({ code: "LLM_PROVIDER_CONFLICT" });
    expect(storage.state.providers.has("prov-setup-ci")).toBe(false);
    expect(storage.state.credentials.has("cred-setup-ci")).toBe(false);
    expect(storage.state.models.size).toBe(0);
  });
});
