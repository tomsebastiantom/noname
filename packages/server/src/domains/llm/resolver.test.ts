import { describe, expect, it } from "vitest";
import { createMemoryVault } from "./adapters/vault";
import { createLlmCredentialResolver } from "./resolver";
import { createLlmSelection } from "./selection";
import {
  byokCredential,
  createMemoryLlmStorage,
  credential,
  model,
  NOW,
  orgPolicy,
  platformPolicy,
  provider,
  ref,
} from "./testing/fixtures";

/**
 * Review S4: the gateway re-resolves credentials on every model call. The selection context (funding
 * path, user, agent type, channel) must be pinned into that call; otherwise an org with BYOK +
 * platform keys and no BYOK default selects platform at run start but re-resolves to BYOK at call
 * time (tenant key charged while admission/attribution was computed for platform).
 */

const OPENAI = provider({ id: "prov-openai", name: "OpenAI" });
const gptA = ref("prov-openai", "gpt-a");
const gptB = ref("prov-openai", "gpt-b");

async function setup() {
  const storage = createMemoryLlmStorage({
    providers: [OPENAI],
    models: [model("prov-openai", "gpt-a"), model("prov-openai", "gpt-b")],
    platformPolicy: platformPolicy({ defaultModel: gptA, allowedModels: [gptA, gptB] }),
    orgPolicy: orgPolicy({ allowedModels: [gptA, gptB], allowPlatformFallback: true }),
    credentials: [
      credential({ id: "cred-plat-openai", providerId: "prov-openai", label: "Platform OpenAI" }),
      byokCredential({ id: "cred-byok-a", providerId: "prov-openai", label: "Org BYOK" }),
    ],
  });
  const vault = createMemoryVault();
  await vault.put("noname/platform/llm/cred-plat-openai", { apiKey: "sk-platform" });
  await vault.put("noname/orgs/org-1/llm/cred-byok-a", { apiKey: "sk-byok" });
  const selection = createLlmSelection({ storage, now: () => NOW });
  const resolver = createLlmCredentialResolver({ selection, vault });
  return { storage, selection, resolver };
}

describe("gateway credential resolver: pinned funding path (S4)", () => {
  it("keeps platform funding at call time even though BYOK also offers the selected model", async () => {
    const { selection, resolver } = await setup();
    // No BYOK default + allowPlatformFallback → initial selection picks the platform default gpt-a.
    const selected = await selection.resolveRunSelection({
      orgId: "org-1",
      userId: "user-1",
      agentType: "site_builder",
      channel: "worker",
    });
    expect(selected.path).toBe("platform");
    expect(selected.funding).toBe("platform");
    expect(selected.model).toEqual(gptA);

    // Without the pinned funding the call-time re-resolution would switch to BYOK (old behavior).
    const unpinned = await resolver.resolve({ orgId: "org-1", model: selected.model });
    expect(unpinned.ok).toBe(true);
    if (unpinned.ok) {
      // BYOK is first (the mismatch: the run was selected as platform); platform is only a fallback.
      expect(unpinned.credentials.map((entry) => entry.credentialId)).toEqual([
        "cred-byok-a",
        "cred-plat-openai",
      ]);
      expect(unpinned.credentials[0]?.funding).toBe("tenant");
      expect(unpinned.credentials[0]?.apiKey).toBe("sk-byok");
    }

    // With the pinned selection context, the call resolves the platform credential.
    const pinned = await resolver.resolve({
      orgId: "org-1",
      model: selected.model,
      funding: selected.funding ?? undefined,
      userId: selected.userId ?? undefined,
      agentType: selected.agentType ?? undefined,
      channel: selected.channel ?? undefined,
    });
    expect(pinned.ok).toBe(true);
    if (pinned.ok) {
      expect(pinned.credentials.map((entry) => entry.credentialId)).toEqual(["cred-plat-openai"]);
      expect(pinned.credentials[0]).toMatchObject({ funding: "platform", apiKey: "sk-platform" });
    }
  });

  it("keeps BYOK candidates first and appends platform candidates for call-time fallback", async () => {
    const { resolver } = await setup();
    const resolved = await resolver.resolve({ orgId: "org-1", model: gptA, funding: "tenant" });
    expect(resolved.ok).toBe(true);
    if (resolved.ok) {
      expect(resolved.credentials.map((entry) => entry.credentialId)).toEqual([
        "cred-byok-a",
        "cred-plat-openai",
      ]);
      expect(resolved.credentials.map((entry) => entry.funding)).toEqual(["tenant", "platform"]);
      expect(resolved.credentials.map((entry) => entry.apiKey)).toEqual(["sk-byok", "sk-platform"]);
    }
  });

  it("still re-checks state at call time (a revoked pinned credential fails typed, not silently)", async () => {
    const { storage, selection, resolver } = await setup();
    const selected = await selection.resolveRunSelection({ orgId: "org-1" });
    expect(selected.path).toBe("platform");
    // Revoke the platform credential after selection: the pinned call-time re-resolution fails typed
    // (it does not silently keep using the old credential or switch to BYOK).
    await storage.updateCredential("cred-plat-openai", { status: "revoked" }, NOW);
    const resolved = await resolver.resolve({
      orgId: "org-1",
      model: selected.model,
      funding: "platform",
    });
    expect(resolved.ok).toBe(false);
    if (!resolved.ok) expect(resolved.error.llmCode).toBe("LLM_CREDENTIAL_REVOKED");
  });

  it("rejects a legacy org-scoped provider row with a private base URL at resolution time (SSRF, round 2 P0-A)", async () => {
    const legacy = provider({
      id: "prov-legacy",
      scope: "org",
      orgId: "org-1",
      name: "Legacy org gateway",
      baseUrl: "https://127.0.0.1/v1",
    });
    const legacyModel = ref("prov-legacy", "legacy-m");
    const storage = createMemoryLlmStorage({
      providers: [legacy],
      models: [model("prov-legacy", "legacy-m")],
      orgPolicy: orgPolicy({ defaultModel: legacyModel, allowedModels: [legacyModel] }),
      credentials: [
        byokCredential({
          id: "cred-legacy",
          providerId: "prov-legacy",
          vaultPath: "noname/orgs/org-1/llm/cred-legacy",
        }),
      ],
    });
    const vault = createMemoryVault();
    await vault.put("noname/orgs/org-1/llm/cred-legacy", { apiKey: "sk-legacy" });
    const selection = createLlmSelection({ storage, now: () => NOW });
    const resolver = createLlmCredentialResolver({ selection, vault });
    // Selection still includes the provider (policy does not validate URLs), so the resolver is the
    // last line of defense: it must reject the legacy/out-of-band private target before any call.
    const resolved = await resolver.resolve({
      orgId: "org-1",
      model: legacyModel,
      funding: "tenant",
    });
    expect(resolved.ok).toBe(false);
    if (!resolved.ok) {
      expect(resolved.error.llmCode).toBe("LLM_CREDENTIAL_INVALID");
      expect(resolved.error.details).toMatchObject({ field: "baseUrl" });
    }
  });

  it("still allows a platform-scoped self-hosted http gateway at resolution time", async () => {
    const selfHosted = provider({
      id: "prov-self",
      scope: "platform",
      orgId: null,
      name: "Self-hosted LiteLLM",
      baseUrl: "http://litellm.internal:4000/v1",
    });
    const selfModel = ref("prov-self", "self-m");
    const storage = createMemoryLlmStorage({
      providers: [selfHosted],
      models: [model("prov-self", "self-m")],
      platformPolicy: platformPolicy({ defaultModel: selfModel, allowedModels: [selfModel] }),
      credentials: [
        credential({
          id: "cred-self",
          providerId: "prov-self",
          vaultPath: "noname/platform/llm/cred-self",
        }),
      ],
    });
    const vault = createMemoryVault();
    await vault.put("noname/platform/llm/cred-self", { apiKey: "sk-self" });
    const selection = createLlmSelection({ storage, now: () => NOW });
    const resolver = createLlmCredentialResolver({ selection, vault });
    const resolved = await resolver.resolve({
      orgId: "org-1",
      model: selfModel,
      funding: "platform",
    });
    expect(resolved.ok).toBe(true);
    if (resolved.ok) {
      expect(resolved.credentials[0]).toMatchObject({
        credentialId: "cred-self",
        providerScope: "platform",
        baseUrl: "http://litellm.internal:4000/v1",
      });
    }
  });
});
