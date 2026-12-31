import { describe, expect, it, vi } from "vitest";
import { createProviderEndpointClient } from "./adapters/provider-client";
import { createMemoryVault, createVaultSecretStore, type LlmVaultPort } from "./adapters/vault";
import { processLlmRefreshJob } from "./refresh-job";
import { createLlmSelection } from "./selection";
import { createLlmService } from "./service";
import {
  byokCredential,
  createMemoryLlmRefreshQueue,
  createMemoryLlmStorage,
  credential,
  model,
  NOW,
  orgPolicy,
  platformOrgPolicy,
  platformPolicy,
  provider,
  ref,
  T0,
  usageRow,
} from "./testing/fixtures";

/**
 * Service rules (RFC §5, §6, §9, §10): provider/credential/model CRUD with org/platform scope,
 * Vault-only secrets (redaction, rotation, revocation), endpoint test + list-models client,
 * allowlist/default setters with effective-set validation, policy CRUD, and the selection/usage
 * delegates.
 */

const OPENAI = provider({ id: "prov-openai", name: "OpenAI" });
const ANTHROPIC = provider({
  id: "prov-anthropic",
  name: "Anthropic",
  kind: "anthropic",
  baseUrl: null,
});
const ORG_GATEWAY = provider({
  id: "prov-org",
  scope: "org",
  orgId: "org-1",
  name: "Org gateway",
  baseUrl: "https://org.example/v1",
});
const MODELS = [
  model("prov-openai", "gpt-a"),
  model("prov-openai", "gpt-b"),
  model("prov-anthropic", "claude-a"),
  model("prov-org", "org-m"),
];

function makeService(
  seed: Parameters<typeof createMemoryLlmStorage>[0] = {},
  options: {
    vault?: LlmVaultPort;
    fetch?: typeof fetch;
    randomId?: () => string;
    refreshQueue?: ReturnType<typeof createMemoryLlmRefreshQueue>;
  } = {},
) {
  const storage = createMemoryLlmStorage({
    providers: [OPENAI, ANTHROPIC, ORG_GATEWAY],
    models: MODELS,
    ...seed,
  });
  const vault = options.vault ?? createMemoryVault();
  // Credential create/rotate now verifies through the provider profile (D-043). Known-host
  // providers get a default successful model listing; endpoint-specific tests pass their own fetch.
  const defaultFetch = (async () =>
    new Response(openAiModelsBody(["gpt-a"]), {
      status: 200,
      headers: { "content-type": "application/json" },
    })) as unknown as typeof fetch;
  const endpoint = createProviderEndpointClient({
    fetch: (options.fetch ?? defaultFetch) as never,
  });
  const refreshQueue = options.refreshQueue ?? createMemoryLlmRefreshQueue();
  const selection = createLlmSelection({ storage, now: () => NOW });
  let counter = 0;
  const service = createLlmService({
    storage,
    vault,
    endpoint,
    refreshQueue: refreshQueue.port,
    selection,
    now: () => NOW,
    randomId:
      options.randomId ??
      (() => {
        counter += 1;
        return `id-${counter}`;
      }),
  });
  return { storage, vault, selection, service, refreshQueue };
}

async function codeOf(promise: Promise<unknown>): Promise<string | undefined> {
  return promise.then(
    () => undefined,
    (cause: unknown) => (cause as { code?: string }).code,
  );
}

function openAiModelsBody(ids: string[]): string {
  return JSON.stringify({ object: "list", data: ids.map((id) => ({ id, object: "model" })) });
}

function anthropicModelsBody(entries: Array<{ id: string; display_name?: string }>): string {
  return JSON.stringify({ data: entries.map((entry) => ({ type: "model", ...entry })) });
}

describe("provider CRUD with scope", () => {
  it("creates and updates providers; openai_compatible requires a base URL, anthropic may omit it", async () => {
    const { service, storage } = makeService({ providers: [], models: [] });
    await expect(
      service.createProvider({
        scope: "platform",
        orgId: null,
        body: { name: "OpenAI", kind: "openai_compatible" },
        actorId: "op-1",
      }),
    ).rejects.toMatchObject({ code: "LLM_CREDENTIAL_INVALID", details: { field: "baseUrl" } });

    const created = await service.createProvider({
      scope: "platform",
      orgId: null,
      body: { name: "Anthropic", kind: "anthropic", baseUrl: null },
      actorId: "op-1",
    });
    expect(created).toMatchObject({
      id: "id-1",
      scope: "platform",
      orgId: null,
      name: "Anthropic",
      kind: "anthropic",
      baseUrl: null,
      status: "active",
    });

    const updated = await service.updateProvider({
      providerId: "id-1",
      scope: "platform",
      orgId: null,
      body: { name: "Anthropic (prod)", baseUrl: "https://proxy.example" },
      actorId: "op-2",
    });
    expect(updated).toMatchObject({ name: "Anthropic (prod)", baseUrl: "https://proxy.example" });
    expect(storage.state.providers.get("id-1")?.updatedAt).toEqual(NOW);

    // A platform provider cannot be edited through an org scope.
    expect(
      await codeOf(
        service.updateProvider({
          providerId: "id-1",
          scope: "org",
          orgId: "org-1",
          body: { name: "hijack" },
          actorId: "u-1",
        }),
      ),
    ).toBe("LLM_PROVIDER_NOT_FOUND");
  });

  it("rejects duplicate provider names within a scope and lists platform+org providers for an org", async () => {
    const { service } = makeService();
    await expect(
      service.createProvider({
        scope: "platform",
        orgId: null,
        body: { name: "openai", kind: "openai_compatible", baseUrl: "https://api.openai.com/v1" },
        actorId: "op-1",
      }),
    ).rejects.toMatchObject({ code: "LLM_PROVIDER_CONFLICT" });

    const orgProviders = await service.listProviders({ scope: "org", orgId: "org-1" });
    expect(orgProviders.map((entry) => entry.name)).toEqual(["Anthropic", "OpenAI", "Org gateway"]);
    const platformProviders = await service.listProviders({ scope: "platform", orgId: null });
    expect(platformProviders.map((entry) => entry.name)).toEqual(["Anthropic", "OpenAI"]);
  });
});

describe("credential lifecycle: Vault-only secrets, redaction, rotation, revocation", () => {
  it("stores the secret only in Vault, keeps last4, and returns a redacted DTO", async () => {
    const { service, vault, storage } = makeService();
    const created = await service.createCredential({
      scope: "platform",
      orgId: null,
      body: {
        providerId: "prov-openai",
        label: "Platform key",
        apiKey: "sk-platform-secret-ABCD",
        expiresAt: new Date(NOW.getTime() + 86_400_000).toISOString(),
        limits: { monthlyTokens: 5000, runTokens: 500 },
      },
      actorId: "op-1",
    });

    expect(created).toMatchObject({
      id: "id-1",
      providerId: "prov-openai",
      providerName: "OpenAI",
      providerKind: "openai_compatible",
      scope: "platform",
      orgId: null,
      label: "Platform key",
      funding: "platform",
      status: "active",
      last4: "ABCD",
      limits: { monthlyTokens: 5000, runTokens: 500 },
      governance: { platformManaged: true, disabledReason: null },
    });
    // Vault has the secret at noname/platform/llm/<id>; the DB row has only last4 + the path.
    expect(await vaultGet(vault, "noname/platform/llm/id-1")).toEqual({
      apiKey: "sk-platform-secret-ABCD",
    });
    const row = storage.state.credentials.get("id-1");
    expect(row?.vaultPath).toBe("noname/platform/llm/id-1");
    expect(row?.last4).toBe("ABCD");
    expect(JSON.stringify(row)).not.toContain("sk-platform-secret");
    const serialized = JSON.stringify(created);
    expect(serialized).not.toContain("sk-platform-secret");
    expect(serialized).not.toContain("vaultPath");
    expect(serialized).not.toContain("vaultKey");
  });

  it("writes an org credential under noname/orgs/<orgId>/llm/<id> and lists it only for that org", async () => {
    const { service, vault } = makeService();
    const created = await service.createCredential({
      scope: "org",
      orgId: "org-1",
      body: { providerId: "prov-openai", label: "Org key", apiKey: "sk-org-secret-WXYZ" },
      actorId: "user-1",
    });
    expect(created).toMatchObject({
      scope: "org",
      orgId: "org-1",
      funding: "tenant",
      last4: "WXYZ",
    });
    expect(await vaultGet(vault, "noname/orgs/org-1/llm/id-1")).toEqual({
      apiKey: "sk-org-secret-WXYZ",
    });
    expect(await service.listCredentials({ scope: "org", orgId: "org-1" })).toHaveLength(1);
    expect(await service.listCredentials({ scope: "org", orgId: "org-2" })).toHaveLength(0);
    expect(await service.listCredentials({ scope: "platform", orgId: null })).toHaveLength(0);
  });

  it("fails typed when Vault is unconfigured and inserts no row", async () => {
    const storage = createMemoryLlmStorage({ providers: [OPENAI], models: [MODELS[0]!] });
    const selection = createLlmSelection({ storage, now: () => NOW });
    // Real unconfigured Vault adapter (typed LlmError, not a hand-rolled `{ code }` object).
    const unconfigured: LlmVaultPort = createVaultSecretStore(null);
    const service = createLlmService({
      storage,
      vault: unconfigured,
      endpoint: createProviderEndpointClient({
        fetch: (async () =>
          new Response(openAiModelsBody(["gpt-a"]), {
            status: 200,
            headers: { "content-type": "application/json" },
          })) as unknown as typeof fetch,
      }),
      selection,
      now: () => NOW,
    });
    expect(
      await codeOf(
        service.createCredential({
          scope: "platform",
          orgId: null,
          body: { providerId: "prov-openai", label: "key", apiKey: "sk-1234567890" },
          actorId: "op-1",
        }),
      ),
    ).toBe("LLM_VAULT_UNCONFIGURED");
    expect(storage.state.credentials.size).toBe(0);
  });

  it("rolls the Vault secret back when the DB insert fails", async () => {
    const { service, storage, vault } = makeService();
    vi.spyOn(storage, "insertCredential").mockRejectedValueOnce(new Error("db down"));
    await expect(
      service.createCredential({
        scope: "platform",
        orgId: null,
        body: { providerId: "prov-openai", label: "key", apiKey: "sk-rollback-1234" },
        actorId: "op-1",
      }),
    ).rejects.toThrow("db down");
    expect(await vaultGet(vault, "noname/platform/llm/id-1")).toBeNull();
  });

  it("rotates at the immutable path: new Vault value + new last4; a Vault failure leaves the row unchanged", async () => {
    const { service, vault, storage } = makeService();
    await service.createCredential({
      scope: "platform",
      orgId: null,
      body: { providerId: "prov-openai", label: "key", apiKey: "sk-first-1111" },
      actorId: "op-1",
    });
    const rotated = await service.rotateCredential({
      scope: "platform",
      orgId: null,
      credentialId: "id-1",
      body: { apiKey: "sk-second-2222" },
      actorId: "op-2",
    });
    expect(rotated).toMatchObject({ id: "id-1", last4: "2222", updatedBy: "op-2" });
    expect(await vaultGet(vault, "noname/platform/llm/id-1")).toEqual({ apiKey: "sk-second-2222" });

    const failingVault: LlmVaultPort = {
      ...vault,
      put: async () => {
        throw Object.assign(new Error("vault down"), { code: "LLM_VAULT_UNAVAILABLE" });
      },
    };
    const { service: failingService, storage: failingStorage } = makeService(
      { credentials: [credential({ id: "cred-1", providerId: "prov-openai", last4: "1111" })] },
      { vault: failingVault },
    );
    expect(
      await codeOf(
        failingService.rotateCredential({
          scope: "platform",
          orgId: null,
          credentialId: "cred-1",
          body: { apiKey: "sk-third-3333" },
          actorId: "op-2",
        }),
      ),
    ).toBe("LLM_VAULT_UNAVAILABLE");
    expect(failingStorage.state.credentials.get("cred-1")?.last4).toBe("1111");
    expect(storage.state.credentials.get("id-1")?.last4).toBe("2222");
  });

  it("runs the status graph active ⇄ disabled → revoked, retires the secret on revoke, and never un-revokes", async () => {
    const { service, vault, storage } = makeService({
      credentials: [credential({ id: "cred-1" })],
    });
    await vaultPut(vault, "noname/platform/llm/cred-1", "sk-revoke-9999");

    const disabled = await service.setCredentialStatus({
      scope: "platform",
      orgId: null,
      credentialId: "cred-1",
      status: "disabled",
      reason: "suspicious usage",
      actorId: "op-1",
    });
    expect(disabled.status).toBe("disabled");
    expect(disabled.governance).toMatchObject({
      disabledReason: "suspicious usage",
      disabledBy: "op-1",
    });
    expect(await vault.get("noname/platform/llm/cred-1")).not.toBeNull();

    const enabled = await service.setCredentialStatus({
      scope: "platform",
      orgId: null,
      credentialId: "cred-1",
      status: "active",
      actorId: "op-1",
    });
    expect(enabled.status).toBe("active");
    expect(enabled.governance.disabledReason).toBeNull();

    const revoked = await service.revokeCredential({
      scope: "platform",
      orgId: null,
      credentialId: "cred-1",
      reason: "key leaked",
      actorId: "op-1",
    });
    expect(revoked.status).toBe("revoked");
    expect(revoked.governance.revokedBy).toBe("op-1");
    // The Vault value is retired; the row stays revoked (fail-closed).
    expect(await vault.get("noname/platform/llm/cred-1")).toBeNull();
    expect(storage.state.credentials.get("cred-1")?.status).toBe("revoked");

    expect(
      await codeOf(
        service.setCredentialStatus({
          scope: "platform",
          orgId: null,
          credentialId: "cred-1",
          status: "active",
          actorId: "op-1",
        }),
      ),
    ).toBe("LLM_CREDENTIAL_REVOKED");
    expect(
      await codeOf(
        service.rotateCredential({
          scope: "platform",
          orgId: null,
          credentialId: "cred-1",
          body: { apiKey: "sk-new-0000" },
          actorId: "op-1",
        }),
      ),
    ).toBe("LLM_CREDENTIAL_REVOKED");
    expect(
      await codeOf(
        service.updateCredential({
          scope: "platform",
          orgId: null,
          credentialId: "cred-1",
          body: { label: "renamed" },
          actorId: "op-1",
        }),
      ),
    ).toBe("LLM_CREDENTIAL_REVOKED");
  });

  it("records revocation even when retiring the Vault secret fails (the row is fail-closed)", async () => {
    const failingRetire: LlmVaultPort = {
      get: async () => ({ apiKey: "sk-x" }),
      put: async () => undefined,
      retire: async () => {
        throw Object.assign(new Error("vault down"), { code: "LLM_VAULT_UNAVAILABLE" });
      },
    };
    const { service, storage } = makeService(
      { credentials: [credential({ id: "cred-1" })] },
      { vault: failingRetire },
    );
    const revoked = await service.revokeCredential({
      scope: "platform",
      orgId: null,
      credentialId: "cred-1",
      actorId: "op-1",
    });
    expect(revoked.status).toBe("revoked");
    expect(storage.state.credentials.get("cred-1")?.status).toBe("revoked");
  });

  it("rejects an expiry in the past on creation and invalidates a credential's allowlist/default", async () => {
    const { service } = makeService();
    expect(
      await codeOf(
        service.createCredential({
          scope: "platform",
          orgId: null,
          body: {
            providerId: "prov-openai",
            label: "key",
            apiKey: "sk-1234567890",
            expiresAt: new Date(NOW.getTime() - 1000).toISOString(),
          },
          actorId: "op-1",
        }),
      ),
    ).toBe("LLM_CREDENTIAL_INVALID");

    expect(
      await codeOf(
        service.createCredential({
          scope: "platform",
          orgId: null,
          body: {
            providerId: "prov-openai",
            label: "key",
            apiKey: "sk-1234567890",
            modelAllowlist: [ref("prov-anthropic", "claude-a")],
          },
          actorId: "op-1",
        }),
      ),
    ).toBe("LLM_MODEL_NOT_ALLOWED");

    // Default must be inside the credential's own allowlist.
    expect(
      await codeOf(
        service.createCredential({
          scope: "platform",
          orgId: null,
          body: {
            providerId: "prov-openai",
            label: "key",
            apiKey: "sk-1234567890",
            modelAllowlist: [ref("prov-openai", "gpt-a")],
            defaultModel: ref("prov-openai", "gpt-b"),
          },
          actorId: "op-1",
        }),
      ),
    ).toBe("LLM_MODEL_NOT_ALLOWED");
  });

  it("updates tenant-editable fields and validates the allowlist/default pair", async () => {
    const { service } = makeService({
      credentials: [
        byokCredential({
          id: "cred-byok",
          providerId: "prov-openai",
          modelAllowlist: [ref("prov-openai", "gpt-a")],
        }),
      ],
    });
    expect(
      await codeOf(
        service.updateCredential({
          scope: "org",
          orgId: "org-1",
          credentialId: "cred-byok",
          body: { defaultModel: ref("prov-openai", "gpt-b") },
          actorId: "user-1",
        }),
      ),
    ).toBe("LLM_MODEL_NOT_ALLOWED");

    const updated = await service.updateCredential({
      scope: "org",
      orgId: "org-1",
      credentialId: "cred-byok",
      body: {
        label: "Primary key",
        modelAllowlist: [ref("prov-openai", "gpt-a"), ref("prov-openai", "gpt-b")],
        defaultModel: ref("prov-openai", "gpt-b"),
        limits: { monthlyTokens: 700 },
      },
      actorId: "user-1",
    });
    expect(updated).toMatchObject({
      label: "Primary key",
      defaultModel: ref("prov-openai", "gpt-b"),
      limits: { monthlyTokens: 700 },
      updatedBy: "user-1",
    });
  });

  it("applies expiry to platform-funded credentials only (via credential update)", async () => {
    const { service } = makeService({
      credentials: [
        credential({ id: "cred-plat" }),
        byokCredential({ id: "cred-byok", providerId: "prov-openai" }),
      ],
    });
    const until = new Date(NOW.getTime() + 86_400_000).toISOString();
    const updated = await service.updateCredential({
      scope: "platform",
      orgId: null,
      credentialId: "cred-plat",
      body: { expiresAt: until },
      actorId: "op-1",
    });
    expect(updated.expiresAt).toBe(until);
    expect(
      await codeOf(
        service.updateCredential({
          scope: "org",
          orgId: "org-1",
          credentialId: "cred-byok",
          body: { expiresAt: until },
          actorId: "op-1",
        }),
      ),
    ).toBe("LLM_CREDENTIAL_INVALID");
  });
});

describe("endpoint test + list-models client (injected fetch)", () => {
  it("tests a stored OpenAI-compatible credential and returns the listed models", async () => {
    const calls: Array<{ url: string; headers: Record<string, string> }> = [];
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        url: String(input),
        headers: Object.fromEntries(
          Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [
            k.toLowerCase(),
            v,
          ]),
        ),
      });
      return new Response(openAiModelsBody(["gpt-a", "gpt-b"]), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;
    const { service, vault } = makeService(
      { credentials: [credential({ id: "cred-1", providerId: "prov-openai" })] },
      { fetch },
    );
    await vaultPut(vault, "noname/platform/llm/cred-1", "sk-test-key");

    const result = await service.testCredential({
      scope: "platform",
      orgId: null,
      credentialId: "cred-1",
    });
    expect(result).toMatchObject({
      ok: true,
      providerId: "prov-openai",
      providerKind: "openai_compatible",
      baseUrl: "https://api.openai.com/v1",
      models: [
        { modelId: "gpt-a", displayName: null },
        { modelId: "gpt-b", displayName: null },
      ],
    });
    expect(calls[0]?.url).toBe("https://api.openai.com/v1/models");
    expect(calls[0]?.headers.authorization).toBe("Bearer sk-test-key");
    expect(calls[0]?.headers["x-api-key"]).toBeUndefined();
  });

  it("tests a draft key (no Vault read) and the Anthropic endpoint shape", async () => {
    const calls: Array<{ url: string; headers: Record<string, string> }> = [];
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        url: String(input),
        headers: Object.fromEntries(
          Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [
            k.toLowerCase(),
            v,
          ]),
        ),
      });
      return new Response(anthropicModelsBody([{ id: "claude-a", display_name: "Claude A" }]), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;
    const { service } = makeService(
      { credentials: [credential({ id: "cred-1", providerId: "prov-anthropic" })] },
      { fetch },
    );
    const result = await service.testCredential({
      scope: "platform",
      orgId: null,
      credentialId: "cred-1",
      body: { apiKey: "sk-ant-draft" },
    });
    expect(result.models).toEqual([{ modelId: "claude-a", displayName: "Claude A" }]);
    expect(calls[0]?.url).toBe("https://api.anthropic.com/v1/models");
    expect(calls[0]?.headers["x-api-key"]).toBe("sk-ant-draft");
    expect(calls[0]?.headers["anthropic-version"]).toBe("2023-06-01");
  });

  it("maps endpoint 401/5xx/network/bad-body failures to typed errors without echoing the key", async () => {
    async function testWith(fetch: typeof globalThis.fetch): Promise<string | undefined> {
      const { service, vault } = makeService(
        {
          credentials: [
            credential({
              id: "cred-1",
              providerId: "prov-openai",
              vaultPath: "noname/platform/llm/cred-1",
            }),
          ],
        },
        { fetch },
      );
      await vaultPut(vault, "noname/platform/llm/cred-1", "sk-secret-should-not-leak");
      try {
        await service.testCredential({ scope: "platform", orgId: null, credentialId: "cred-1" });
        return undefined;
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : "";
        expect(message).not.toContain("sk-secret-should-not-leak");
        return (cause as { code?: string }).code;
      }
    }

    expect(
      await testWith(
        (async () =>
          new Response(JSON.stringify({ error: { message: "bad key" } }), {
            status: 401,
          })) as unknown as typeof fetch,
      ),
    ).toBe("LLM_CREDENTIAL_REJECTED");
    expect(
      await testWith(
        (async () => new Response("boom", { status: 502 })) as unknown as typeof fetch,
      ),
    ).toBe("LLM_PROVIDER_ENDPOINT_FAILED");
    expect(
      await testWith((async () => {
        throw new TypeError("fetch failed");
      }) as unknown as typeof fetch),
    ).toBe("LLM_PROVIDER_ENDPOINT_FAILED");
    expect(
      await testWith(
        (async () =>
          new Response("<html>gateway</html>", { status: 200 })) as unknown as typeof fetch,
      ),
    ).toBe("LLM_MODEL_LIST_FAILED");
    expect(
      await testWith(
        (async () =>
          new Response(JSON.stringify({ nope: true }), { status: 200 })) as unknown as typeof fetch,
      ),
    ).toBe("LLM_MODEL_LIST_FAILED");
  });

  it("fails closed for a revoked credential test and a missing Vault secret", async () => {
    const { service } = makeService({
      credentials: [
        credential({ id: "cred-revoked", providerId: "prov-openai", status: "revoked" }),
        credential({
          id: "cred-missing",
          providerId: "prov-openai",
          vaultPath: "noname/platform/llm/cred-missing",
        }),
      ],
    });
    expect(
      await codeOf(
        service.testCredential({ scope: "platform", orgId: null, credentialId: "cred-revoked" }),
      ),
    ).toBe("LLM_CREDENTIAL_REVOKED");
    expect(
      await codeOf(
        service.testCredential({ scope: "platform", orgId: null, credentialId: "cred-missing" }),
      ),
    ).toBe("LLM_CREDENTIAL_SECRET_MISSING");
  });

  it("refreshModels refreshes metadata of existing rows only, never inserts or flips availability", async () => {
    const fetch = vi.fn(
      async () =>
        new Response(openAiModelsBody(["gpt-a", "gpt-new"]), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    ) as unknown as typeof fetch;
    const { service, vault, storage } = makeService(
      {
        models: [
          model("prov-openai", "gpt-a"),
          model("prov-openai", "gpt-b", { source: "fetched" }),
          model("prov-openai", "gpt-manual", { source: "manual" }),
        ],
        credentials: [
          credential({
            id: "cred-1",
            providerId: "prov-openai",
            vaultPath: "noname/platform/llm/cred-1",
          }),
        ],
      },
      { fetch },
    );
    await vaultPut(vault, "noname/platform/llm/cred-1", "sk-refresh-key");

    const result = await service.refreshModels({
      scope: "platform",
      orgId: null,
      credentialId: "cred-1",
    });
    expect(result.fetched).toBe(2);
    expect(result.models.map((entry) => [entry.modelId, entry.available])).toEqual([
      ["gpt-a", true],
      ["gpt-b", true],
      ["gpt-manual", true],
    ]);
    expect(storage.state.models.has("prov-openai\u0000gpt-new")).toBe(false);
    expect(storage.state.models.get("prov-openai\u0000gpt-a")?.lastSeenAt).toEqual(NOW);

    // Manual model add is idempotent and lists alongside fetched models.
    const manual = await service.addManualModel({
      scope: "platform",
      orgId: null,
      body: { providerId: "prov-openai", modelId: "gpt-manual-2", displayName: "Manual 2" },
    });
    expect(manual).toMatchObject({ modelId: "gpt-manual-2", source: "manual", available: true });
    const again = await service.addManualModel({
      scope: "platform",
      orgId: null,
      body: { providerId: "prov-openai", modelId: "gpt-manual-2" },
    });
    expect(again.id).toBe(manual.id);

    const toggled = await service.setModelAvailability({
      scope: "platform",
      orgId: null,
      providerId: "prov-openai",
      modelId: "gpt-manual-2",
      body: { available: false },
    });
    expect(toggled.available).toBe(false);
  });

  it("refreshModels fails typed on a revoked credential without touching models", async () => {
    const { service, storage } = makeService({
      models: [model("prov-openai", "gpt-a")],
      credentials: [credential({ id: "cred-revoked", status: "revoked" })],
    });
    expect(
      await codeOf(
        service.refreshModels({ scope: "platform", orgId: null, credentialId: "cred-revoked" }),
      ),
    ).toBe("LLM_CREDENTIAL_REVOKED");
    expect(storage.state.models.get("prov-openai\u0000gpt-a")?.available).toBe(true);
  });

  it("importFetchedModels writes fetched rows in one batch and never flips source or re-enables disabled rows", async () => {
    const { service, storage } = makeService({
      models: [
        model("prov-org", "org-existing", {
          displayName: "Old name",
          metadata: { family: "old" },
        }),
        model("prov-org", "org-disabled", { available: false }),
        model("prov-org", "org-manual", {
          source: "manual",
          displayName: "Manual row",
          available: false,
        }),
      ],
    });
    const imported = await service.importFetchedModels({
      scope: "org",
      orgId: "org-1",
      providerId: "prov-org",
      body: {
        models: [
          { modelId: "org-existing", displayName: "New name" },
          { modelId: "org-disabled" },
          { modelId: "org-manual", displayName: "Must not rename" },
          { modelId: "org-new", displayName: "New" },
        ],
      },
    });
    expect(imported.map((entry) => entry.modelId).sort()).toEqual([
      "org-disabled",
      "org-existing",
      "org-manual",
      "org-new",
    ]);
    expect(storage.state.models.get("prov-org\u0000org-new")).toMatchObject({
      source: "fetched",
      available: true,
      displayName: "New",
      lastSeenAt: NOW,
    });
    expect(storage.state.models.get("prov-org\u0000org-existing")).toMatchObject({
      source: "fetched",
      available: true,
      displayName: "New name",
      metadata: { family: "old" },
      lastSeenAt: NOW,
    });
    // Admin-disabled fetched row untouched by availability; manual row completely untouched.
    expect(storage.state.models.get("prov-org\u0000org-disabled")).toMatchObject({
      source: "fetched",
      available: false,
      lastSeenAt: NOW,
    });
    expect(storage.state.models.get("prov-org\u0000org-manual")).toMatchObject({
      source: "manual",
      available: false,
      displayName: "Manual row",
    });
  });

  it("importFetchedModels allows org-owned providers only and refresh leaves availability and manual rows untouched", async () => {
    const fetch = vi.fn(
      async () =>
        new Response(openAiModelsBody(["org-imported"]), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    ) as unknown as typeof fetch;
    const { service, vault, storage } = makeService(
      {
        models: [],
        credentials: [
          byokCredential({
            id: "cred-org",
            providerId: "prov-org",
            vaultPath: "noname/orgs/org-1/llm/cred-org",
          }),
        ],
      },
      { fetch },
    );
    await vaultPut(vault, "noname/orgs/org-1/llm/cred-org", "sk-org-refresh-key");
    await expect(
      service.importFetchedModels({
        scope: "org",
        orgId: "org-1",
        providerId: "prov-openai",
        body: { models: [{ modelId: "gpt-a" }] },
      }),
    ).rejects.toMatchObject({ code: "LLM_PROVIDER_NOT_FOUND" });

    await service.importFetchedModels({
      scope: "org",
      orgId: "org-1",
      providerId: "prov-org",
      body: { models: [{ modelId: "org-imported" }, { modelId: "org-gone" }] },
    });
    await service.addManualModel({
      scope: "org",
      orgId: "org-1",
      body: { providerId: "prov-org", modelId: "org-manual" },
    });
    const result = await service.refreshModels({
      scope: "org",
      orgId: "org-1",
      credentialId: "cred-org",
    });
    expect(result.models.map((entry) => [entry.modelId, entry.source, entry.available])).toEqual([
      ["org-gone", "fetched", true],
      ["org-imported", "fetched", true],
      ["org-manual", "manual", true],
    ]);
    expect(storage.state.models.get("prov-org\u0000org-gone")?.available).toBe(true);
  });
});

describe("policy setters validate against the catalogue and the effective set", () => {
  it("prefills the platform policy and validates default model and default credential references", async () => {
    const { service } = makeService({
      credentials: [byokCredential({ id: "cred-byok", providerId: "prov-openai" })],
    });
    const initial = await service.getPlatformPolicy();
    expect(initial).toMatchObject({
      defaultModel: null,
      defaultCredentialId: null,
      limitDefaults: {},
      hardCaps: {},
      updatedBy: null,
      updatedAt: null,
    });
    const saved = await service.setPlatformPolicy({
      body: {
        defaultModel: ref("prov-openai", "gpt-a"),
        limitDefaults: { monthlyTokens: 1000, runTokens: 200 },
        hardCaps: { monthlyTokens: 5000 },
        userDefaults: { monthlyTokens: 800 },
        alertThresholds: { monthlyTokensPercent: 80 },
      },
      actorId: "op-1",
    });
    expect(saved).toMatchObject({
      defaultModel: ref("prov-openai", "gpt-a"),
      updatedBy: "op-1",
      limitDefaults: { monthlyTokens: 1000, runTokens: 200 },
      hardCaps: { monthlyTokens: 5000 },
      alertThresholds: { monthlyTokensPercent: 80 },
    });
    expect(saved.updatedAt).toBe(NOW.toISOString());
    // A default platform credential must be a platform-funded credential.
    expect(
      await codeOf(
        service.setPlatformPolicy({
          body: { defaultCredentialId: "cred-byok" },
          actorId: "op-1",
        }),
      ),
    ).toBe("LLM_CREDENTIAL_NOT_FOUND");
  });

  it("D-041: retains server rejection of an unavailable catalogue model on credential and policy saves", async () => {
    const { service } = makeService({
      models: [
        model("prov-org", "org-available", { available: true }),
        model("prov-org", "org-disabled", { available: false }),
      ],
      credentials: [
        byokCredential({
          id: "cred-byok",
          providerId: "prov-org",
          vaultPath: "noname/orgs/org-1/llm/cred-byok",
        }),
      ],
    });
    expect(
      await codeOf(
        service.updateCredential({
          scope: "org",
          orgId: "org-1",
          credentialId: "cred-byok",
          body: { modelAllowlist: [ref("prov-org", "org-disabled")] },
          actorId: "user-1",
        }),
      ),
    ).toBe("LLM_MODEL_NOT_ALLOWED");
    expect(
      await codeOf(
        service.setOrgPolicy({
          orgId: "org-1",
          body: { defaultModel: ref("prov-org", "org-disabled") },
          actorId: "user-1",
        }),
      ),
    ).toBe("LLM_MODEL_NOT_ALLOWED");
    expect(
      await codeOf(
        service.setOrgMemberPolicy({
          orgId: "org-1",
          userId: "user-1",
          body: { allowedModels: [ref("prov-org", "org-disabled")] },
          actorId: "user-1",
        }),
      ),
    ).toBe("LLM_MODEL_NOT_ALLOWED");
  });

  it("validates org policy defaults against the effective set and its credential references", async () => {
    const { service } = makeService({
      platformPolicy: platformPolicy({ defaultModel: ref("prov-openai", "gpt-a") }),
      models: [
        model("prov-openai", "gpt-a"),
        model("prov-openai", "gpt-b"),
        model("prov-openai", "gpt-c", { available: false }),
        model("prov-anthropic", "claude-a"),
        model("prov-org", "org-m"),
      ],
      credentials: [
        credential({ id: "cred-plat", providerId: "prov-openai" }),
        byokCredential({
          id: "cred-byok-openai",
          providerId: "prov-openai",
          modelAllowlist: [ref("prov-openai", "gpt-a")],
        }),
        byokCredential({
          id: "cred-byok-org",
          providerId: "prov-org",
          vaultPath: "noname/orgs/org-1/llm/cred-byok-org",
        }),
      ],
    });

    // gpt-c is disabled in the catalogue and no BYOK credential allows it → invalid.
    expect(
      await codeOf(
        service.setOrgPolicy({
          orgId: "org-1",
          body: { defaultModel: ref("prov-openai", "gpt-c") },
          actorId: "user-1",
        }),
      ),
    ).toBe("LLM_MODEL_NOT_ALLOWED");

    // A BYOK-credential default on a BYOK-offered model is valid (BYOK path offers org-m).
    const saved = await service.setOrgPolicy({
      orgId: "org-1",
      body: {
        defaultModel: ref("prov-org", "org-m"),
        defaultCredentialPerProvider: { "prov-org": "cred-byok-org" },
        limits: { monthlyTokens: 2000, runTokens: 400 },
        agentTypeOverrides: { site_builder: { limits: { monthlyTokens: 1500 } } },
        channelOverrides: { worker: { allowedModels: [ref("prov-org", "org-m")] } },
      },
      actorId: "user-1",
    });
    expect(saved).toMatchObject({
      orgId: "org-1",
      defaultModel: ref("prov-org", "org-m"),
      defaultCredentialPerProvider: { "prov-org": "cred-byok-org" },
      limits: { monthlyTokens: 2000, runTokens: 400 },
      agentTypeOverrides: { site_builder: { limits: { monthlyTokens: 1500 } } },
      channelOverrides: { worker: { allowedModels: [ref("prov-org", "org-m")] } },
    });

    // A default credential must be an org tenant credential (not a platform one).
    expect(
      await codeOf(
        service.setOrgPolicy({
          orgId: "org-1",
          body: { defaultCredentialId: "cred-plat" },
          actorId: "user-1",
        }),
      ),
    ).toBe("LLM_CREDENTIAL_NOT_FOUND");
    // Scoped default model must be an available model.
    expect(
      await codeOf(
        service.setOrgPolicy({
          orgId: "org-1",
          body: {
            agentTypeOverrides: { site_builder: { defaultModel: ref("prov-openai", "missing") } },
          },
          actorId: "user-1",
        }),
      ),
    ).toBe("LLM_MODEL_NOT_FOUND");
    // A scoped default must be in the effective set for THAT scope: gpt-b is in the catalogue but
    // not in the BYOK-effective allowlist here (platform path allows only gpt-a; BYOK offers
    // gpt-a/org-m), so it is rejected — catalogue availability alone is not enough.
    expect(
      await codeOf(
        service.setOrgPolicy({
          orgId: "org-1",
          body: {
            agentTypeOverrides: { site_builder: { defaultModel: ref("prov-openai", "gpt-b") } },
          },
          actorId: "user-1",
        }),
      ),
    ).toBe("LLM_MODEL_NOT_ALLOWED");
    expect(
      await codeOf(
        service.setOrgPolicy({
          orgId: "org-1",
          body: {
            channelOverrides: { worker: { defaultModel: ref("prov-openai", "gpt-b") } },
          },
          actorId: "user-1",
        }),
      ),
    ).toBe("LLM_MODEL_NOT_ALLOWED");
    // A scoped default that IS in that scope's effective set is accepted and merges with the
    // stored scope entry (limits/defaults/allowlists field-wise).
    const scoped = await service.setOrgPolicy({
      orgId: "org-1",
      body: {
        agentTypeOverrides: {
          site_builder: { defaultModel: ref("prov-org", "org-m"), limits: { runTokens: 50 } },
        },
        channelOverrides: { worker: { limits: { runTokens: 20 } } },
      },
      actorId: "user-1",
    });
    expect(scoped.agentTypeOverrides.site_builder).toMatchObject({
      defaultModel: ref("prov-org", "org-m"),
      limits: { monthlyTokens: 1500, runTokens: 50 },
    });
    expect(scoped.channelOverrides.worker).toMatchObject({
      allowedModels: [ref("prov-org", "org-m")],
      limits: { runTokens: 20 },
    });
  });

  it("merges nested policy maps field-wise and keeps explicit null clearing", async () => {
    const { service } = makeService({
      platformPolicy: platformPolicy({ defaultModel: ref("prov-openai", "gpt-a") }),
      models: [
        model("prov-openai", "gpt-a"),
        model("prov-openai", "gpt-b"),
        model("prov-openai", "gpt-c", { available: false }),
        model("prov-anthropic", "claude-a"),
        model("prov-org", "org-m"),
      ],
      credentials: [
        credential({ id: "cred-plat", providerId: "prov-openai" }),
        byokCredential({ id: "cred-byok-openai", providerId: "prov-openai" }),
        byokCredential({ id: "cred-byok-openai-2", providerId: "prov-openai" }),
        byokCredential({ id: "cred-byok-org", providerId: "prov-org" }),
      ],
    });

    // Platform policy: limitDefaults/hardCaps/userDefaults merge dimension-by-dimension.
    await service.setPlatformPolicy({
      body: {
        limitDefaults: { monthlyTokens: 1000, runTokens: 200 },
        hardCaps: { monthlyTokens: 50_000, runTokens: 20_000 },
        userDefaults: { monthlyTokens: 800, concurrency: 2 },
      },
      actorId: "op-1",
    });
    const platformMerged = await service.setPlatformPolicy({
      body: { limitDefaults: { monthlyTokens: 1500 }, hardCaps: { runTokens: null } },
      actorId: "op-1",
    });
    expect(platformMerged.limitDefaults).toEqual({ monthlyTokens: 1500, runTokens: 200 });
    expect(platformMerged.hardCaps).toEqual({ monthlyTokens: 50_000 });
    expect(platformMerged.userDefaults).toEqual({ monthlyTokens: 800, concurrency: 2 });

    // Platform-org override: limits and userLimits merge per key/dimension; null removes a user entry.
    await service.setPlatformOrgPolicy({
      orgId: "org-1",
      body: {
        limits: { monthlyTokens: 9000, runTokens: 300 },
        userLimits: { "user-1": { monthlyTokens: 500, runTokens: 100 } },
      },
      actorId: "op-1",
    });
    const overrideMerged = await service.setPlatformOrgPolicy({
      orgId: "org-1",
      body: {
        limits: { monthlyTokens: 12_000 },
        userLimits: { "user-1": { monthlyTokens: 600 }, "user-2": { monthlyTokens: 50 } },
      },
      actorId: "op-1",
    });
    expect(overrideMerged.limits).toEqual({ monthlyTokens: 12_000, runTokens: 300 });
    expect(overrideMerged.userLimits).toEqual({
      "user-1": { monthlyTokens: 600, runTokens: 100 },
      "user-2": { monthlyTokens: 50 },
    });
    const overrideTrimmed = await service.setPlatformOrgPolicy({
      orgId: "org-1",
      body: { limits: { runTokens: null }, userLimits: { "user-2": null } },
      actorId: "op-1",
    });
    expect(overrideTrimmed.limits).toEqual({ monthlyTokens: 12_000 });
    expect(overrideTrimmed.userLimits).toEqual({
      "user-1": { monthlyTokens: 600, runTokens: 100 },
    });

    // Org policy: limits, userDefaults, defaultCredentialPerProvider and the scoped maps all merge
    // entry/field-wise; explicit null clears a cap dimension, a provider default or a scope entry.
    await service.setOrgPolicy({
      orgId: "org-1",
      body: {
        limits: { monthlyTokens: 2000, runTokens: 400 },
        userDefaults: { monthlyTokens: 500, concurrency: 3 },
        defaultCredentialPerProvider: {
          "prov-openai": "cred-byok-openai",
          "prov-org": "cred-byok-org",
        },
        agentTypeOverrides: {
          site_builder: { limits: { monthlyTokens: 800, runTokens: 100 } },
          reviewer: { limits: { runTokens: 50 } },
        },
        channelOverrides: { worker: { limits: { runTokens: 150 } } },
      },
      actorId: "user-1",
    });
    const orgMerged = await service.setOrgPolicy({
      orgId: "org-1",
      body: {
        limits: { monthlyTokens: 2500 },
        userDefaults: { monthlyTokens: 600 },
        defaultCredentialPerProvider: { "prov-openai": "cred-byok-openai-2" },
        agentTypeOverrides: { site_builder: { limits: { monthlyTokens: 900 } } },
        channelOverrides: { worker: { limits: { runTokens: 25 } } },
      },
      actorId: "user-1",
    });
    expect(orgMerged.limits).toEqual({ monthlyTokens: 2500, runTokens: 400 });
    expect(orgMerged.userDefaults).toEqual({ monthlyTokens: 600, concurrency: 3 });
    expect(orgMerged.defaultCredentialPerProvider).toEqual({
      "prov-openai": "cred-byok-openai-2",
      "prov-org": "cred-byok-org",
    });
    expect(orgMerged.agentTypeOverrides.site_builder).toEqual({
      limits: { monthlyTokens: 900, runTokens: 100 },
    });
    expect(orgMerged.agentTypeOverrides.reviewer).toEqual({ limits: { runTokens: 50 } });
    expect(orgMerged.channelOverrides.worker).toEqual({ limits: { runTokens: 25 } });

    // Per-provider ownership: cred-byok-org belongs to prov-org, so mapping it as prov-openai's
    // default is a typed 400 (the credential exists and is org-owned, but for another provider).
    expect(
      await codeOf(
        service.setOrgPolicy({
          orgId: "org-1",
          body: { defaultCredentialPerProvider: { "prov-openai": "cred-byok-org" } },
          actorId: "user-1",
        }),
      ),
    ).toBe("LLM_CREDENTIAL_INVALID");

    const orgTrimmed = await service.setOrgPolicy({
      orgId: "org-1",
      body: {
        limits: { runTokens: null },
        defaultCredentialPerProvider: { "prov-org": null },
        agentTypeOverrides: { reviewer: null },
      },
      actorId: "user-1",
    });
    expect(orgTrimmed.limits).toEqual({ monthlyTokens: 2500 });
    expect(orgTrimmed.defaultCredentialPerProvider).toEqual({
      "prov-openai": "cred-byok-openai-2",
    });
    expect(orgTrimmed.agentTypeOverrides.reviewer).toBeUndefined();
    expect(orgTrimmed.agentTypeOverrides.site_builder).toEqual({
      limits: { monthlyTokens: 900, runTokens: 100 },
    });

    // Member policy limits merge field-wise as well.
    await service.setOrgMemberPolicy({
      orgId: "org-1",
      userId: "user-2",
      body: { limits: { monthlyTokens: 300, runTokens: 100 } },
      actorId: "user-1",
    });
    const memberMerged = await service.setOrgMemberPolicy({
      orgId: "org-1",
      userId: "user-2",
      body: { limits: { monthlyTokens: 200 } },
      actorId: "user-1",
    });
    expect(memberMerged.limits).toEqual({ monthlyTokens: 200, runTokens: 100 });
    const memberCleared = await service.setOrgMemberPolicy({
      orgId: "org-1",
      userId: "user-2",
      body: { limits: { runTokens: null } },
      actorId: "user-1",
    });
    expect(memberCleared.limits).toEqual({ monthlyTokens: 200 });
  });

  it("validates member policy models/defaults and cannot widen past the org/effective set", async () => {
    const { service } = makeService({
      platformPolicy: platformPolicy({
        defaultModel: ref("prov-openai", "gpt-a"),
        allowedModels: [ref("prov-openai", "gpt-a")],
      }),
      orgPolicy: orgPolicy({ allowedModels: [ref("prov-openai", "gpt-a")] }),
      credentials: [
        credential({ id: "cred-plat", providerId: "prov-openai" }),
        byokCredential({ id: "cred-byok-openai", providerId: "prov-openai" }),
      ],
    });
    expect(
      await codeOf(
        service.setOrgMemberPolicy({
          orgId: "org-1",
          userId: "user-1",
          body: { defaultModel: ref("prov-openai", "gpt-b") },
          actorId: "user-1",
        }),
      ),
    ).toBe("LLM_MODEL_NOT_ALLOWED");

    const saved = await service.setOrgMemberPolicy({
      orgId: "org-1",
      userId: "user-1",
      body: {
        defaultModel: ref("prov-openai", "gpt-a"),
        allowedModels: [ref("prov-openai", "gpt-a")],
        limits: { monthlyTokens: 500 },
      },
      actorId: "user-1",
    });
    expect(saved).toMatchObject({
      orgId: "org-1",
      userId: "user-1",
      defaultModel: ref("prov-openai", "gpt-a"),
      limits: { monthlyTokens: 500 },
    });
    expect(await service.getOrgMemberPolicy("org-1", "user-1")).toEqual(saved);
    expect(await service.getOrgMemberPolicy("org-1", "user-2")).toBeNull();
  });

  it("deletes a platform-org override so the platform defaults and allowlist apply again", async () => {
    const { service, storage } = makeService({
      platformPolicy: platformPolicy({
        defaultModel: ref("prov-openai", "gpt-a"),
        limitDefaults: { monthlyTokens: 1000 },
      }),
      credentials: [credential({ id: "cred-plat-openai", providerId: "prov-openai" })],
    });
    const saved = await service.setPlatformOrgPolicy({
      orgId: "org-1",
      body: {
        defaultModel: ref("prov-anthropic", "claude-a"),
        allowedModels: [ref("prov-openai", "gpt-a"), ref("prov-anthropic", "claude-a")],
        limits: { monthlyTokens: 9000 },
        reason: "trial extension",
      },
      actorId: "op-1",
    });
    expect(saved.allowedModels).toHaveLength(2);
    expect(
      (await service.getEffectivePolicy({ orgId: "org-1" })).platform.limits.monthlyTokens,
    ).toBe(9000);

    await service.deletePlatformOrgPolicy("org-1");

    expect(await service.getPlatformOrgPolicy("org-1")).toBeNull();
    expect(storage.state.platformOrgPolicies.has("org-1")).toBe(false);
    const effective = await service.getEffectivePolicy({ orgId: "org-1" });
    expect(effective.override.present).toBe(false);
    expect(effective.platform.allowedModels).toEqual([
      ref("prov-openai", "gpt-a"),
      ref("prov-openai", "gpt-b"),
    ]);
    expect(effective.platform.defaultModel).toEqual(ref("prov-openai", "gpt-a"));
    expect(effective.platform.limits.monthlyTokens).toBe(1000);
    // Idempotent: deleting an absent override is a no-op success.
    await expect(service.deletePlatformOrgPolicy("org-1")).resolves.toBeUndefined();
  });

  it("creates a platform-org override with expiry, reason, extra model and curated credentials", async () => {
    const { service } = makeService({
      platformPolicy: platformPolicy({
        defaultModel: ref("prov-openai", "gpt-a"),
        allowedModels: [ref("prov-openai", "gpt-a")],
      }),
      credentials: [
        credential({ id: "cred-plat-openai", providerId: "prov-openai" }),
        credential({
          id: "cred-plat-anthropic",
          providerId: "prov-anthropic",
          label: "Platform Anthropic",
        }),
      ],
    });
    const expiresAt = new Date(NOW.getTime() + 86_400_000).toISOString();
    const saved = await service.setPlatformOrgPolicy({
      orgId: "org-1",
      body: {
        defaultModel: ref("prov-anthropic", "claude-a"),
        allowedModels: [ref("prov-openai", "gpt-a"), ref("prov-anthropic", "claude-a")],
        credentialIds: ["cred-plat-openai", "cred-plat-anthropic"],
        limits: { monthlyTokens: 4000 },
        trialEnd: new Date(NOW.getTime() + 2 * 86_400_000).toISOString(),
        expiresAt,
        reason: "pilot customer",
        alertThresholds: { monthlyTokensPercent: 90 },
      },
      actorId: "op-1",
    });
    expect(saved).toMatchObject({
      orgId: "org-1",
      enabled: true,
      defaultModel: ref("prov-anthropic", "claude-a"),
      credentialIds: ["cred-plat-openai", "cred-plat-anthropic"],
      limits: { monthlyTokens: 4000 },
      reason: "pilot customer",
      expiresAt,
      alertThresholds: { monthlyTokensPercent: 90 },
    });
    expect(await service.getPlatformOrgPolicy("org-1")).toEqual(saved);

    // Curated credentials must be platform-funded credentials.
    expect(
      await codeOf(
        service.setPlatformOrgPolicy({
          orgId: "org-1",
          body: { credentialIds: ["cred-byok"] },
          actorId: "op-1",
        }),
      ),
    ).toBe("LLM_CREDENTIAL_NOT_FOUND");

    // The extra model only becomes effective while the override is active.
    const effective = await service.getEffectivePolicy({ orgId: "org-1" });
    expect(effective.override.state).toBe("active");
    expect(effective.platform.allowedModels.map((entry) => entry.modelId)).toEqual([
      "claude-a",
      "gpt-a",
    ]);
    expect(effective.platform.defaultModel).toEqual(ref("prov-anthropic", "claude-a"));
    expect(effective.platform.limits.monthlyTokens).toBe(4000);
  });

  it("defaults the org policy DTO when no row exists", async () => {
    const { service } = makeService();
    expect(await service.getOrgPolicy("org-1")).toMatchObject({
      orgId: "org-1",
      defaultModel: null,
      allowedModels: null,
      limits: {},
      allowPlatformFallback: false,
      updatedBy: null,
      updatedAt: null,
    });
    expect(await service.getPlatformOrgPolicy("org-1")).toBeNull();
  });
});

describe("service delegates: selection, composer, usage and admission", () => {
  const platformSeed = {
    platformPolicy: platformPolicy({
      defaultModel: ref("prov-openai", "gpt-a"),
      allowedModels: [ref("prov-openai", "gpt-a"), ref("prov-anthropic", "claude-a")],
      limitDefaults: { monthlyTokens: 1000, runTokens: 200 },
      hardCaps: { monthlyTokens: 5000, runTokens: 2000 },
    }),
    credentials: [
      credential({ id: "cred-plat-openai", providerId: "prov-openai" }),
      credential({ id: "cred-plat-anthropic", providerId: "prov-anthropic" }),
    ],
  };

  it("delegates effective policy and composer eligibility through the service", async () => {
    const { service } = makeService(platformSeed);
    const effective = await service.getEffectivePolicy({ orgId: "org-1" });
    expect(effective.platform.available).toBe(true);
    expect(effective.byok.available).toBe(false);
    const eligibility = await service.getComposerEligibility({ orgId: "org-1" });
    expect(eligibility.defaultModel).toEqual(ref("prov-openai", "gpt-a"));
    expect(eligibility.fundingPreference).toBe("platform");
    expect(eligibility.models.map((entry) => entry.model.modelId)).toEqual([
      "claude-a",
      "gpt-a",
      "gpt-b",
    ]);
  });

  it("records usage and summarizes it per credential/user/model/funding", async () => {
    const { service } = makeService(platformSeed);
    await service.recordUsage({
      orgId: "org-1",
      userId: "user-1",
      runId: "run-1",
      taskId: "task-1",
      credentialId: "cred-plat-openai",
      providerId: "prov-openai",
      funding: "platform",
      model: "gpt-a",
      tokensIn: 30,
      tokensOut: 10,
    });
    await service.recordUsage({
      orgId: "org-1",
      userId: "user-1",
      credentialId: "cred-plat-openai",
      providerId: "prov-openai",
      funding: "platform",
      model: "gpt-a",
      tokensIn: 20,
      tokensOut: 5,
    });
    const summary = await service.getUsageSummary({ orgId: "org-1", period: "2026-12" });
    expect(summary.total).toEqual({ tokensIn: 50, tokensOut: 15, tokensTotal: 65, runs: 2 });
    expect(summary.byCredential).toEqual([
      { key: "cred-plat-openai", tokensIn: 50, tokensOut: 15, tokensTotal: 65, runs: 2 },
    ]);
    expect(summary.byUser).toEqual([
      { key: "user-1", tokensIn: 50, tokensOut: 15, tokensTotal: 65, runs: 2 },
    ]);
    expect(
      (await service.listUsage({ orgId: "org-1", period: "2026-12" })).map(
        (row) => row.tokensTotal,
      ),
    ).toEqual([25, 40]);
  });

  it("checks org, user and per-key monthly caps at admission (second key cannot bypass the org cap)", async () => {
    const { service } = makeService({
      platformPolicy: platformPolicy({
        defaultModel: ref("prov-openai", "gpt-a"),
        allowedModels: [ref("prov-openai", "gpt-a")],
      }),
      orgPolicy: orgPolicy({
        defaultModel: ref("prov-openai", "gpt-a"),
        allowedModels: [ref("prov-openai", "gpt-a")],
        limits: { monthlyTokens: 1050 },
      }),
      credentials: [
        byokCredential({
          id: "cred-byok-a",
          providerId: "prov-openai",
          label: "Key A",
          limits: { monthlyTokens: 700 },
          createdAt: new Date(T0.getTime() + 1000),
        }),
        byokCredential({
          id: "cred-byok-b",
          providerId: "prov-openai",
          label: "Key B",
          limits: { monthlyTokens: 700 },
          createdAt: new Date(T0.getTime() + 2000),
        }),
      ],
      usage: [
        usageRow({
          id: "u-a",
          orgId: "org-1",
          funding: "tenant",
          model: "gpt-a",
          credentialId: "cred-byok-a",
          providerId: "prov-openai",
          tokensIn: 400,
          tokensOut: 200,
          tokensTotal: 600,
          period: "2026-12",
        }),
        usageRow({
          id: "u-b",
          orgId: "org-1",
          funding: "tenant",
          model: "gpt-a",
          credentialId: "cred-byok-b",
          providerId: "prov-openai",
          tokensIn: 300,
          tokensOut: 100,
          tokensTotal: 400,
          period: "2026-12",
        }),
      ],
    });

    // Key A alone: 600 + 50 = 650 <= own 700 and org 1000 → allowed.
    const keyA = await service.evaluateRunAdmission({
      orgId: "org-1",
      model: ref("prov-openai", "gpt-a"),
      credentialId: "cred-byok-a",
      upcomingTokens: 40,
    });
    expect(keyA.admission.ok).toBe(true);
    expect(keyA.selection.defaultCredentialId).toBe("cred-byok-a");
    expect(keyA.usage).toEqual({ org: 1000, user: null, credential: 600 });

    // Key B: 400 + 60 = 460 <= own 700 (its key has room), but the org aggregate
    // 600 + 400 + 60 = 1060 > 1050 → the org cap applies across both keys.
    const keyB = await service.evaluateRunAdmission({
      orgId: "org-1",
      model: ref("prov-openai", "gpt-a"),
      credentialId: "cred-byok-b",
      upcomingTokens: 60,
    });
    expect(keyB.admission.ok).toBe(false);
    expect(keyB.admission.violation).toMatchObject({ scope: "org", limit: 1050, used: 1000 });
    expect(keyB.usage).toEqual({ org: 1000, user: null, credential: 400 });
  });

  it("assertRunAdmission throws typed LLM_LIMIT_EXCEEDED when a monthly cap is already consumed", async () => {
    const { service } = makeService({
      platformPolicy: platformPolicy({
        defaultModel: ref("prov-openai", "gpt-a"),
        allowedModels: [ref("prov-openai", "gpt-a")],
        limitDefaults: { monthlyTokens: 100 },
      }),
      credentials: [credential({ id: "cred-plat-openai", providerId: "prov-openai" })],
      usage: [
        usageRow({
          id: "u-full",
          orgId: "org-1",
          funding: "platform",
          model: "gpt-a",
          credentialId: "cred-plat-openai",
          providerId: "prov-openai",
          tokensIn: 100,
          tokensOut: 0,
          tokensTotal: 100,
          period: "2026-12",
        }),
      ],
    });
    await expect(
      service.assertRunAdmission({ orgId: "org-1", upcomingTokens: 1 }),
    ).rejects.toMatchObject({ code: "LLM_LIMIT_EXCEEDED", httpStatus: 429 });
  });
});

describe("review round 1: scope, ownership, fallback, merge and SSRF rules", () => {
  it("rejects self-declared platform funding and governance fields on org-scope credential creation", async () => {
    const { service, storage } = makeService();
    const base = {
      scope: "org" as const,
      orgId: "org-1",
      actorId: "org-admin",
    };
    await expect(
      service.createCredential({
        ...base,
        body: {
          providerId: "prov-openai",
          label: "BYOK",
          apiKey: "sk-1234567890",
          funding: "platform",
        },
      }),
    ).rejects.toMatchObject({ code: "LLM_CREDENTIAL_INVALID", details: { field: "funding" } });
    await expect(
      service.createCredential({
        ...base,
        body: {
          providerId: "prov-openai",
          label: "Expiring",
          apiKey: "sk-1234567890",
          expiresAt: new Date(NOW.getTime() + 86_400_000).toISOString(),
        },
      }),
    ).rejects.toMatchObject({ code: "LLM_CREDENTIAL_INVALID", details: { field: "expiresAt" } });
    expect(storage.state.credentials.size).toBe(0);

    // A plain BYOK create is tenant-funded, org-scoped and has no governance.
    const created = await service.createCredential({
      ...base,
      body: { providerId: "prov-openai", label: "BYOK", apiKey: "sk-1234567890" },
    });
    expect(created).toMatchObject({
      scope: "org",
      orgId: "org-1",
      funding: "tenant",
      expiresAt: null,
      status: "active",
    });

    // Platform scope still requires platform funding.
    await expect(
      service.createCredential({
        scope: "platform",
        orgId: null,
        actorId: "op-1",
        body: {
          providerId: "prov-openai",
          label: "Platform BYOK?",
          apiKey: "sk-1234567890",
          funding: "tenant",
        },
      }),
    ).rejects.toMatchObject({ code: "LLM_CREDENTIAL_INVALID", details: { field: "funding" } });
  });

  it("keeps platform governance fields off the tenant create wire schema", async () => {
    const contracts = await import("@noname/contracts");
    const orgSchema = contracts.llmOrgCredentialCreateInputSchema;
    expect(
      orgSchema.safeParse({ providerId: "p", label: "l", apiKey: "sk-1234567890" }).success,
    ).toBe(true);
    for (const extra of [{ funding: "platform" }, { trial: true }, { expiresAt: "2030-01-01" }]) {
      expect(
        orgSchema.safeParse({ providerId: "p", label: "l", apiKey: "sk-1234567890", ...extra })
          .success,
      ).toBe(false);
    }
    // The platform (privileged) input still accepts governance fields.
    expect(
      contracts.llmCredentialCreateInputSchema.safeParse({
        providerId: "p",
        label: "l",
        apiKey: "sk-1234567890",
        funding: "platform",
      }).success,
    ).toBe(true);
  });

  it("org operations never touch a platform-funded row (defense in depth)", async () => {
    const legacyPlatformFunded = credential({
      id: "cred-legacy",
      scope: "org",
      orgId: "org-1",
      funding: "platform",
      providerId: "prov-openai",
      vaultPath: "noname/platform/llm/cred-legacy",
    });
    const { service } = makeService({ credentials: [legacyPlatformFunded] });
    // Not listed as a tenant credential, not readable, not mutable through org scope.
    expect(await service.listCredentials({ scope: "org", orgId: "org-1" })).toEqual([]);
    for (const call of [
      () => service.getCredential({ scope: "org", orgId: "org-1", credentialId: "cred-legacy" }),
      () =>
        service.updateCredential({
          scope: "org",
          orgId: "org-1",
          credentialId: "cred-legacy",
          body: { label: "hijack" },
        }),
      () =>
        service.setCredentialStatus({
          scope: "org",
          orgId: "org-1",
          credentialId: "cred-legacy",
          status: "disabled",
        }),
      () =>
        service.rotateCredential({
          scope: "org",
          orgId: "org-1",
          credentialId: "cred-legacy",
          body: { apiKey: "sk-rotated-123456" },
        }),
    ]) {
      await expect(call()).rejects.toMatchObject({ code: "LLM_CREDENTIAL_NOT_FOUND" });
    }
  });

  it("catalogue writes require provider ownership: a BYOK key on a platform provider cannot mutate shared models", async () => {
    const fetch = vi.fn(async () => {
      return new Response(openAiModelsBody(["gpt-a", "gpt-b"]), { status: 200 });
    }) as unknown as typeof fetch;
    const { service, storage, vault } = makeService(
      {
        credentials: [
          credential({ id: "cred-plat-openai", providerId: "prov-openai", label: "Platform" }),
          byokCredential({ id: "cred-byok-a", providerId: "prov-openai", label: "Org BYOK" }),
        ],
      },
      { fetch },
    );
    await vaultPut(vault, "noname/orgs/org-1/llm/cred-byok-a", "sk-byok-1234567890");
    const before = JSON.stringify([...storage.state.models.values()]);

    for (const call of [
      () => service.refreshModels({ scope: "org", orgId: "org-1", credentialId: "cred-byok-a" }),
      () =>
        service.addManualModel({
          scope: "org",
          orgId: "org-1",
          body: { providerId: "prov-openai", modelId: "gpt-manual" },
        }),
      () =>
        service.setModelAvailability({
          scope: "org",
          orgId: "org-1",
          providerId: "prov-openai",
          modelId: "gpt-a",
          body: { available: false },
        }),
    ]) {
      await expect(call()).rejects.toMatchObject({
        code: "LLM_PROVIDER_NOT_FOUND",
        details: { reason: "not_org_owned" },
      });
    }
    expect(fetch).not.toHaveBeenCalled();
    expect(JSON.stringify([...storage.state.models.values()])).toBe(before);

    // Read-only endpoint test with the org BYOK key on the platform provider still works.
    const tested = await service.testCredential({
      scope: "org",
      orgId: "org-1",
      credentialId: "cred-byok-a",
    });
    expect(tested.ok).toBe(true);
    expect(tested.models.map((entry) => entry.modelId)).toEqual(["gpt-a", "gpt-b"]);
  });

  it("an org-owned provider's catalogue is writable by the org (refresh + manual + availability)", async () => {
    const fetch = vi.fn(async (input: RequestInfo | URL) => {
      expect(String(input)).toBe("https://org.example/v1/models");
      return new Response(openAiModelsBody(["org-m", "org-n"]), { status: 200 });
    }) as unknown as typeof fetch;
    const { service, vault } = makeService(
      {
        credentials: [
          byokCredential({
            id: "cred-org",
            providerId: "prov-org",
            vaultPath: "noname/orgs/org-1/llm/cred-org",
          }),
        ],
      },
      { fetch },
    );
    await vaultPut(vault, "noname/orgs/org-1/llm/cred-org", "sk-org-gateway-123456");
    const refreshed = await service.refreshModels({
      scope: "org",
      orgId: "org-1",
      credentialId: "cred-org",
    });
    // Refresh never inserts new rows: only the existing catalogue rows come back (org-n is not added).
    expect(refreshed.models.map((entry) => entry.modelId)).toEqual(["org-m"]);

    const manual = await service.addManualModel({
      scope: "org",
      orgId: "org-1",
      body: { providerId: "prov-org", modelId: "org-manual" },
    });
    expect(manual).toMatchObject({ modelId: "org-manual", source: "manual", available: true });
    const toggled = await service.setModelAvailability({
      scope: "org",
      orgId: "org-1",
      providerId: "prov-org",
      modelId: "org-manual",
      body: { available: false },
    });
    expect(toggled.available).toBe(false);
  });

  it("validates a saved default against the path that will evaluate it (platform-only default rejected with BYOK)", async () => {
    const seed = {
      platformPolicy: platformPolicy({
        defaultModel: ref("prov-openai", "gpt-a"),
        allowedModels: [ref("prov-openai", "gpt-a")],
      }),
      credentials: [
        credential({ id: "cred-plat-openai", providerId: "prov-openai" }),
        byokCredential({
          id: "cred-byok-a",
          providerId: "prov-openai",
          modelAllowlist: [ref("prov-openai", "gpt-b")],
        }),
      ],
    };
    const { service } = makeService(seed);
    // BYOK effective allowlist is only gpt-b; gpt-a is platform-only and fallback is off.
    await expect(
      service.setOrgPolicy({
        orgId: "org-1",
        actorId: "org-admin",
        body: { defaultModel: ref("prov-openai", "gpt-a") },
      }),
    ).rejects.toMatchObject({ code: "LLM_MODEL_NOT_ALLOWED", details: { path: "byok" } });
    // With allowPlatformFallback the platform path also evaluates the default → accepted.
    const saved = await service.setOrgPolicy({
      orgId: "org-1",
      actorId: "org-admin",
      body: { defaultModel: ref("prov-openai", "gpt-a"), allowPlatformFallback: true },
    });
    expect(saved.defaultModel).toEqual(ref("prov-openai", "gpt-a"));
    expect(saved.allowPlatformFallback).toBe(true);
    // A default valid in neither path is still rejected.
    await expect(
      service.setOrgPolicy({
        orgId: "org-1",
        actorId: "org-admin",
        body: { defaultModel: ref("prov-anthropic", "claude-a") },
      }),
    ).rejects.toMatchObject({ code: "LLM_MODEL_NOT_ALLOWED" });
  });

  it("merges partial policy updates (omitted fields preserved, explicit null clears)", async () => {
    const { service } = makeService({
      credentials: [
        credential({ id: "cred-plat-openai", providerId: "prov-openai" }),
        byokCredential({ id: "cred-byok-a", providerId: "prov-openai", label: "Org key" }),
      ],
    });
    const expiresAt = new Date(NOW.getTime() + 86_400_000).toISOString();
    const first = await service.setPlatformOrgPolicy({
      orgId: "org-1",
      actorId: "op-1",
      body: {
        enabled: true,
        allowedModels: [ref("prov-openai", "gpt-a"), ref("prov-openai", "gpt-b")],
        defaultModel: ref("prov-openai", "gpt-a"),
        limits: { monthlyTokens: 5000 },
        reason: "extended trial",
        expiresAt,
      },
    });
    expect(first.allowedModels).toHaveLength(2);
    // A limits-only update keeps allowlist/default/expiry/reason and the enabled state.
    const second = await service.setPlatformOrgPolicy({
      orgId: "org-1",
      actorId: "op-1",
      body: { limits: { monthlyTokens: 1200 } },
    });
    expect(second).toMatchObject({
      enabled: true,
      defaultModel: ref("prov-openai", "gpt-a"),
      reason: "extended trial",
      expiresAt,
      limits: { monthlyTokens: 1200 },
    });
    expect(second.allowedModels).toEqual([
      ref("prov-openai", "gpt-a"),
      ref("prov-openai", "gpt-b"),
    ]);
    // Disabling, then a partial update, must not silently re-enable the override.
    await service.setPlatformOrgPolicy({
      orgId: "org-1",
      actorId: "op-1",
      body: { enabled: false, reason: "suspended" },
    });
    const stillDisabled = await service.setPlatformOrgPolicy({
      orgId: "org-1",
      actorId: "op-1",
      body: { limits: { monthlyTokens: 900 } },
    });
    expect(stillDisabled.enabled).toBe(false);
    expect(stillDisabled.reason).toBe("suspended");
    expect(stillDisabled.allowedModels).toHaveLength(2);

    // Platform policy partial update keeps allowedModels/defaultModel/hardCaps.
    const basePlatform = await service.setPlatformPolicy({
      actorId: "op-1",
      body: {
        defaultModel: ref("prov-openai", "gpt-a"),
        hardCaps: { monthlyTokens: 50_000 },
      },
    });
    expect(basePlatform.defaultModel).toEqual(ref("prov-openai", "gpt-a"));
    const patchedPlatform = await service.setPlatformPolicy({
      actorId: "op-1",
      body: { hardCaps: { monthlyTokens: 40_000 } },
    });
    expect(patchedPlatform).toMatchObject({
      defaultModel: ref("prov-openai", "gpt-a"),
      hardCaps: { monthlyTokens: 40_000 },
    });
    expect(patchedPlatform.defaultModel).toEqual(ref("prov-openai", "gpt-a"));

    // Org policy partial update keeps default/allowed/fallback/credential routing; null clears.
    await service.setOrgPolicy({
      orgId: "org-1",
      actorId: "org-admin",
      body: {
        defaultModel: ref("prov-openai", "gpt-a"),
        allowedModels: [ref("prov-openai", "gpt-a"), ref("prov-openai", "gpt-b")],
        defaultCredentialId: "cred-byok-a",
        allowPlatformFallback: true,
        limits: { monthlyTokens: 2000 },
        userDefaults: { monthlyTokens: 500 },
      },
    });
    const patchedOrg = await service.setOrgPolicy({
      orgId: "org-1",
      actorId: "org-admin",
      body: { limits: { monthlyTokens: 1500 } },
    });
    expect(patchedOrg).toMatchObject({
      defaultModel: ref("prov-openai", "gpt-a"),
      defaultCredentialId: "cred-byok-a",
      allowPlatformFallback: true,
      limits: { monthlyTokens: 1500 },
      userDefaults: { monthlyTokens: 500 },
    });
    expect(patchedOrg.allowedModels).toEqual([
      ref("prov-openai", "gpt-a"),
      ref("prov-openai", "gpt-b"),
    ]);
    const clearedOrg = await service.setOrgPolicy({
      orgId: "org-1",
      actorId: "org-admin",
      body: { defaultModel: null },
    });
    expect(clearedOrg.defaultModel).toBeNull();
    expect(clearedOrg.allowedModels).toHaveLength(2);
    expect(clearedOrg.defaultCredentialId).toBe("cred-byok-a");

    // Member policy partial update keeps default/allowed/limit fields.
    await service.setOrgMemberPolicy({
      orgId: "org-1",
      userId: "user-1",
      actorId: "org-admin",
      body: {
        defaultModel: ref("prov-openai", "gpt-a"),
        allowedModels: [ref("prov-openai", "gpt-a")],
        limits: { monthlyTokens: 500 },
      },
    });
    const patchedMember = await service.setOrgMemberPolicy({
      orgId: "org-1",
      userId: "user-1",
      actorId: "org-admin",
      body: { limits: { monthlyTokens: 300 } },
    });
    expect(patchedMember).toMatchObject({
      defaultModel: ref("prov-openai", "gpt-a"),
      allowedModels: [ref("prov-openai", "gpt-a")],
      limits: { monthlyTokens: 300 },
    });
  });

  it("applies SSRF rules to org provider create/update and allows trusted platform self-hosted URLs", async () => {
    const { service } = makeService({ providers: [], models: [] });
    for (const baseUrl of [
      "http://api.example.com/v1",
      "https://localhost/v1",
      "https://127.0.0.1/v1",
      "https://169.254.169.254/latest",
      "https://[::1]/v1",
      "https://user:pass@api.example.com/v1",
    ]) {
      await expect(
        service.createProvider({
          scope: "org",
          orgId: "org-1",
          actorId: "org-admin",
          body: { name: `Org ${baseUrl}`, kind: "openai_compatible", baseUrl },
        }),
        baseUrl,
      ).rejects.toMatchObject({ code: "LLM_CREDENTIAL_INVALID", details: { field: "baseUrl" } });
    }
    const publicOrg = await service.createProvider({
      scope: "org",
      orgId: "org-1",
      actorId: "org-admin",
      body: {
        name: "Org public gateway",
        kind: "openai_compatible",
        baseUrl: "https://api.example.com/v1",
      },
    });
    expect(publicOrg.baseUrl).toBe("https://api.example.com/v1");
    // Updating to an internal target is rejected too.
    await expect(
      service.updateProvider({
        providerId: publicOrg.id,
        scope: "org",
        orgId: "org-1",
        actorId: "org-admin",
        body: { baseUrl: "https://10.0.0.5/v1" },
      }),
    ).rejects.toMatchObject({ code: "LLM_CREDENTIAL_INVALID", details: { field: "baseUrl" } });

    // Platform admins may configure a private/self-hosted gateway over http (trusted operator config).
    const selfHosted = await service.createProvider({
      scope: "platform",
      orgId: null,
      actorId: "op-1",
      body: {
        name: "Self-hosted LiteLLM",
        kind: "openai_compatible",
        baseUrl: "http://litellm.internal:4000/v1",
      },
    });
    expect(selfHosted.baseUrl).toBe("http://litellm.internal:4000/v1");
  });
});

describe("review round 2: scope-aligned admission, deny-all curated lists, canonical rows", () => {
  it("admits an acting user under the user cap even when a shared key's org-wide spend exceeds it (P1-B)", async () => {
    const sharedKey = credential({
      id: "cred-shared",
      providerId: "prov-openai",
      label: "Shared platform key",
    });
    const { service } = makeService({
      platformPolicy: platformPolicy({
        defaultModel: ref("prov-openai", "gpt-a"),
        limitDefaults: { monthlyTokens: 500_000 },
        userDefaults: { monthlyTokens: 100_000 },
        hardCaps: { monthlyTokens: 1_000_000 },
      }),
      credentials: [sharedKey],
      usage: [
        usageRow({
          id: "u-other",
          orgId: "org-1",
          userId: "user-other",
          funding: "platform",
          model: "gpt-a",
          credentialId: "cred-shared",
          providerId: "prov-openai",
          tokensIn: 100_000,
          tokensOut: 0,
          tokensTotal: 100_000,
          period: "2026-12",
        }),
      ],
    });
    // Other users spent 100k on the shared key; the acting user spent 0. Key scope = org + key caps
    // (500k), user scope = 100k, org scope = 500k. Before the fix, the key was checked against the
    // user-narrowed 100k cap and every user was blocked once shared-key spend reached 100k.
    const admitted = await service.evaluateRunAdmission({
      orgId: "org-1",
      userId: "user-1",
      upcomingTokens: 1_000,
    });
    expect(admitted.admission.ok).toBe(true);
    expect(admitted.selection.limits.org.monthlyTokens).toBe(500_000);
    expect(admitted.selection.limits.user.monthlyTokens).toBe(100_000);
    expect(admitted.selection.limits.credential.monthlyTokens).toBe(500_000);
    expect(admitted.usage).toEqual({ org: 100_000, user: 0, credential: 100_000 });

    // A credential cap tighter than the org cap is still enforced against the key-wide spend.
    const { service: tighter } = makeService({
      platformPolicy: platformPolicy({
        defaultModel: ref("prov-openai", "gpt-a"),
        limitDefaults: { monthlyTokens: 500_000 },
        userDefaults: { monthlyTokens: 100_000 },
        hardCaps: { monthlyTokens: 1_000_000 },
      }),
      credentials: [
        credential({
          id: "cred-shared",
          providerId: "prov-openai",
          label: "Shared capped key",
          limits: { monthlyTokens: 150_000 },
        }),
      ],
      usage: [
        usageRow({
          id: "u-over-key",
          orgId: "org-1",
          userId: "user-other",
          funding: "platform",
          model: "gpt-a",
          credentialId: "cred-shared",
          providerId: "prov-openai",
          tokensIn: 160_000,
          tokensOut: 0,
          tokensTotal: 160_000,
          period: "2026-12",
        }),
      ],
    });
    const denied = await tighter.evaluateRunAdmission({
      orgId: "org-1",
      userId: "user-1",
      upcomingTokens: 1,
    });
    expect(denied.admission.ok).toBe(false);
    expect(denied.admission.violation).toMatchObject({
      scope: "credential",
      limit: 150_000,
      used: 160_000,
    });
  });

  it("stores an explicit empty override allowlist as deny-all; explicit null restores platform defaults (P2-H)", async () => {
    const { service } = makeService({
      platformPolicy: platformPolicy({ defaultModel: ref("prov-openai", "gpt-a") }),
      credentials: [credential({ id: "cred-plat-openai", providerId: "prov-openai" })],
    });
    const denyAll = await service.setPlatformOrgPolicy({
      orgId: "org-1",
      actorId: "op-1",
      body: { allowedModels: [], defaultModel: null },
    });
    expect(denyAll.allowedModels).toEqual([]);
    const effective = await service.getEffectivePolicy({ orgId: "org-1" });
    expect(effective.platform.allowedModels).toEqual([]);

    // Clearing the override allowlist must be an explicit null (unset), which restores platform defaults.
    await service.setPlatformOrgPolicy({
      orgId: "org-1",
      actorId: "op-1",
      body: { allowedModels: null },
    });
    const restored = await service.getEffectivePolicy({ orgId: "org-1" });
    expect(restored.platform.allowedModels).toEqual([
      ref("prov-openai", "gpt-a"),
      ref("prov-openai", "gpt-b"),
    ]);
  });

  it("ignores legacy scope/funding-mismatched rows in both platform and org scopes (P2-I)", async () => {
    const legacyOrgPlatform = credential({
      id: "cred-legacy-org-platform",
      scope: "org",
      orgId: "org-1",
      funding: "platform",
      providerId: "prov-openai",
      vaultPath: "noname/platform/llm/cred-legacy-org-platform",
    });
    const legacyPlatformTenant = credential({
      id: "cred-legacy-platform-tenant",
      scope: "platform",
      orgId: null,
      funding: "tenant",
      providerId: "prov-openai",
      vaultPath: "noname/orgs/org-1/llm/cred-legacy-platform-tenant",
    });
    const { service } = makeService({
      credentials: [legacyOrgPlatform, legacyPlatformTenant],
    });
    expect(await service.listCredentials({ scope: "platform", orgId: null })).toEqual([]);
    expect(await service.listCredentials({ scope: "org", orgId: "org-1" })).toEqual([]);
    for (const call of [
      () =>
        service.getCredential({
          scope: "platform",
          orgId: null,
          credentialId: "cred-legacy-org-platform",
        }),
      () =>
        service.getCredential({
          scope: "platform",
          orgId: null,
          credentialId: "cred-legacy-platform-tenant",
        }),
      () =>
        service.getCredential({
          scope: "org",
          orgId: "org-1",
          credentialId: "cred-legacy-platform-tenant",
        }),
      () =>
        service.getCredential({
          scope: "org",
          orgId: "org-1",
          credentialId: "cred-legacy-org-platform",
        }),
    ]) {
      await expect(call()).rejects.toMatchObject({ code: "LLM_CREDENTIAL_NOT_FOUND" });
    }
  });
});

const OPENROUTER_ORG = provider({
  id: "prov-openrouter",
  scope: "org",
  orgId: "org-1",
  name: "OpenRouter",
  baseUrl: "https://openrouter.ai/api/v1",
});

function openRouterFetch(keyStatus: number) {
  const calls: string[] = [];
  const fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    if (url.endsWith("/api/v1/key")) return new Response("{}", { status: keyStatus });
    return new Response(openAiModelsBody(["openrouter/auto", "openrouter/model"]), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
  return { fetch, calls };
}

describe("provider verification outcomes (D-043)", () => {
  it("fake OpenRouter /models 200 + /key 401 makes preview and stored/platform tests fail typed", async () => {
    const { fetch, calls } = openRouterFetch(401);
    const { service, vault } = makeService(
      {
        providers: [
          OPENROUTER_ORG,
          provider({
            id: "prov-openrouter-platform",
            name: "OpenRouter platform",
            baseUrl: "https://openrouter.ai/api/v1",
          }),
          OPENAI,
        ],
        credentials: [
          byokCredential({ id: "cred-or", providerId: "prov-openrouter" }),
          credential({ id: "cred-plat-or", providerId: "prov-openrouter-platform" }),
        ],
      },
      { fetch },
    );
    await vaultPut(vault, "noname/orgs/org-1/llm/cred-or", "sk-or-bad-secret");
    await vaultPut(vault, "noname/platform/llm/cred-plat-or", "sk-or-bad-platform");
    // Preview with a draft key.
    const preview = await service
      .previewProviderModels({
        orgId: "org-1",
        providerId: "prov-openrouter",
        body: { apiKey: "sk-or-bad-draft" },
      })
      .catch((cause) => cause);
    expect(preview.code).toBe("LLM_CREDENTIAL_REJECTED");
    expect(String(preview)).not.toContain("sk-or-bad-draft");
    // Stored org key.
    const stored = await codeOf(
      service.testCredential({
        scope: "org",
        orgId: "org-1",
        credentialId: "cred-or",
      }),
    );
    expect(stored).toBe("LLM_CREDENTIAL_REJECTED");
    // Platform stored key uses the same profile check.
    const platform = await codeOf(
      service.testCredential({
        scope: "platform",
        orgId: null,
        credentialId: "cred-plat-or",
      }),
    );
    expect(platform).toBe("LLM_CREDENTIAL_REJECTED");
    expect(calls.filter((url) => url.endsWith("/api/v1/key")).length).toBe(3);
    expect(calls.some((url) => url.includes("sk-or"))).toBe(false);
  });

  it("a verified OpenRouter key reports credentialVerified true and authenticated-endpoint", async () => {
    const { fetch } = openRouterFetch(200);
    const { service, vault } = makeService(
      {
        providers: [OPENROUTER_ORG],
        credentials: [byokCredential({ id: "cred-or", providerId: "prov-openrouter" })],
      },
      { fetch },
    );
    await vaultPut(vault, "noname/orgs/org-1/llm/cred-or", "sk-or-good");
    const result = await service.testCredential({
      scope: "org",
      orgId: "org-1",
      credentialId: "cred-or",
    });
    expect(result).toMatchObject({
      ok: true,
      credentialVerified: true,
      verificationMethod: "authenticated-endpoint",
    });
  });

  it("a provider with no authenticated check reports credentialVerified:false (never a connection test)", async () => {
    const fetch = vi.fn(
      async () =>
        new Response(openAiModelsBody(["org-m"]), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    ) as unknown as typeof fetch;
    const { service } = makeService(
      {
        providers: [ORG_GATEWAY],
        credentials: [],
      },
      { fetch },
    );
    const result = await service.previewProviderModels({
      orgId: "org-1",
      providerId: "prov-org",
      body: { apiKey: "sk-draft-123456" },
    });
    expect(result).toMatchObject({
      ok: true,
      credentialVerified: false,
      verificationMethod: "none",
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("credential create and rotate reject a provider-verified invalid key without storing it", async () => {
    const { fetch } = openRouterFetch(401);
    const { service, vault, storage } = makeService(
      {
        providers: [OPENROUTER_ORG],
        credentials: [byokCredential({ id: "cred-or", providerId: "prov-openrouter" })],
      },
      { fetch },
    );
    await vaultPut(vault, "noname/orgs/org-1/llm/cred-or", "sk-or-old");
    const created = await codeOf(
      service.createCredential({
        scope: "org",
        orgId: "org-1",
        body: { providerId: "prov-openrouter", label: "New", apiKey: "sk-or-bad-create" },
        actorId: "u-1",
      }),
    );
    expect(created).toBe("LLM_CREDENTIAL_REJECTED");
    expect(storage.state.credentials.size).toBe(1);
    expect(await vaultGet(vault, "noname/orgs/org-1/llm/cred-or")).toEqual({
      apiKey: "sk-or-old",
    });
    const rotated = await codeOf(
      service.rotateCredential({
        scope: "org",
        orgId: "org-1",
        credentialId: "cred-or",
        body: { apiKey: "sk-or-bad-rotate" },
        actorId: "u-1",
      }),
    );
    expect(rotated).toBe("LLM_CREDENTIAL_REJECTED");
    expect(await vaultGet(vault, "noname/orgs/org-1/llm/cred-or")).toEqual({
      apiKey: "sk-or-old",
    });
  });

  it("validates an explicit capabilities.verification override and rejects unsafe paths", async () => {
    const { service, storage } = makeService({ providers: [], models: [] });
    const created = await service.createProvider({
      scope: "platform",
      orgId: null,
      body: {
        name: "Self-hosted OpenRouter",
        kind: "openai_compatible",
        baseUrl: "https://gateway.example/v1",
        capabilities: {
          verification: { method: "authenticated-endpoint", path: "/api/v1/key" },
        },
      },
      actorId: "op-1",
    });
    expect(storage.state.providers.get(created.id)?.capabilities).toEqual({
      verification: { method: "authenticated-endpoint", path: "/api/v1/key" },
    });
    for (const bad of [
      { method: "authenticated-endpoint", path: "https://evil.example/key" },
      { method: "authenticated-endpoint", path: "//evil.example/key" },
      { method: "authenticated-endpoint", path: "/api/../key" },
      { method: "authenticated-endpoint", path: "/api/v1/key?x=1" },
      { method: "models-endpoint", path: "/models" },
      { method: "bogus" },
    ]) {
      await expect(
        service.updateProvider({
          providerId: created.id,
          scope: "platform",
          orgId: null,
          body: { capabilities: { verification: bad } },
          actorId: "op-1",
        }),
      ).rejects.toMatchObject({ code: "LLM_CREDENTIAL_INVALID" });
    }
  });
});

describe("durable async model refresh (D-044)", () => {
  it("requests enqueue per provider without calling the provider inline; duplicate clicks coalesce", async () => {
    const fetch = vi.fn(
      async () =>
        new Response(openAiModelsBody(["org-new"]), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    ) as unknown as typeof fetch;
    const { service, vault, refreshQueue } = makeService(
      {
        providers: [ORG_GATEWAY],
        models: [model("prov-org", "org-m")],
        credentials: [
          byokCredential({ id: "cred-byok", providerId: "prov-org" }),
          byokCredential({ id: "cred-byok-2", providerId: "prov-org" }),
        ],
      },
      { fetch },
    );
    await vaultPut(vault, "noname/orgs/org-1/llm/cred-byok", "sk-refresh");
    await vaultPut(vault, "noname/orgs/org-1/llm/cred-byok-2", "sk-refresh-2");
    const input = {
      scope: "org" as const,
      orgId: "org-1",
      credentialId: "cred-byok",
      actorId: "u-1",
      actorType: "user" as const,
      auditOrgId: "org-1",
    };
    const [first, second] = await Promise.all([
      service.requestModelRefresh(input),
      service.requestModelRefresh(input),
    ]);
    expect(first.enqueued).not.toBe(second.enqueued);
    expect([first.enqueued, second.enqueued].filter(Boolean)).toHaveLength(1);
    expect(refreshQueue.enqueued).toHaveLength(1);
    expect(fetch).not.toHaveBeenCalled();
    expect(
      await service.getModelRefreshAttempt({
        scope: "org",
        orgId: "org-1",
        credentialId: "cred-byok",
      }),
    ).toMatchObject({ providerId: "prov-org", status: "queued" });
    // A second credential on the same provider cannot read the first credential's attempt.
    expect(
      await service.getModelRefreshAttempt({
        scope: "org",
        orgId: "org-1",
        credentialId: "cred-byok-2",
      }),
    ).toBeNull();
    // A second credential cannot coalesce onto the first key's live job (wrong provenance).
    await expect(
      service.requestModelRefresh({ ...input, credentialId: "cred-byok-2" }),
    ).rejects.toMatchObject({ code: "LLM_MODEL_REFRESH_CONFLICT" });
  });

  it("worker fetch+apply+audit records the real counts and verification outcome", async () => {
    const fetch = vi.fn(
      async () =>
        new Response(openAiModelsBody(["org-m", "org-new"]), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    ) as unknown as typeof fetch;
    const { service, vault } = makeService(
      {
        providers: [ORG_GATEWAY],
        models: [model("prov-org", "org-m"), model("prov-org", "org-gone")],
        credentials: [byokCredential({ id: "cred-byok", providerId: "prov-org" })],
      },
      { fetch },
    );
    await vaultPut(vault, "noname/orgs/org-1/llm/cred-byok", "sk-refresh");
    const auditEvents: Array<Record<string, unknown>> = [];
    const result = await processLlmRefreshJob(
      service,
      async (event) => {
        auditEvents.push(event as unknown as Record<string, unknown>);
        return {};
      },
      {
        providerId: "prov-org",
        credentialId: "cred-byok",
        scope: "org",
        orgId: "org-1",
        auditOrgId: "org-1",
        actorId: "u-1",
        actorType: "user",
      },
      () => {},
    );
    expect(result).toMatchObject({
      fetched: 2,
      credentialVerified: false,
      verificationMethod: "none",
    });
    expect(auditEvents).toHaveLength(1);
    expect(auditEvents[0]).toMatchObject({
      action: "llm.credential.models_refreshed",
      metadata: expect.objectContaining({
        fetched: 2,
        credentialVerified: false,
        verificationMethod: "none",
      }),
    });
  });

  it("maps a queue lifecycle failure to the typed retryable unavailable error", async () => {
    const queue = createMemoryLlmRefreshQueue();
    queue.port.enqueue = async () => {
      throw new Error("job could not be removed");
    };
    const { service, vault } = makeService(
      {
        providers: [ORG_GATEWAY],
        credentials: [byokCredential({ id: "cred-byok", providerId: "prov-org" })],
      },
      { refreshQueue: queue },
    );
    await vaultPut(vault, "noname/orgs/org-1/llm/cred-byok", "sk-refresh");
    await expect(
      service.requestModelRefresh({
        scope: "org",
        orgId: "org-1",
        credentialId: "cred-byok",
        actorId: "u-1",
        actorType: "user",
        auditOrgId: "org-1",
      }),
    ).rejects.toMatchObject({ code: "LLM_MODEL_REFRESH_UNAVAILABLE" });
  });

  it("injected apply failure leaves no partial rows and a retry converges", async () => {
    const fetch = vi.fn(
      async () =>
        new Response(openAiModelsBody(["org-m", "org-new"]), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    ) as unknown as typeof fetch;
    const { service, vault, storage } = makeService(
      {
        providers: [ORG_GATEWAY],
        models: [model("prov-org", "org-m"), model("prov-org", "org-gone")],
        credentials: [byokCredential({ id: "cred-byok", providerId: "prov-org" })],
      },
      { fetch },
    );
    await vaultPut(vault, "noname/orgs/org-1/llm/cred-byok", "sk-refresh");
    vi.spyOn(storage, "applyModelFetch").mockRejectedValueOnce(new Error("injected apply failure"));
    await expect(
      service.refreshModels({ scope: "org", orgId: "org-1", credentialId: "cred-byok" }),
    ).rejects.toThrow("injected apply failure");
    // No rows were partially applied; the previous catalogue is intact.
    expect(storage.state.models.get("prov-org\u0000org-m")?.available).toBe(true);
    expect(storage.state.models.get("prov-org\u0000org-gone")?.available).toBe(true);
    expect(storage.state.models.has("prov-org\u0000org-new")).toBe(false);
    const retried = await service.refreshModels({
      scope: "org",
      orgId: "org-1",
      credentialId: "cred-byok",
    });
    expect(storage.state.models.get("prov-org\u0000org-gone")?.available).toBe(true);
    expect(storage.state.models.has("prov-org\u0000org-new")).toBe(false);
  });
});

describe("guided platform provider setup (L116)", () => {
  const newProvider = {
    name: "Platform Draft",
    kind: "openai_compatible" as const,
    baseUrl: "https://api.openai.com/v1",
  };
  const setupCredential = (overrides: Record<string, unknown> = {}) => ({
    label: "Draft key",
    apiKey: "sk-provider-setup-123456",
    expiresAt: "2027-01-01T00:00:00.000Z",
    limits: { monthlyTokens: 1000 },
    defaultModel: { modelId: "gpt-a" },
    modelAllowlist: [{ modelId: "gpt-a" }],
    ...overrides,
  });
  const selectedModels = [
    { modelId: "gpt-a", displayName: "GPT A", source: "fetched" as const },
    { modelId: "gpt-b", source: "fetched" as const },
  ];

  function recordingFetch(ids = ["gpt-a", "gpt-b"]) {
    const calls: Array<{ url: string; authorization: string | null }> = [];
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers);
      calls.push({ url, authorization: headers.get("authorization") });
      return new Response(openAiModelsBody(ids), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;
    return { fetch, calls };
  }

  it("previews a draft provider/key read-only, with the draft base URL and models, and never stores it", async () => {
    const { fetch, calls } = recordingFetch(["gpt-a", "gpt-b"]);
    const { service, storage } = makeService({ providers: [], models: [] }, { fetch });
    const preview = await service.previewPlatformProviderSetup({
      body: { provider: newProvider, apiKey: "sk-draft-preview-123456" },
    });
    expect(preview).toMatchObject({
      ok: true,
      credentialVerified: true,
      verificationMethod: "models-endpoint",
      baseUrl: "https://api.openai.com/v1",
      models: [
        { modelId: "gpt-a", displayName: null },
        { modelId: "gpt-b", displayName: null },
      ],
    });
    expect(calls).toEqual([
      {
        url: "https://api.openai.com/v1/models",
        authorization: "Bearer sk-draft-preview-123456",
      },
    ]);
    // Read-only: no provider/credential/model row and no Vault secret.
    expect(storage.state.providers.size).toBe(0);
    expect(storage.state.credentials.size).toBe(0);
    expect(storage.state.models.size).toBe(0);
  });

  it("previews with an existing platform provider's stored config but refuses an org provider", async () => {
    const { fetch, calls } = recordingFetch(["gpt-a"]);
    const { service, storage } = makeService(
      {
        providers: [
          provider({
            id: "prov-platform",
            name: "Platform OpenAI",
            baseUrl: "https://api.openai.com/v1",
          }),
          ORG_GATEWAY,
        ],
        models: [model("prov-platform", "gpt-a"), model("prov-org", "org-m")],
      },
      { fetch },
    );
    const preview = await service.previewPlatformProviderSetup({
      body: { providerId: "prov-platform", apiKey: "sk-existing-provider-key" },
    });
    expect(preview).toMatchObject({
      baseUrl: "https://api.openai.com/v1",
      models: [{ modelId: "gpt-a", displayName: null }],
    });
    expect(calls[0]?.authorization).toBe("Bearer sk-existing-provider-key");
    expect(storage.state.providers.size).toBe(2);
    expect(storage.state.credentials.size).toBe(0);

    expect(
      await codeOf(
        service.previewPlatformProviderSetup({
          body: { providerId: "prov-org", apiKey: "sk-org-provider-key" },
        }),
      ),
    ).toBe("LLM_PROVIDER_NOT_FOUND");
  });

  it("rejects a draft provider without its required base URL or an unsafe verification profile", async () => {
    const { service } = makeService(
      { providers: [], models: [] },
      { fetch: recordingFetch().fetch },
    );
    expect(
      await codeOf(
        service.previewPlatformProviderSetup({
          body: {
            provider: { name: "Missing URL", kind: "openai_compatible", baseUrl: null },
            apiKey: "sk-draft-preview-123456",
          },
        }),
      ),
    ).toBe("LLM_CREDENTIAL_INVALID");
    expect(
      await codeOf(
        service.previewPlatformProviderSetup({
          body: {
            provider: {
              name: "Bad profile",
              kind: "openai_compatible",
              baseUrl: "https://api.openai.com/v1",
              capabilities: {
                verification: { method: "authenticated-endpoint", path: "//evil.example" },
              },
            },
            apiKey: "sk-draft-preview-123456",
          },
        }),
      ),
    ).toBe("LLM_CREDENTIAL_INVALID");
  });

  it("commits provider + credential + selected fetched models atomically, with Vault-only secret and expanded refs", async () => {
    const { fetch, calls } = recordingFetch(["gpt-a", "gpt-b"]);
    const { service, storage, vault } = makeService({ providers: [], models: [] }, { fetch });
    let verification: { credentialVerified: boolean; verificationMethod: string } | undefined;
    const setup = await service.createPlatformProviderSetup({
      body: {
        provider: newProvider,
        credential: setupCredential(),
        models: selectedModels,
        verification: "required",
      },
      actorId: "operator-1",
      onVerification: (result) => {
        verification = result;
      },
    });
    expect(calls).toHaveLength(1);
    expect(verification).toEqual({
      credentialVerified: true,
      verificationMethod: "models-endpoint",
    });
    expect(setup.provider).toMatchObject({
      id: "id-1",
      scope: "platform",
      orgId: null,
      name: "Platform Draft",
      kind: "openai_compatible",
      baseUrl: "https://api.openai.com/v1",
      status: "active",
      createdBy: "operator-1",
    });
    expect(setup.credential).toMatchObject({
      id: "id-2",
      providerId: "id-1",
      scope: "platform",
      orgId: null,
      label: "Draft key",
      funding: "platform",
      status: "active",
      expiresAt: "2027-01-01T00:00:00.000Z",
      limits: { monthlyTokens: 1000 },
      defaultModel: { providerId: "id-1", modelId: "gpt-a" },
      modelAllowlist: [{ providerId: "id-1", modelId: "gpt-a" }],
      last4: "3456",
      createdBy: "operator-1",
      updatedBy: "operator-1",
    });
    expect(setup).not.toHaveProperty("credential.vaultPath");
    expect(JSON.stringify(setup)).not.toContain("sk-provider-setup-123456");
    expect(setup.models).toEqual([
      expect.objectContaining({
        id: "model-1",
        providerId: "id-1",
        modelId: "gpt-a",
        displayName: "GPT A",
        source: "fetched",
        available: true,
        lastSeenAt: NOW.toISOString(),
        metadata: {},
      }),
      expect.objectContaining({
        id: "model-2",
        providerId: "id-1",
        modelId: "gpt-b",
        displayName: null,
        source: "fetched",
        available: true,
      }),
    ]);
    // Vault holds the only secret; the rows are all present after the single commit.
    expect(await vault.get("noname/platform/llm/id-2")).toEqual({
      apiKey: "sk-provider-setup-123456",
    });
    expect(storage.state.providers.size).toBe(1);
    expect(storage.state.credentials.size).toBe(1);
    expect(storage.state.credentials.get("id-2")?.vaultPath).toBe("noname/platform/llm/id-2");
    expect(storage.state.models.size).toBe(2);
  });

  it("rejects a duplicate provider name before verification/Vault, with no partial rows", async () => {
    const fetch = vi.fn();
    const { service, storage, vault } = makeService(
      { providers: [provider({ id: "prov-existing", name: "Platform Draft" })], models: [] },
      { fetch: fetch as unknown as typeof fetch },
    );
    expect(
      await codeOf(
        service.createPlatformProviderSetup({
          body: {
            provider: newProvider,
            credential: setupCredential(),
            models: selectedModels,
            verification: "required",
          },
          actorId: "operator-1",
        }),
      ),
    ).toBe("LLM_PROVIDER_CONFLICT");
    expect(fetch).not.toHaveBeenCalled();
    expect(await vault.get("noname/platform/llm/id-1")).toBeNull();
    expect(storage.state.providers.size).toBe(1);
    expect(storage.state.credentials.size).toBe(0);
    expect(storage.state.models.size).toBe(0);
  });

  it("verifies the draft key before Vault/storage and stores nothing when the provider rejects it", async () => {
    const fetch = (async () =>
      new Response(JSON.stringify({ error: "invalid key" }), {
        status: 401,
        headers: { "content-type": "application/json" },
      })) as unknown as typeof fetch;
    const { service, storage, vault } = makeService({ providers: [], models: [] }, { fetch });
    const verification = vi.fn();
    expect(
      await codeOf(
        service.createPlatformProviderSetup({
          body: {
            provider: newProvider,
            credential: setupCredential(),
            models: selectedModels,
            verification: "required",
          },
          actorId: "operator-1",
          onVerification: verification,
        }),
      ),
    ).toBe("LLM_CREDENTIAL_REJECTED");
    expect(verification).not.toHaveBeenCalled();
    expect(await vault.get("noname/platform/llm/id-2")).toBeNull();
    expect(storage.state.providers.size).toBe(0);
    expect(storage.state.credentials.size).toBe(0);
    expect(storage.state.models.size).toBe(0);
  });

  it("validates default/allowlist against the selected models and expiresAt/key bounds before verification", async () => {
    const fetch = vi.fn();
    const { service, storage, vault } = makeService(
      { providers: [], models: [] },
      {
        fetch: fetch as unknown as typeof fetch,
      },
    );
    const run = (body: { credential?: Record<string, unknown>; models?: unknown[] }) =>
      codeOf(
        service.createPlatformProviderSetup({
          body: {
            provider: newProvider,
            credential: setupCredential(body.credential),
            models: body.models ?? selectedModels,
            verification: "required",
          } as never,
          actorId: "operator-1",
        }),
      );
    expect(await run({ credential: { defaultModel: { modelId: "gpt-missing" } } })).toBe(
      "LLM_MODEL_NOT_FOUND",
    );
    expect(
      await run({
        credential: {
          modelAllowlist: [{ modelId: "gpt-a" }],
          defaultModel: { modelId: "gpt-b" },
        },
      }),
    ).toBe("LLM_MODEL_NOT_ALLOWED");
    expect(await run({ credential: { apiKey: "short" } })).toBe("LLM_CREDENTIAL_INVALID");
    expect(await run({ credential: { expiresAt: "2020-01-01T00:00:00.000Z" } })).toBe(
      "LLM_CREDENTIAL_INVALID",
    );
    expect(await run({ models: [{ modelId: "gpt-a" }, { modelId: "gpt-a" }] })).toBe(
      "LLM_INVALID_SELECTION",
    );
    // No verification call and no rows/secrets for any rejected setup.
    expect(fetch).not.toHaveBeenCalled();
    expect(storage.state.providers.size).toBe(0);
    expect(storage.state.credentials.size).toBe(0);
    expect(storage.state.models.size).toBe(0);
    expect(await vault.get("noname/platform/llm/id-1")).toBeNull();
  });

  it("does not write DB rows when Vault is unconfigured (Vault failure before the transaction)", async () => {
    const { fetch } = recordingFetch();
    const { service, storage } = makeService(
      { providers: [], models: [] },
      { fetch, vault: createVaultSecretStore(null) },
    );
    const insert = vi.spyOn(storage, "insertProviderSetup");
    expect(
      await codeOf(
        service.createPlatformProviderSetup({
          body: {
            provider: newProvider,
            credential: setupCredential(),
            models: selectedModels,
            verification: "required",
          },
          actorId: "operator-1",
        }),
      ),
    ).toBe("LLM_VAULT_UNCONFIGURED");
    expect(insert).not.toHaveBeenCalled();
    expect(storage.state.providers.size).toBe(0);
    expect(storage.state.credentials.size).toBe(0);
    expect(storage.state.models.size).toBe(0);
  });

  it("retires the Vault secret and leaves no rows when the atomic storage transaction fails", async () => {
    const { fetch } = recordingFetch(["gpt-a"]);
    const { service, storage, vault } = makeService({ providers: [], models: [] }, { fetch });
    vi.spyOn(storage, "insertProviderSetup").mockRejectedValueOnce(
      new Error("injected setup transaction failure"),
    );
    const verification = vi.fn();
    await expect(
      service.createPlatformProviderSetup({
        body: {
          provider: newProvider,
          credential: setupCredential(),
          models: selectedModels,
          verification: "required",
        },
        actorId: "operator-1",
        onVerification: verification,
      }),
    ).rejects.toThrow("injected setup transaction failure");
    expect(verification).not.toHaveBeenCalled();
    expect(await vault.get("noname/platform/llm/id-2")).toBeNull();
    expect(storage.state.providers.size).toBe(0);
    expect(storage.state.credentials.size).toBe(0);
    expect(storage.state.models.size).toBe(0);
  });

  it("keeps the committed rows and Vault secret when DTO mapping fails after the transaction commit", async () => {
    const { fetch } = recordingFetch(["gpt-a"]);
    const { service, storage, vault } = makeService({ providers: [], models: [] }, { fetch });
    const insert = storage.insertProviderSetup.bind(storage);
    vi.spyOn(storage, "insertProviderSetup").mockImplementation(async (write) => {
      const stored = await insert(write);
      // Simulate a post-commit DTO-mapping failure: the rows are committed, but sorting a model
      // without a modelId throws before the response is built. The Vault secret must stay.
      return {
        ...stored,
        models: stored.models.map((entry) => ({ ...entry, modelId: undefined as never })),
      };
    });
    await expect(
      service.createPlatformProviderSetup({
        body: {
          provider: newProvider,
          credential: setupCredential(),
          models: selectedModels,
          verification: "required",
        },
        actorId: "operator-1",
      }),
    ).rejects.toThrow();
    expect(storage.state.providers.size).toBe(1);
    expect(storage.state.credentials.size).toBe(1);
    expect(storage.state.models.size).toBe(2);
    expect(await vault.get("noname/platform/llm/id-2")).toEqual({
      apiKey: "sk-provider-setup-123456",
    });
  });

  it("commits manual setup models with source manual, available true and null lastSeenAt", async () => {
    const { fetch } = recordingFetch(["gpt-manual"]);
    const { service, storage } = makeService({ providers: [], models: [] }, { fetch });
    const setup = await service.createPlatformProviderSetup({
      body: {
        provider: newProvider,
        credential: setupCredential({
          defaultModel: { modelId: "gpt-manual" },
          modelAllowlist: [{ modelId: "gpt-manual" }, { modelId: "gpt-fetched" }],
        }),
        models: [
          { modelId: "gpt-manual", displayName: "Manual GPT", source: "manual" },
          { modelId: "gpt-fetched", source: "fetched" },
        ],
        verification: "required",
      },
      actorId: "operator-1",
    });
    expect(setup.models).toEqual([
      expect.objectContaining({
        modelId: "gpt-fetched",
        source: "fetched",
        available: true,
        lastSeenAt: NOW.toISOString(),
      }),
      expect.objectContaining({
        modelId: "gpt-manual",
        displayName: "Manual GPT",
        source: "manual",
        available: true,
        lastSeenAt: null,
      }),
    ]);
    expect(setup.credential.defaultModel).toEqual({ providerId: "id-1", modelId: "gpt-manual" });
    expect(storage.state.models.get("id-1\u0000gpt-manual")).toMatchObject({
      source: "manual",
      available: true,
      lastSeenAt: null,
    });
    expect(storage.state.models.get("id-1\u0000gpt-fetched")).toMatchObject({
      source: "fetched",
      available: true,
    });
  });

  it("rejects an invalid setup model source before verification and writes nothing", async () => {
    const fetch = vi.fn();
    const { service, storage, vault } = makeService(
      { providers: [], models: [] },
      { fetch: fetch as unknown as typeof fetch },
    );
    expect(
      await codeOf(
        service.createPlatformProviderSetup({
          body: {
            provider: newProvider,
            credential: setupCredential(),
            models: [{ modelId: "gpt-a", source: "catalog" as never }],
            verification: "required",
          },
          actorId: "operator-1",
        }),
      ),
    ).toBe("LLM_INVALID_SELECTION");
    expect(fetch).not.toHaveBeenCalled();
    expect(storage.state.providers.size).toBe(0);
    expect(storage.state.credentials.size).toBe(0);
    expect(storage.state.models.size).toBe(0);
    expect(await vault.get("noname/platform/llm/id-1")).toBeNull();
  });

  it("L120: skip mode still validates base URL/profile, model policy and selection before any write", async () => {
    const fetch = vi.fn(async () => {
      throw new Error("the provider endpoint must not be called when verification is skipped");
    }) as unknown as typeof fetch;
    const { service, storage, vault } = makeService({ providers: [], models: [] }, { fetch });
    const run = (overrides: {
      provider?: Record<string, unknown>;
      credential?: Record<string, unknown>;
      models?: unknown[];
    }) =>
      codeOf(
        service.createPlatformProviderSetup({
          body: {
            provider: { ...newProvider, ...(overrides.provider ?? {}) },
            credential: setupCredential(overrides.credential),
            models: overrides.models ?? selectedModels,
            verification: "skip",
          } as never,
          actorId: "operator-1",
        }),
      );
    // Base URL validation (openai_compatible requires one) and the verification-profile shape are
    // still enforced even without an endpoint call.
    expect(await run({ provider: { baseUrl: null } })).toBe("LLM_CREDENTIAL_INVALID");
    expect(await run({ provider: { baseUrl: "https://user:pass@api.openai.com/v1" } })).toBe(
      "LLM_CREDENTIAL_INVALID",
    );
    expect(
      await run({
        provider: {
          capabilities: {
            verification: { method: "authenticated-endpoint", path: "//evil.example" },
          },
        },
      }),
    ).toBe("LLM_CREDENTIAL_INVALID");
    expect(await run({ credential: { defaultModel: { modelId: "gpt-missing" } } })).toBe(
      "LLM_MODEL_NOT_FOUND",
    );
    expect(
      await run({
        credential: {
          defaultModel: { modelId: "gpt-a" },
          modelAllowlist: [{ modelId: "gpt-b" }],
        },
      }),
    ).toBe("LLM_MODEL_NOT_ALLOWED");
    expect(await run({ models: [{ modelId: "gpt-a" }, { modelId: "gpt-a" }] })).toBe(
      "LLM_INVALID_SELECTION",
    );
    expect(await run({ models: [{ modelId: "gpt-a", source: "catalog" }] })).toBe(
      "LLM_INVALID_SELECTION",
    );
    expect(await run({ credential: { apiKey: "short" } })).toBe("LLM_CREDENTIAL_INVALID");
    expect(fetch).not.toHaveBeenCalled();
    expect(storage.state.providers.size).toBe(0);
    expect(storage.state.credentials.size).toBe(0);
    expect(storage.state.models.size).toBe(0);
    expect(await vault.get("noname/platform/llm/id-1")).toBeNull();
    expect(await vault.get("noname/platform/llm/id-2")).toBeNull();
    // Positive control: the same skip request without the policy errors succeeds without any
    // endpoint call (the parent's required path would call the failing endpoint and fail here).
    const setup = await service.createPlatformProviderSetup({
      body: {
        provider: newProvider,
        credential: setupCredential(),
        models: selectedModels,
        verification: "skip",
      },
      actorId: "operator-1",
    });
    expect(fetch).not.toHaveBeenCalled();
    expect(setup.provider.scope).toBe("platform");
    expect(await vault.get(`noname/platform/llm/${setup.credential.id}`)).toEqual({
      apiKey: "sk-provider-setup-123456",
    });
  });

  it("L120: skip mode stores the key in Vault and commits the setup atomically without calling the endpoint or onVerification", async () => {
    const fetch = vi.fn(async () => {
      throw new Error("the provider endpoint must not be called when verification is skipped");
    }) as unknown as typeof fetch;
    const { service, storage, vault } = makeService({ providers: [], models: [] }, { fetch });
    const verification = vi.fn();
    const skippedKey = "sk-would-be-rejected-if-tested-1234";
    const setup = await service.createPlatformProviderSetup({
      body: {
        provider: newProvider,
        credential: setupCredential({ apiKey: skippedKey }),
        models: selectedModels,
        verification: "skip",
      },
      actorId: "operator-1",
      onVerification: verification,
    });
    expect(fetch).not.toHaveBeenCalled();
    expect(verification).not.toHaveBeenCalled();
    expect(setup.provider).toMatchObject({
      id: "id-1",
      scope: "platform",
      orgId: null,
      name: "Platform Draft",
      baseUrl: "https://api.openai.com/v1",
      status: "active",
    });
    expect(setup.credential).toMatchObject({
      id: "id-2",
      providerId: "id-1",
      label: "Draft key",
      defaultModel: { providerId: "id-1", modelId: "gpt-a" },
      modelAllowlist: [{ providerId: "id-1", modelId: "gpt-a" }],
    });
    expect(JSON.stringify(setup)).not.toContain(skippedKey);
    expect(setup.models.map((entry) => entry.modelId)).toEqual(["gpt-a", "gpt-b"]);
    expect(await vault.get("noname/platform/llm/id-2")).toEqual({ apiKey: skippedKey });
    expect(storage.state.providers.size).toBe(1);
    expect(storage.state.credentials.size).toBe(1);
    expect(storage.state.models.size).toBe(2);
  });

  it("L120: skip mode still rolls back the Vault secret when the atomic transaction fails", async () => {
    const { fetch, calls } = recordingFetch();
    const { service, storage, vault } = makeService({ providers: [], models: [] }, { fetch });
    const put = vi.spyOn(vault, "put");
    const retire = vi.spyOn(vault, "retire");
    vi.spyOn(storage, "insertProviderSetup").mockRejectedValueOnce(
      new Error("injected setup transaction failure"),
    );
    const verification = vi.fn();
    await expect(
      service.createPlatformProviderSetup({
        body: {
          provider: newProvider,
          credential: setupCredential(),
          models: selectedModels,
          verification: "skip",
        },
        actorId: "operator-1",
        onVerification: verification,
      }),
    ).rejects.toThrow("injected setup transaction failure");
    expect(calls).toEqual([]);
    expect(verification).not.toHaveBeenCalled();
    expect(put).toHaveBeenCalledWith("noname/platform/llm/id-2", {
      apiKey: "sk-provider-setup-123456",
    });
    expect(retire).toHaveBeenCalledWith("noname/platform/llm/id-2");
    expect(await vault.get("noname/platform/llm/id-2")).toBeNull();
    expect(storage.state.providers.size).toBe(0);
    expect(storage.state.credentials.size).toBe(0);
    expect(storage.state.models.size).toBe(0);
  });

  describe("existing platform provider credential setup (L119)", () => {
    const existingProvider = provider({
      id: "prov-platform",
      name: "Platform OpenAI",
      baseUrl: "https://api.openai.com/v1",
    });
    const existingModels = [
      model("prov-platform", "gpt-a", { displayName: "GPT A" }),
      model("prov-platform", "gpt-manual", {
        displayName: "Manual GPT",
        source: "manual",
        lastSeenAt: null,
      }),
      model("prov-platform", "gpt-disabled", { displayName: "Disabled GPT", available: false }),
      model("prov-platform", "gpt-fetched", { displayName: "Fetched GPT" }),
      model("prov-platform", "gpt-manual-disabled", {
        source: "manual",
        available: false,
        lastSeenAt: null,
      }),
    ];
    const credentialSetup = (overrides: Record<string, unknown> = {}) =>
      setupCredential({
        defaultModel: { modelId: "gpt-a" },
        modelAllowlist: null,
        ...overrides,
      });
    const existingSeed = { providers: [existingProvider, ORG_GATEWAY], models: existingModels };

    it("validates against the existing catalogue plus selected rows, commits credential + models atomically, and emits verification after commit", async () => {
      const { fetch, calls } = recordingFetch(["gpt-a", "gpt-new"]);
      const { service, storage, vault } = makeService(existingSeed, { fetch });
      const verification = vi.fn();
      const setup = await service.createPlatformCredentialSetup({
        body: {
          providerId: "prov-platform",
          credential: credentialSetup({
            modelAllowlist: [
              { modelId: "gpt-a" },
              { modelId: "gpt-new" },
              { modelId: "gpt-manual-new" },
            ],
          }),
          models: [
            { modelId: "gpt-new", displayName: "GPT New", source: "fetched" },
            { modelId: "gpt-manual-new", displayName: "Manual New", source: "manual" },
          ],
          verification: "required",
        },
        actorId: "operator-1",
        onVerification: verification,
      });
      expect(calls).toHaveLength(1);
      expect(verification).toHaveBeenCalledWith({
        credentialVerified: true,
        verificationMethod: "models-endpoint",
      });
      expect(setup.credential).toMatchObject({
        id: "id-1",
        providerId: "prov-platform",
        scope: "platform",
        orgId: null,
        label: "Draft key",
        funding: "platform",
        status: "active",
        defaultModel: { providerId: "prov-platform", modelId: "gpt-a" },
        modelAllowlist: [
          { providerId: "prov-platform", modelId: "gpt-a" },
          { providerId: "prov-platform", modelId: "gpt-new" },
          { providerId: "prov-platform", modelId: "gpt-manual-new" },
        ],
        last4: "3456",
      });
      expect(JSON.stringify(setup)).not.toContain("sk-provider-setup-123456");
      expect(setup.models).toEqual([
        expect.objectContaining({
          providerId: "prov-platform",
          modelId: "gpt-manual-new",
          displayName: "Manual New",
          source: "manual",
          available: true,
          lastSeenAt: null,
        }),
        expect.objectContaining({
          providerId: "prov-platform",
          modelId: "gpt-new",
          displayName: "GPT New",
          source: "fetched",
          available: true,
          lastSeenAt: NOW.toISOString(),
        }),
      ]);
      expect(await vault.get("noname/platform/llm/id-1")).toEqual({
        apiKey: "sk-provider-setup-123456",
      });
      // No provider row created; only the credential (1) and the two selected rows are new.
      expect(storage.state.providers.size).toBe(2);
      expect(storage.state.credentials.size).toBe(1);
      expect(storage.state.models.size).toBe(existingModels.length + 2);
      expect(storage.state.models.get("prov-platform\u0000gpt-new")).toMatchObject({
        source: "fetched",
        lastSeenAt: NOW,
        available: true,
      });
      expect(storage.state.models.get("prov-platform\u0000gpt-manual-new")).toMatchObject({
        source: "manual",
        lastSeenAt: null,
        available: true,
      });
    });

    it("refuses an org-owned or unknown provider before verification and writes nothing", async () => {
      const fetch = vi.fn();
      const { service, storage, vault } = makeService(existingSeed, {
        fetch: fetch as unknown as typeof fetch,
      });
      for (const providerId of ["prov-org", "prov-missing"]) {
        expect(
          await codeOf(
            service.createPlatformCredentialSetup({
              body: {
                providerId,
                credential: credentialSetup(),
                models: [{ modelId: "gpt-new", source: "fetched" }],
                verification: "required",
              },
              actorId: "operator-1",
            }),
          ),
          providerId,
        ).toBe("LLM_PROVIDER_NOT_FOUND");
      }
      expect(fetch).not.toHaveBeenCalled();
      expect(storage.state.credentials.size).toBe(0);
      expect(storage.state.models.size).toBe(existingModels.length);
      expect(await vault.get("noname/platform/llm/id-1")).toBeNull();
    });

    it("validates default/allowlist against the post-merge catalogue and rejects before verification", async () => {
      const fetch = vi.fn();
      const { service, storage } = makeService(existingSeed, {
        fetch: fetch as unknown as typeof fetch,
      });
      const run = (credential: Record<string, unknown>, models: unknown[] = []) =>
        codeOf(
          service.createPlatformCredentialSetup({
            body: {
              providerId: "prov-platform",
              credential: credentialSetup(credential),
              models: models.length > 0 ? models : [{ modelId: "gpt-new", source: "fetched" }],
              verification: "required",
            } as never,
            actorId: "operator-1",
          }),
        );
      // Not in the existing catalogue and not selected.
      expect(await run({ defaultModel: { modelId: "gpt-missing" } })).toBe("LLM_MODEL_NOT_FOUND");
      // Default outside its own allowlist.
      expect(
        await run({
          defaultModel: { modelId: "gpt-a" },
          modelAllowlist: [{ modelId: "gpt-new" }],
        }),
      ).toBe("LLM_MODEL_NOT_ALLOWED");
      // A fetched selection of an admin-disabled fetched row keeps it unavailable, so it cannot
      // become the default (the final catalogue, not the raw selection, is validated).
      expect(
        await run({ defaultModel: { modelId: "gpt-disabled" } }, [
          { modelId: "gpt-disabled", source: "fetched" },
        ]),
      ).toBe("LLM_MODEL_NOT_ALLOWED");
      // A manual selection of an existing disabled manual row does not re-enable it.
      expect(
        await run({ defaultModel: { modelId: "gpt-manual-disabled" } }, [
          { modelId: "gpt-manual-disabled", source: "manual" },
        ]),
      ).toBe("LLM_MODEL_NOT_ALLOWED");
      expect(fetch).not.toHaveBeenCalled();
      expect(storage.state.credentials.size).toBe(0);
      expect(storage.state.models.size).toBe(existingModels.length);
    });

    it("rejects invalid credential fields and selected-model lists before verification", async () => {
      const fetch = vi.fn();
      const { service, storage } = makeService(existingSeed, {
        fetch: fetch as unknown as typeof fetch,
      });
      const run = (body: Record<string, unknown>) =>
        codeOf(
          service.createPlatformCredentialSetup({
            body: { providerId: "prov-platform", verification: "required", ...body } as never,
            actorId: "operator-1",
          }),
        );
      expect(
        await run({
          credential: credentialSetup({ apiKey: "short" }),
          models: [{ modelId: "gpt-new", source: "fetched" }],
        }),
      ).toBe("LLM_CREDENTIAL_INVALID");
      expect(
        await run({
          credential: credentialSetup({ label: "   " }),
          models: [{ modelId: "gpt-new", source: "fetched" }],
        }),
      ).toBe("LLM_CREDENTIAL_INVALID");
      expect(
        await run({
          credential: credentialSetup({ expiresAt: "2020-01-01T00:00:00.000Z" }),
          models: [{ modelId: "gpt-new", source: "fetched" }],
        }),
      ).toBe("LLM_CREDENTIAL_INVALID");
      expect(await run({ credential: credentialSetup(), models: [] })).toBe(
        "LLM_INVALID_SELECTION",
      );
      expect(
        await run({
          credential: credentialSetup(),
          models: [
            { modelId: "gpt-new", source: "fetched" },
            { modelId: "gpt-new", source: "fetched" },
          ],
        }),
      ).toBe("LLM_INVALID_SELECTION");
      expect(
        await run({
          credential: credentialSetup(),
          models: [{ modelId: "gpt-new", source: "catalog" }],
        }),
      ).toBe("LLM_INVALID_SELECTION");
      expect(fetch).not.toHaveBeenCalled();
      expect(storage.state.credentials.size).toBe(0);
      expect(storage.state.models.size).toBe(existingModels.length);
    });

    it("merges fetched and manual selections without flipping source, re-enabling or touching manual rows", async () => {
      const { fetch } = recordingFetch(["gpt-disabled"]);
      const { service, storage } = makeService(existingSeed, { fetch });
      const result = await service.createPlatformCredentialSetup({
        body: {
          providerId: "prov-platform",
          credential: credentialSetup(),
          models: [
            { modelId: "gpt-disabled", source: "fetched" },
            { modelId: "gpt-manual", source: "fetched" },
            { modelId: "gpt-manual-disabled", source: "manual" },
            { modelId: "gpt-fetched", source: "manual" },
            { modelId: "gpt-new-fetched", displayName: "New fetched", source: "fetched" },
            { modelId: "gpt-new-manual", displayName: "New manual", source: "manual" },
          ],
          verification: "required",
        },
        actorId: "operator-1",
      });
      expect(result.models.map((entry) => entry.modelId)).toEqual([
        "gpt-disabled",
        "gpt-fetched",
        "gpt-manual",
        "gpt-manual-disabled",
        "gpt-new-fetched",
        "gpt-new-manual",
      ]);
      const row = (modelId: string) => storage.state.models.get(`prov-platform\u0000${modelId}`);
      // Fetched refresh keeps availability untouched.
      expect(row("gpt-disabled")).toMatchObject({
        source: "fetched",
        available: false,
        displayName: "Disabled GPT",
        lastSeenAt: NOW,
      });
      // Fetched selection never touches a manual row.
      expect(row("gpt-manual")).toMatchObject({
        source: "manual",
        available: true,
        displayName: "Manual GPT",
        lastSeenAt: null,
        updatedAt: T0,
      });
      // Manual selection is insert-only: a disabled manual row stays disabled; a fetched row keeps
      // its source.
      expect(row("gpt-manual-disabled")).toMatchObject({
        source: "manual",
        available: false,
        lastSeenAt: null,
        updatedAt: T0,
      });
      expect(row("gpt-fetched")).toMatchObject({
        source: "fetched",
        available: true,
        displayName: "Fetched GPT",
        updatedAt: T0,
      });
      expect(row("gpt-new-fetched")).toMatchObject({
        source: "fetched",
        available: true,
        lastSeenAt: NOW,
      });
      expect(row("gpt-new-manual")).toMatchObject({
        source: "manual",
        available: true,
        lastSeenAt: null,
      });
      expect(storage.state.credentials.size).toBe(1);
    });

    it("stores nothing when the provider rejects the draft key", async () => {
      const fetch = (async () =>
        new Response(JSON.stringify({ error: "invalid key" }), {
          status: 401,
          headers: { "content-type": "application/json" },
        })) as unknown as typeof fetch;
      const { service, storage, vault } = makeService(existingSeed, { fetch });
      const verification = vi.fn();
      expect(
        await codeOf(
          service.createPlatformCredentialSetup({
            body: {
              providerId: "prov-platform",
              credential: credentialSetup(),
              models: [{ modelId: "gpt-new", source: "fetched" }],
              verification: "required",
            },
            actorId: "operator-1",
            onVerification: verification,
          }),
        ),
      ).toBe("LLM_CREDENTIAL_REJECTED");
      expect(verification).not.toHaveBeenCalled();
      expect(await vault.get("noname/platform/llm/id-1")).toBeNull();
      expect(storage.state.credentials.size).toBe(0);
      expect(storage.state.models.size).toBe(existingModels.length);
    });

    it("does not reach storage when Vault is unconfigured", async () => {
      const { fetch } = recordingFetch(["gpt-new"]);
      const { service, storage } = makeService(existingSeed, {
        fetch,
        vault: createVaultSecretStore(null),
      });
      const insert = vi.spyOn(storage, "insertCredentialSetup");
      expect(
        await codeOf(
          service.createPlatformCredentialSetup({
            body: {
              providerId: "prov-platform",
              credential: credentialSetup(),
              models: [{ modelId: "gpt-new", source: "fetched" }],
              verification: "required",
            },
            actorId: "operator-1",
          }),
        ),
      ).toBe("LLM_VAULT_UNCONFIGURED");
      expect(insert).not.toHaveBeenCalled();
      expect(storage.state.credentials.size).toBe(0);
      expect(storage.state.models.size).toBe(existingModels.length);
    });

    it("retires the Vault secret and leaves no credential/model changes when the transaction fails", async () => {
      const { fetch } = recordingFetch(["gpt-new"]);
      const { service, storage, vault } = makeService(existingSeed, { fetch });
      vi.spyOn(storage, "insertCredentialSetup").mockRejectedValueOnce(
        new Error("injected credential setup transaction failure"),
      );
      const verification = vi.fn();
      await expect(
        service.createPlatformCredentialSetup({
          body: {
            providerId: "prov-platform",
            credential: credentialSetup(),
            models: [{ modelId: "gpt-new", source: "fetched" }],
            verification: "required",
          },
          actorId: "operator-1",
          onVerification: verification,
        }),
      ).rejects.toThrow("injected credential setup transaction failure");
      expect(verification).not.toHaveBeenCalled();
      expect(await vault.get("noname/platform/llm/id-1")).toBeNull();
      expect(storage.state.credentials.size).toBe(0);
      expect(storage.state.models.size).toBe(existingModels.length);
    });

    it("keeps the committed credential/models and Vault secret when DTO mapping fails after commit", async () => {
      const { fetch } = recordingFetch(["gpt-new"]);
      const { service, storage, vault } = makeService(existingSeed, { fetch });
      const insert = storage.insertCredentialSetup.bind(storage);
      vi.spyOn(storage, "insertCredentialSetup").mockImplementation(async (write) => {
        const stored = await insert(write);
        return {
          ...stored,
          models: stored.models.map((entry) => ({ ...entry, modelId: undefined as never })),
        };
      });
      await expect(
        service.createPlatformCredentialSetup({
          body: {
            providerId: "prov-platform",
            credential: credentialSetup(),
            // Two rows so the response mapping's sort actually compares a model with the
            // injected undefined modelId and throws after the transaction committed.
            models: [
              { modelId: "gpt-new", source: "fetched" },
              { modelId: "gpt-new-2", source: "fetched" },
            ],
            verification: "required",
          },
          actorId: "operator-1",
        }),
      ).rejects.toThrow();
      expect(storage.state.credentials.size).toBe(1);
      expect(storage.state.models.size).toBe(existingModels.length + 2);
      expect(await vault.get("noname/platform/llm/id-1")).toEqual({
        apiKey: "sk-provider-setup-123456",
      });
    });

    it("L120: skip mode validates the existing provider base URL, verification profile, catalogue policy and selection before any write", async () => {
      const fetch = vi.fn(async () => {
        throw new Error("the provider endpoint must not be called when verification is skipped");
      }) as unknown as typeof fetch;
      const badProvider = provider({
        id: "prov-bad",
        name: "Bad Platform",
        baseUrl: "https://user:pass@api.openai.com/v1",
      });
      const badProfileProvider = provider({
        id: "prov-bad-profile",
        name: "Bad Profile Platform",
        baseUrl: "https://api.openai.com/v1",
        capabilities: {
          verification: { method: "authenticated-endpoint", path: "//evil.example" },
        },
      });
      const { service, storage, vault } = makeService(
        {
          providers: [existingProvider, badProvider, badProfileProvider, ORG_GATEWAY],
          models: [
            ...existingModels,
            model("prov-bad", "gpt-a"),
            model("prov-bad-profile", "gpt-a"),
          ],
        },
        { fetch },
      );
      const run = (body: {
        providerId?: string;
        credential?: Record<string, unknown>;
        models?: unknown[];
      }) =>
        codeOf(
          service.createPlatformCredentialSetup({
            body: {
              providerId: body.providerId ?? "prov-platform",
              credential: credentialSetup(body.credential),
              models: body.models ?? [{ modelId: "gpt-new", source: "fetched" }],
              verification: "skip",
            } as never,
            actorId: "operator-1",
          }),
        );
      // A stored provider with an invalid base URL is rejected on skip even without an endpoint call.
      expect(await run({ providerId: "prov-bad" })).toBe("LLM_CREDENTIAL_INVALID");
      // A stored provider with a malformed verification profile is rejected too; skip validates
      // the profile locally instead of resolving it only inside an endpoint call.
      expect(await run({ providerId: "prov-bad-profile" })).toBe("LLM_CREDENTIAL_INVALID");
      expect(await run({ credential: { defaultModel: { modelId: "gpt-missing" } } })).toBe(
        "LLM_MODEL_NOT_FOUND",
      );
      expect(
        await run({
          credential: {
            defaultModel: { modelId: "gpt-a" },
            modelAllowlist: [{ modelId: "gpt-new" }],
          },
        }),
      ).toBe("LLM_MODEL_NOT_ALLOWED");
      expect(await run({ models: [] })).toBe("LLM_INVALID_SELECTION");
      expect(await run({ models: [{ modelId: "gpt-new" }, { modelId: "gpt-new" }] })).toBe(
        "LLM_INVALID_SELECTION",
      );
      expect(await run({ models: [{ modelId: "gpt-new", source: "catalog" }] })).toBe(
        "LLM_INVALID_SELECTION",
      );
      expect(await run({ credential: { apiKey: "short" } })).toBe("LLM_CREDENTIAL_INVALID");
      expect(fetch).not.toHaveBeenCalled();
      expect(storage.state.credentials.size).toBe(0);
      expect(storage.state.models.size).toBe(existingModels.length + 2);
      expect(await vault.get("noname/platform/llm/id-1")).toBeNull();
      // Positive control: a valid skip request succeeds without any endpoint call (the parent's
      // required path would call the failing endpoint and fail here).
      const setup = await service.createPlatformCredentialSetup({
        body: {
          providerId: "prov-platform",
          credential: credentialSetup(),
          models: [{ modelId: "gpt-new", source: "fetched" }],
          verification: "skip",
        },
        actorId: "operator-1",
      });
      expect(fetch).not.toHaveBeenCalled();
      expect(setup.credential.id).toBe("id-1");
      expect(await vault.get("noname/platform/llm/id-1")).toEqual({
        apiKey: "sk-provider-setup-123456",
      });
    });

    it("L120: skip mode stores the key in Vault and commits credential/models atomically without calling the endpoint or onVerification", async () => {
      const fetch = vi.fn(async () => {
        throw new Error("the provider endpoint must not be called when verification is skipped");
      }) as unknown as typeof fetch;
      const { service, storage, vault } = makeService(existingSeed, { fetch });
      const verification = vi.fn();
      const skippedKey = "sk-would-be-rejected-if-tested-1234";
      const setup = await service.createPlatformCredentialSetup({
        body: {
          providerId: "prov-platform",
          credential: credentialSetup({ apiKey: skippedKey }),
          models: [
            { modelId: "gpt-new", displayName: "GPT New", source: "fetched" },
            { modelId: "gpt-manual-skip", displayName: "Manual Skip", source: "manual" },
          ],
          verification: "skip",
        },
        actorId: "operator-1",
        onVerification: verification,
      });
      expect(fetch).not.toHaveBeenCalled();
      expect(verification).not.toHaveBeenCalled();
      expect(setup.credential).toMatchObject({
        id: "id-1",
        providerId: "prov-platform",
        scope: "platform",
        orgId: null,
        label: "Draft key",
        defaultModel: { providerId: "prov-platform", modelId: "gpt-a" },
      });
      expect(JSON.stringify(setup)).not.toContain(skippedKey);
      expect(setup.models.map((entry) => entry.modelId)).toEqual(["gpt-manual-skip", "gpt-new"]);
      expect(await vault.get("noname/platform/llm/id-1")).toEqual({ apiKey: skippedKey });
      expect(storage.state.providers.size).toBe(2);
      expect(storage.state.credentials.size).toBe(1);
      expect(storage.state.models.size).toBe(existingModels.length + 2);
    });

    it("L120: skip mode still rolls back the Vault secret and writes no rows when the transaction fails", async () => {
      const { fetch, calls } = recordingFetch(["gpt-new"]);
      const { service, storage, vault } = makeService(existingSeed, { fetch });
      const put = vi.spyOn(vault, "put");
      const retire = vi.spyOn(vault, "retire");
      vi.spyOn(storage, "insertCredentialSetup").mockRejectedValueOnce(
        new Error("injected credential setup transaction failure"),
      );
      const verification = vi.fn();
      await expect(
        service.createPlatformCredentialSetup({
          body: {
            providerId: "prov-platform",
            credential: credentialSetup(),
            models: [{ modelId: "gpt-new", source: "fetched" }],
            verification: "skip",
          },
          actorId: "operator-1",
          onVerification: verification,
        }),
      ).rejects.toThrow("injected credential setup transaction failure");
      expect(calls).toEqual([]);
      expect(verification).not.toHaveBeenCalled();
      expect(put).toHaveBeenCalledWith("noname/platform/llm/id-1", {
        apiKey: "sk-provider-setup-123456",
      });
      expect(retire).toHaveBeenCalledWith("noname/platform/llm/id-1");
      expect(await vault.get("noname/platform/llm/id-1")).toBeNull();
      expect(storage.state.credentials.size).toBe(0);
      expect(storage.state.models.size).toBe(existingModels.length);
    });
  });
});

async function vaultGet(vault: LlmVaultPort, path: string) {
  return vault.get(path);
}

async function vaultPut(vault: LlmVaultPort, path: string, apiKey: string) {
  await vault.put(path, { apiKey });
}

void credential;
void platformOrgPolicy;

describe("manage platform provider models (Manage models)", () => {
  it("applies a desired available set: inserts selected new rows, enables and disables existing rows, never deletes", async () => {
    const { service, storage } = makeService();
    const first = await service.managePlatformProviderModels({
      providerId: "prov-openai",
      actorId: "operator-1",
      body: {
        models: [
          { modelId: "gpt-a", source: "fetched" },
          { modelId: "gpt-b", source: "fetched" },
          { modelId: "gpt-new", displayName: "New", source: "fetched" },
        ],
        availableModelIds: ["gpt-a", "gpt-new"],
      },
    });
    expect(first.models.map((row) => [row.modelId, row.available])).toEqual([
      ["gpt-a", true],
      ["gpt-b", false],
      ["gpt-new", true],
    ]);
    const second = await service.managePlatformProviderModels({
      providerId: "prov-openai",
      actorId: "operator-1",
      body: {
        models: [{ modelId: "gpt-manual", displayName: "Manual", source: "manual" }],
        availableModelIds: ["gpt-b", "gpt-manual"],
      },
    });
    expect(second.models.map((row) => [row.modelId, row.available, row.source])).toEqual([
      ["gpt-a", false, "fetched"],
      ["gpt-b", true, "fetched"],
      ["gpt-manual", true, "manual"],
      ["gpt-new", false, "fetched"],
    ]);
    // Never deleted: every row still exists in the catalogue.
    expect(storage.state.models.has("prov-openai\u0000gpt-new")).toBe(true);
  });

  it("rejects a desired new model that is not among the candidates", async () => {
    const { service } = makeService();
    await expect(
      service.managePlatformProviderModels({
        providerId: "prov-openai",
        actorId: "operator-1",
        body: { models: [], availableModelIds: ["not-a-candidate"] },
      }),
    ).rejects.toMatchObject({ code: "LLM_MODEL_NOT_FOUND" });
  });
});
