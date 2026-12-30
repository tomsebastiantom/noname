import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiFailureError } from "../../lib/api";
import { ADMIN_STATE } from "../admin-state";

const mocks = vi.hoisted(() => ({
  fetchLlmProviders: vi.fn(),
  fetchLlmCredentials: vi.fn(),
  fetchLlmCredentialModelRefresh: vi.fn(),
  fetchLlmModels: vi.fn(),
  fetchLlmOrgPolicy: vi.fn(),
  fetchLlmEffectivePolicy: vi.fn(),
  fetchLlmMemberPolicy: vi.fn(),
  fetchLlmUsage: vi.fn(),
  saveLlmOrgPolicy: vi.fn(),
  saveLlmMemberPolicy: vi.fn(),
  createLlmProvider: vi.fn(),
  updateLlmProvider: vi.fn(),
  createLlmCredential: vi.fn(),
  updateLlmCredential: vi.fn(),
  rotateLlmCredential: vi.fn(),
  setLlmCredentialLifecycle: vi.fn(),
  testLlmCredential: vi.fn(),
  previewLlmProviderModels: vi.fn(),
  importLlmProviderModels: vi.fn(),
  refreshLlmCredentialModels: vi.fn(),
  addLlmModel: vi.fn(),
  setLlmModelAvailability: vi.fn(),
  fetchTeamUsers: vi.fn(),
  fetchPlatformLlmProviders: vi.fn(),
  fetchPlatformLlmCredentials: vi.fn(),
  fetchPlatformLlmCredentialModelRefresh: vi.fn(),
  fetchPlatformLlmModels: vi.fn(),
  fetchPlatformLlmPolicy: vi.fn(),
  fetchSelectableLlmOrgs: vi.fn(),
  fetchPlatformOrgPolicy: vi.fn(),
  fetchPlatformOrgEffectivePolicy: vi.fn(),
  fetchPlatformLlmUsage: vi.fn(),
  savePlatformLlmPolicy: vi.fn(),
  savePlatformOrgPolicy: vi.fn(),
  deletePlatformOrgPolicy: vi.fn(),
  updatePlatformLlmProvider: vi.fn(),
  createPlatformLlmCredential: vi.fn(),
  updatePlatformLlmCredential: vi.fn(),
  updatePlatformLlmCredentialGovernance: vi.fn(),
  setPlatformLlmCredentialStatus: vi.fn(),
  rotatePlatformLlmCredential: vi.fn(),
  revokePlatformLlmCredential: vi.fn(),
  testPlatformLlmCredential: vi.fn(),
  refreshPlatformLlmCredentialModels: vi.fn(),
  addPlatformLlmModel: vi.fn(),
  setPlatformLlmModelAvailability: vi.fn(),
  previewPlatformLlmProviderSetup: vi.fn(),
  createPlatformLlmProviderSetup: vi.fn(),
  createPlatformLlmCredentialSetup: vi.fn(),
}));

vi.mock("../../auth/llm-settings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../auth/llm-settings")>();
  return {
    ...actual,
    fetchLlmProviders: mocks.fetchLlmProviders,
    fetchLlmCredentials: mocks.fetchLlmCredentials,
    fetchLlmCredentialModelRefresh: mocks.fetchLlmCredentialModelRefresh,
    fetchLlmModels: mocks.fetchLlmModels,
    fetchLlmOrgPolicy: mocks.fetchLlmOrgPolicy,
    fetchLlmEffectivePolicy: mocks.fetchLlmEffectivePolicy,
    fetchLlmMemberPolicy: mocks.fetchLlmMemberPolicy,
    fetchLlmUsage: mocks.fetchLlmUsage,
    saveLlmOrgPolicy: mocks.saveLlmOrgPolicy,
    saveLlmMemberPolicy: mocks.saveLlmMemberPolicy,
    createLlmProvider: mocks.createLlmProvider,
    updateLlmProvider: mocks.updateLlmProvider,
    createLlmCredential: mocks.createLlmCredential,
    updateLlmCredential: mocks.updateLlmCredential,
    rotateLlmCredential: mocks.rotateLlmCredential,
    setLlmCredentialLifecycle: mocks.setLlmCredentialLifecycle,
    testLlmCredential: mocks.testLlmCredential,
    previewLlmProviderModels: mocks.previewLlmProviderModels,
    importLlmProviderModels: mocks.importLlmProviderModels,
    refreshLlmCredentialModels: mocks.refreshLlmCredentialModels,
    addLlmModel: mocks.addLlmModel,
    setLlmModelAvailability: mocks.setLlmModelAvailability,
  };
});

vi.mock("../../auth/platform-llm-settings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../auth/platform-llm-settings")>();
  return {
    ...actual,
    fetchPlatformLlmProviders: mocks.fetchPlatformLlmProviders,
    fetchPlatformLlmCredentials: mocks.fetchPlatformLlmCredentials,
    fetchPlatformLlmCredentialModelRefresh: mocks.fetchPlatformLlmCredentialModelRefresh,
    fetchPlatformLlmModels: mocks.fetchPlatformLlmModels,
    fetchPlatformLlmPolicy: mocks.fetchPlatformLlmPolicy,
    fetchSelectableLlmOrgs: mocks.fetchSelectableLlmOrgs,
    fetchPlatformOrgPolicy: mocks.fetchPlatformOrgPolicy,
    fetchPlatformOrgEffectivePolicy: mocks.fetchPlatformOrgEffectivePolicy,
    fetchPlatformLlmUsage: mocks.fetchPlatformLlmUsage,
    savePlatformLlmPolicy: mocks.savePlatformLlmPolicy,
    savePlatformOrgPolicy: mocks.savePlatformOrgPolicy,
    deletePlatformOrgPolicy: mocks.deletePlatformOrgPolicy,
    updatePlatformLlmProvider: mocks.updatePlatformLlmProvider,
    createPlatformLlmCredential: mocks.createPlatformLlmCredential,
    updatePlatformLlmCredential: mocks.updatePlatformLlmCredential,
    updatePlatformLlmCredentialGovernance: mocks.updatePlatformLlmCredentialGovernance,
    setPlatformLlmCredentialStatus: mocks.setPlatformLlmCredentialStatus,
    rotatePlatformLlmCredential: mocks.rotatePlatformLlmCredential,
    revokePlatformLlmCredential: mocks.revokePlatformLlmCredential,
    testPlatformLlmCredential: mocks.testPlatformLlmCredential,
    refreshPlatformLlmCredentialModels: mocks.refreshPlatformLlmCredentialModels,
    addPlatformLlmModel: mocks.addPlatformLlmModel,
    setPlatformLlmModelAvailability: mocks.setPlatformLlmModelAvailability,
    previewPlatformLlmProviderSetup: mocks.previewPlatformLlmProviderSetup,
    createPlatformLlmProviderSetup: mocks.createPlatformLlmProviderSetup,
    createPlatformLlmCredentialSetup: mocks.createPlatformLlmCredentialSetup,
  };
});

vi.mock("../../auth/team-users", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../auth/team-users")>();
  return { ...actual, fetchTeamUsers: mocks.fetchTeamUsers };
});

import { llmActions } from "./llm";
import { platformLlmActions } from "./platform-llm";

const STATE = ADMIN_STATE.integrations.llm;
const PLATFORM = ADMIN_STATE.platformLlm;

const POLICY = {
  orgId: "org-1",
  defaultModel: null,
  allowedModels: null,
  limits: {},
  defaultCredentialId: null,
  defaultCredentialPerProvider: {},
  userDefaults: {},
  agentTypeOverrides: {},
  channelOverrides: {},
  allowPlatformFallback: false,
  alertThresholds: null,
  updatedBy: null,
  updatedAt: null,
};
const EFFECTIVE = {};
const USAGE = {
  items: [{ id: "u2" }],
  nextCursor: "c2",
  summary: { orgId: "org-1", period: "2026-12", total: { tokensTotal: 1, runs: 1 } },
};
const USAGE_OWN = {
  items: [{ id: "u-own" }],
  nextCursor: null,
  summary: { orgId: "org-1", period: "2026-12", total: { tokensTotal: 5, runs: 2 } },
};
const PLATFORM_POLICY = {
  defaultModel: null,
  defaultCredentialId: null,
  allowedModels: null,
  allowedProviders: null,
  limitDefaults: {},
  hardCaps: {},
  userDefaults: {},
  alertThresholds: null,
  updatedBy: null,
  updatedAt: null,
};
const ORG = {
  orgId: "org-1",
  slug: "acme",
  status: "active",
  provisioningState: "ready",
  excludedReason: null,
  isPlatform: false,
};
const ORG_TWO = { ...ORG, orgId: "org-2", slug: "beta" };

type Harness = { state: Record<string, unknown>; setState: (path: string, value: unknown) => void };
function harness(): Harness {
  const state: Record<string, unknown> = {};
  return {
    state,
    setState: (path, value) => {
      state[path] = value;
    },
  };
}

function refreshAttempt(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    providerId: "prov-1",
    credentialId: "cred-1",
    status: "queued",
    retryable: false,
    fetched: null,
    markedUnavailable: null,
    error: null,
    acceptedAt: "2026-12-23T10:00:00.000Z",
    updatedAt: "2026-12-23T10:00:00.000Z",
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.fetchLlmProviders.mockResolvedValue([]);
  mocks.fetchLlmCredentials.mockResolvedValue([]);
  mocks.fetchLlmModels.mockResolvedValue([]);
  mocks.fetchLlmOrgPolicy.mockResolvedValue(POLICY);
  mocks.fetchLlmEffectivePolicy.mockResolvedValue(EFFECTIVE);
  mocks.fetchTeamUsers.mockResolvedValue({ items: [], nextCursor: null });
  mocks.fetchLlmUsage.mockResolvedValue(USAGE);
  mocks.importLlmProviderModels.mockResolvedValue([]);
  mocks.addLlmModel.mockResolvedValue({ id: "model-manual" });
  mocks.saveLlmOrgPolicy.mockResolvedValue(POLICY);
  mocks.saveLlmMemberPolicy.mockResolvedValue({ orgId: "org-1", userId: "user-1", limits: {} });
  mocks.fetchPlatformLlmProviders.mockResolvedValue([]);
  mocks.fetchPlatformLlmCredentials.mockResolvedValue([]);
  mocks.fetchPlatformLlmModels.mockResolvedValue([]);
  mocks.fetchPlatformLlmPolicy.mockResolvedValue(PLATFORM_POLICY);
  mocks.fetchSelectableLlmOrgs.mockResolvedValue([ORG, ORG_TWO]);
  mocks.fetchPlatformOrgPolicy.mockResolvedValue(null);
  mocks.fetchPlatformOrgEffectivePolicy.mockResolvedValue(EFFECTIVE);
  mocks.fetchPlatformLlmUsage.mockResolvedValue(USAGE);
  mocks.savePlatformOrgPolicy.mockResolvedValue({ orgId: "org-1" });
  mocks.savePlatformLlmPolicy.mockResolvedValue(PLATFORM_POLICY);
  mocks.refreshLlmCredentialModels.mockResolvedValue(
    refreshAttempt({ status: "succeeded", fetched: 2, markedUnavailable: 0 }),
  );
  mocks.fetchLlmCredentialModelRefresh.mockResolvedValue(
    refreshAttempt({ status: "succeeded", fetched: 2, markedUnavailable: 0 }),
  );
  mocks.refreshPlatformLlmCredentialModels.mockResolvedValue(
    refreshAttempt({ status: "succeeded", fetched: 2, markedUnavailable: 0 }),
  );
  mocks.fetchPlatformLlmCredentialModelRefresh.mockResolvedValue(
    refreshAttempt({ status: "succeeded", fetched: 2, markedUnavailable: 0 }),
  );
});

describe("tenant AI console actions", () => {
  it("loads the console with one unfiltered org usage page used for both the view and key remaining", async () => {
    const { state, setState } = harness();
    await llmActions.loadLlmSettings({}, setState);

    expect(state[STATE.loading]).toBe(false);
    expect(state[STATE.error]).toBeNull();
    expect(state[STATE.loaded]).toMatchObject({
      providers: [],
      policy: POLICY,
      effective: EFFECTIVE,
    });
    expect(state[STATE.usage]).toMatchObject({
      scope: "org",
      period: "2026-12",
      items: [{ id: "u2" }],
      nextCursor: "c2",
      index: 0,
    });
    expect(state[STATE.keySummary]).toMatchObject({
      period: "2026-12",
      summary: USAGE.summary,
    });
    expect(state[STATE.keySummaryError]).toBeNull();
    expect(mocks.fetchLlmUsage).toHaveBeenCalledTimes(1);
    expect(mocks.fetchLlmUsage).toHaveBeenCalledWith({ scope: "org" });
  });

  it("keeps the unfiltered org summary for key remaining when the view loads a filtered/own page", async () => {
    const { state, setState } = harness();
    mocks.fetchLlmUsage.mockImplementation(
      async (query: { scope?: string; credentialId?: string }) =>
        query.scope === "own" || query.credentialId ? USAGE_OWN : USAGE,
    );
    await llmActions.loadLlmSettings({ usageScope: "own", usageCredentialId: "cred-a" }, setState);

    expect(mocks.fetchLlmUsage).toHaveBeenNthCalledWith(1, {
      scope: "own",
      credentialId: "cred-a",
    });
    expect(mocks.fetchLlmUsage).toHaveBeenNthCalledWith(2, { scope: "org" });
    expect(state[STATE.usage]).toMatchObject({ scope: "own", credentialId: "cred-a" });
    // The key summary is the unfiltered org page, never the filtered one.
    expect(state[STATE.keySummary]).toMatchObject({ summary: USAGE.summary });
  });

  it("changes the usage filter without touching the key summary", async () => {
    const { state, setState } = harness();
    await llmActions.loadLlmSettings({}, setState);
    const before = state[STATE.keySummary];
    mocks.fetchLlmUsage.mockResolvedValueOnce(USAGE_OWN);

    await llmActions.loadLlmUsage({ scope: "own", credentialId: "cred-a" }, setState);

    expect(state[STATE.usage]).toMatchObject({ scope: "own", credentialId: "cred-a" });
    expect(state[STATE.keySummary]).toBe(before);
    expect(mocks.fetchLlmUsage).toHaveBeenCalledTimes(2);
  });

  it("reports an unavailable key summary instead of pretending every capped key is unspent", async () => {
    const { state, setState } = harness();
    mocks.fetchLlmUsage.mockRejectedValueOnce(
      new ApiFailureError("usage unavailable", "LLM_USAGE_UNAVAILABLE", 503),
    );
    await llmActions.loadLlmSettings({}, setState);

    expect(state[STATE.usageError]).toContain("LLM_USAGE_UNAVAILABLE");
    expect(state[STATE.usage]).toBeNull();
    expect(state[STATE.keySummary]).toBeNull();
    expect(state[STATE.keySummaryError]).toContain("LLM_USAGE_UNAVAILABLE");
  });

  it("reports roster read failures and truncation instead of swallowing them", async () => {
    const { state, setState } = harness();
    mocks.fetchTeamUsers.mockRejectedValueOnce(new ApiFailureError("forbidden", "FORBIDDEN", 403));
    await llmActions.loadLlmSettings({}, setState);
    expect(state[STATE.loaded]).toMatchObject({
      members: [],
      membersError: "FORBIDDEN: forbidden",
      membersTruncated: false,
    });

    mocks.fetchTeamUsers.mockReset();
    mocks.fetchTeamUsers
      .mockResolvedValueOnce({ items: [{ userId: "u1" }], nextCursor: "page-2" })
      .mockResolvedValue({ items: [{ userId: "u2" }], nextCursor: "more" });
    await llmActions.loadLlmSettings({}, setState);
    const loaded = state[STATE.loaded] as {
      members: Array<{ userId: string }>;
      membersTruncated: boolean;
    };
    expect(loaded.members.map((m) => m.userId)).toEqual(expect.arrayContaining(["u1", "u2"]));
    expect(loaded.membersTruncated).toBe(true);
  });

  it("surfaces an all-or-nothing refusal with its typed code (the form shows CODE: message)", async () => {
    mocks.saveLlmOrgPolicy.mockRejectedValueOnce(
      new ApiFailureError("model not allowed", "LLM_MODEL_NOT_ALLOWED", 400),
    );
    const { state, setState } = harness();
    await expect(
      llmActions.saveLlmOrgPolicy(
        { patch: { defaultModel: { providerId: "p", modelId: "m" } }, clear: ["allowedModels"] },
        setState,
      ),
    ).rejects.toThrow("LLM_MODEL_NOT_ALLOWED: model not allowed");
    expect(state[STATE.notice]).toBeUndefined();
  });

  it("applies top-level clears as explicit nulls and keeps nested nulls intact", async () => {
    const { state, setState } = harness();
    await llmActions.saveLlmOrgPolicy(
      {
        patch: {
          limits: { monthlyTokens: null, runTokens: 500 },
          defaultCredentialPerProvider: { "prov-1": null },
        },
        clear: ["defaultModel", "allowedModels", "defaultCredentialId", "alertThresholds"],
      },
      setState,
    );

    expect(mocks.saveLlmOrgPolicy).toHaveBeenCalledWith({
      limits: { monthlyTokens: null, runTokens: 500 },
      defaultCredentialPerProvider: { "prov-1": null },
      defaultModel: null,
      allowedModels: null,
      defaultCredentialId: null,
      alertThresholds: null,
    });
    expect(state[STATE.notice]).toEqual({ kind: "policySaved" });
  });

  it("passes an invalid nested value through to the strict server schema (no silent normalization)", async () => {
    mocks.saveLlmOrgPolicy.mockRejectedValueOnce(
      new ApiFailureError("Invalid org policy", "VALIDATION_ERROR", 400),
    );
    const { setState } = harness();
    const invalidBody = {
      userLimits: { "user-1": { monthlyTokens: "5000" } },
      limits: { monthlyTokens: "5000" },
    };
    await expect(llmActions.saveLlmOrgPolicy({ patch: invalidBody }, setState)).rejects.toThrow(
      "VALIDATION_ERROR: Invalid org policy",
    );
    expect(mocks.saveLlmOrgPolicy).toHaveBeenCalledWith(invalidBody);
  });

  it("saves member policy with clears and stores the returned policy", async () => {
    const { state, setState } = harness();
    await llmActions.saveLlmMemberPolicy(
      {
        userId: "user-1",
        patch: { limits: { monthlyTokens: 1000 } },
        clear: ["allowedModels", "defaultModel", "defaultCredentialId"],
      },
      setState,
    );

    expect(mocks.saveLlmMemberPolicy).toHaveBeenCalledWith("user-1", {
      limits: { monthlyTokens: 1000 },
      allowedModels: null,
      defaultModel: null,
      defaultCredentialId: null,
    });
    expect(state[STATE.memberPolicy]).toMatchObject({ userId: "user-1" });
    expect(state[STATE.notice]).toEqual({ kind: "memberPolicySaved" });
  });

  it("continues usage with the explicit period and returns to the previous page", async () => {
    const { state, setState } = harness();
    await llmActions.loadLlmUsage({ scope: "org" }, setState);
    mocks.fetchLlmUsage.mockResolvedValueOnce({
      ...USAGE,
      items: [{ id: "u1" }],
      nextCursor: null,
    });

    await llmActions.nextLlmUsagePage({}, setState, state);
    expect(mocks.fetchLlmUsage).toHaveBeenLastCalledWith({
      scope: "org",
      period: "2026-12",
      cursor: "c2",
    });
    expect(state[STATE.usage]).toMatchObject({
      items: [{ id: "u1" }],
      nextCursor: null,
      index: 1,
      cursors: [null, "c2"],
    });

    mocks.fetchLlmUsage.mockResolvedValueOnce({ ...USAGE, nextCursor: "c2" });
    await llmActions.previousLlmUsagePage({}, setState, state);
    expect(mocks.fetchLlmUsage).toHaveBeenLastCalledWith({ scope: "org", period: "2026-12" });
    expect(state[STATE.usage]).toMatchObject({ index: 0, nextCursor: "c2" });
  });

  it("records a credential test outcome with the typed code on failure", async () => {
    const { state, setState } = harness();
    mocks.testLlmCredential.mockRejectedValueOnce(
      new ApiFailureError("vault unreachable", "LLM_VAULT_UNAVAILABLE", 503),
    );
    await llmActions.testLlmCredential({ credentialId: "cred-1" }, setState);
    expect(state[STATE.testResult]).toMatchObject({
      credentialId: "cred-1",
      ok: false,
      error: "LLM_VAULT_UNAVAILABLE: vault unreachable",
    });
  });

  it("records a successful credential test with latency and model count", async () => {
    const { state, setState } = harness();
    mocks.testLlmCredential.mockResolvedValueOnce({
      ok: true,
      providerId: "prov-1",
      providerKind: "openai_compatible",
      baseUrl: null,
      latencyMs: 42,
      models: [{ modelId: "gpt-a", displayName: "GPT A" }],
    });
    await llmActions.testLlmCredential({ credentialId: "cred-1" }, setState);
    expect(state[STATE.testResult]).toMatchObject({
      credentialId: "cred-1",
      ok: true,
      latencyMs: 42,
      modelCount: 1,
    });
  });

  it("stores a read-only provider model preview and sends the draft key", async () => {
    const { state, setState } = harness();
    mocks.previewLlmProviderModels.mockResolvedValueOnce({
      ok: true,
      providerId: "prov-1",
      providerKind: "openai_compatible",
      baseUrl: null,
      latencyMs: 17,
      models: [{ modelId: "m1", displayName: "M1" }],
    });
    await llmActions.previewLlmProviderModels(
      { providerId: "prov-1", apiKey: "sk-draft-12345" },
      setState,
    );
    expect(mocks.previewLlmProviderModels).toHaveBeenCalledWith("prov-1", "sk-draft-12345");
    expect(state[STATE.modelPreview]).toMatchObject({
      providerId: "prov-1",
      models: [{ modelId: "m1", displayName: "M1" }],
      latencyMs: 17,
    });
  });

  it("imports fetched models in one batch before creating the key", async () => {
    const { state, setState } = harness();
    mocks.importLlmProviderModels.mockResolvedValueOnce([{ id: "model-fetched-one" }]);
    mocks.createLlmCredential.mockResolvedValueOnce({ id: "cred-new" });
    await llmActions.createLlmCredential(
      {
        providerId: "prov-1",
        label: "New key",
        apiKey: "sk-draft-12345",
        importModels: [{ modelId: "fetched-one", displayName: "Fetched One" }],
        modelAllowlist: [{ providerId: "prov-1", modelId: "fetched-one" }],
        defaultModel: { providerId: "prov-1", modelId: "fetched-one" },
      },
      setState,
    );
    expect(mocks.importLlmProviderModels).toHaveBeenCalledTimes(1);
    expect(mocks.importLlmProviderModels).toHaveBeenCalledWith("prov-1", {
      models: [{ modelId: "fetched-one", displayName: "Fetched One" }],
    });
    expect(mocks.addLlmModel).not.toHaveBeenCalled();
    // The catalogue rows exist before the create body is validated, and every selected ref is sent
    // in that one create call (no post-create refresh/PATCH window).
    expect(mocks.createLlmCredential).toHaveBeenCalledWith({
      providerId: "prov-1",
      label: "New key",
      apiKey: "sk-draft-12345",
      modelAllowlist: [{ providerId: "prov-1", modelId: "fetched-one" }],
      defaultModel: { providerId: "prov-1", modelId: "fetched-one" },
    });
    expect(mocks.refreshLlmCredentialModels).not.toHaveBeenCalled();
    expect(mocks.updateLlmCredential).not.toHaveBeenCalled();
    expect(state[STATE.notice]).toEqual({ kind: "credentialCreated" });
  });

  it("leaves no credential behind when the batch import fails", async () => {
    const { setState } = harness();
    mocks.importLlmProviderModels.mockRejectedValueOnce(
      new ApiFailureError("not owned", "LLM_PROVIDER_NOT_FOUND", 404),
    );
    await expect(
      llmActions.createLlmCredential(
        {
          providerId: "prov-1",
          label: "New key",
          apiKey: "sk-draft-12345",
          importModels: [{ modelId: "fetched-one", displayName: "Fetched One" }],
          modelAllowlist: [{ providerId: "prov-1", modelId: "fetched-one" }],
        },
        setState,
      ),
    ).rejects.toThrow("LLM_PROVIDER_NOT_FOUND: not owned");
    expect(mocks.importLlmProviderModels).toHaveBeenCalledWith("prov-1", {
      models: [{ modelId: "fetched-one", displayName: "Fetched One" }],
    });
    expect(mocks.addLlmModel).not.toHaveBeenCalled();
    expect(mocks.createLlmCredential).not.toHaveBeenCalled();
  });

  it("imports the batch even when the credential create then fails (only retirable fetched rows remain)", async () => {
    const { setState } = harness();
    mocks.importLlmProviderModels.mockResolvedValueOnce([{ id: "model-fetched-one" }]);
    mocks.createLlmCredential.mockRejectedValueOnce(
      new ApiFailureError("credential rejected", "LLM_CREDENTIAL_INVALID", 400),
    );
    await expect(
      llmActions.createLlmCredential(
        {
          providerId: "prov-1",
          label: "New key",
          apiKey: "sk-draft-12345",
          importModels: [{ modelId: "fetched-one", displayName: "Fetched One" }],
          modelAllowlist: [{ providerId: "prov-1", modelId: "fetched-one" }],
        },
        setState,
      ),
    ).rejects.toThrow("LLM_CREDENTIAL_INVALID");
    expect(mocks.importLlmProviderModels).toHaveBeenCalledTimes(1);
    expect(mocks.addLlmModel).not.toHaveBeenCalled();
    expect(mocks.refreshLlmCredentialModels).not.toHaveBeenCalled();
  });

  it("exposes importLlmProviderModels as a catalog action that reloads the console", async () => {
    const { state, setState } = harness();
    mocks.importLlmProviderModels.mockResolvedValueOnce([{ id: "model-1" }]);
    await llmActions.importLlmProviderModels(
      { providerId: "prov-1", models: [{ modelId: "fetched-one", displayName: "Fetched One" }] },
      setState,
    );
    expect(mocks.importLlmProviderModels).toHaveBeenCalledWith("prov-1", {
      models: [{ modelId: "fetched-one", displayName: "Fetched One" }],
    });
    expect(state[STATE.notice]).toEqual({ kind: "modelsImported", count: 1 });
  });
});

describe("platform LLM actions", () => {
  it("loads the platform console and auto-selects the first selectable organization", async () => {
    const { state, setState } = harness();
    await platformLlmActions.loadPlatformLlm({}, setState);

    expect(state[PLATFORM.loading]).toBe(false);
    expect(state[PLATFORM.loaded]).toMatchObject({ policy: PLATFORM_POLICY, orgs: [ORG, ORG_TWO] });
    expect(state[PLATFORM.org]).toMatchObject({ orgId: "org-1", policy: null });
    expect(mocks.fetchPlatformLlmUsage).toHaveBeenCalledWith({ orgId: "org-1" });
    expect(state[PLATFORM.orgUsage]).toMatchObject({ orgId: "org-1", period: "2026-12" });
  });

  it("preserves the selected organization across Refresh", async () => {
    const { state, setState } = harness();
    await platformLlmActions.loadPlatformOrgLlm({ orgId: "org-2" }, setState);
    expect(state[PLATFORM.org]).toMatchObject({ orgId: "org-2" });

    await platformLlmActions.loadPlatformLlm({ orgId: "org-2" }, setState);

    expect(state[PLATFORM.org]).toMatchObject({ orgId: "org-2", policy: null });
    expect(mocks.fetchPlatformOrgPolicy).toHaveBeenLastCalledWith("org-2");
    expect(mocks.fetchPlatformLlmUsage).toHaveBeenLastCalledWith({ orgId: "org-2" });
  });

  it("falls back to the first selectable org when the requested org is no longer selectable", async () => {
    const { state, setState } = harness();
    await platformLlmActions.loadPlatformLlm({ orgId: "org-gone" }, setState);
    expect(state[PLATFORM.org]).toMatchObject({ orgId: "org-1" });
  });

  it("applies per-org override clears as explicit nulls and reloads the org view", async () => {
    const { state, setState } = harness();
    await platformLlmActions.savePlatformOrgLlmPolicy(
      {
        orgId: "org-1",
        patch: {
          enabled: true,
          limits: { monthlyTokens: 500 },
          userLimits: { "user-1": null },
          allowedModels: [{ providerId: "p", modelId: "m" }],
        },
        clear: [
          "fundingOverride",
          "defaultModel",
          "allowedProviders",
          "credentialIds",
          "trialEnd",
          "expiresAt",
          "reason",
          "alertThresholds",
        ],
      },
      setState,
    );

    expect(mocks.savePlatformOrgPolicy).toHaveBeenCalledWith("org-1", {
      enabled: true,
      limits: { monthlyTokens: 500 },
      userLimits: { "user-1": null },
      allowedModels: [{ providerId: "p", modelId: "m" }],
      fundingOverride: null,
      defaultModel: null,
      allowedProviders: null,
      credentialIds: null,
      trialEnd: null,
      expiresAt: null,
      reason: null,
      alertThresholds: null,
    });
    expect(mocks.fetchPlatformOrgPolicy).toHaveBeenCalledWith("org-1");
    expect(state[PLATFORM.notice]).toEqual({ kind: "orgPolicySaved" });
  });

  it("passes invalid nested userLimits straight to the strict server schema (400 surfaced, never dropped)", async () => {
    mocks.savePlatformOrgPolicy.mockRejectedValueOnce(
      new ApiFailureError("Invalid org override", "VALIDATION_ERROR", 400),
    );
    const { setState } = harness();
    const invalid = {
      enabled: true,
      userLimits: { "user-1": { monthlyTokens: "5000", typoKey: 1 } },
    };
    await expect(
      platformLlmActions.savePlatformOrgLlmPolicy({ orgId: "org-1", patch: invalid }, setState),
    ).rejects.toThrow("VALIDATION_ERROR: Invalid org override");
    expect(mocks.savePlatformOrgPolicy).toHaveBeenCalledWith("org-1", invalid);
  });

  it("reports a per-org 404 with its code instead of a save success", async () => {
    mocks.savePlatformOrgPolicy.mockRejectedValueOnce(
      new ApiFailureError("Organization not found", "NOT_FOUND", 404),
    );
    const { state, setState } = harness();
    await expect(
      platformLlmActions.savePlatformOrgLlmPolicy(
        { orgId: "org-gone", patch: { enabled: false } },
        setState,
      ),
    ).rejects.toThrow("NOT_FOUND: Organization not found");
    expect(state[PLATFORM.notice]).toBeUndefined();
  });

  it("reloads the selected org override/effective/usage after a platform key mutation and resets the usage filter", async () => {
    const { state, setState } = harness();
    await platformLlmActions.loadPlatformLlm({}, setState);
    // Simulate a filtered usage view before the mutation.
    state[PLATFORM.orgUsage] = {
      ...(state[PLATFORM.orgUsage] as Record<string, unknown>),
      credentialId: "cred-plat",
    };
    mocks.fetchPlatformOrgPolicy.mockClear();
    mocks.fetchPlatformOrgEffectivePolicy.mockClear();
    mocks.fetchPlatformLlmUsage.mockClear();

    await platformLlmActions.createPlatformLlmCredential(
      {
        providerId: "prov-plat",
        label: "Key two",
        apiKey: "sk-platform-123456",
        funding: "platform",
      },
      setState,
      state,
    );

    expect(mocks.fetchPlatformOrgPolicy).toHaveBeenCalledWith("org-1");
    expect(mocks.fetchPlatformOrgEffectivePolicy).toHaveBeenCalledWith("org-1");
    // The org reload fetches the first usage page with no credential filter (derived select resets).
    expect(mocks.fetchPlatformLlmUsage).toHaveBeenCalledWith({ orgId: "org-1" });
    expect(state[PLATFORM.notice]).toEqual({ kind: "credentialCreated" });
  });

  it("paginates per-org usage with the explicit period and org id", async () => {
    const { state, setState } = harness();
    await platformLlmActions.loadPlatformLlm({}, setState);
    mocks.fetchPlatformLlmUsage.mockResolvedValueOnce({
      ...USAGE,
      items: [{ id: "u1" }],
      nextCursor: null,
    });

    await platformLlmActions.nextPlatformOrgUsagePage({}, setState, state);
    expect(mocks.fetchPlatformLlmUsage).toHaveBeenLastCalledWith({
      orgId: "org-1",
      period: "2026-12",
      cursor: "c2",
    });
    expect(state[PLATFORM.orgUsage]).toMatchObject({ index: 1, nextCursor: null });
  });

  it("sets the platform default credential through the platform policy", async () => {
    const { state, setState } = harness();
    await platformLlmActions.setPlatformLlmDefaultCredential(
      { credentialId: "cred-plat" },
      setState,
      {},
    );
    expect(mocks.savePlatformLlmPolicy).toHaveBeenCalledWith({ defaultCredentialId: "cred-plat" });
    expect(state[PLATFORM.notice]).toEqual({ kind: "defaultCredentialSet" });
  });

  it("records a platform credential test failure with its typed code", async () => {
    const { state, setState } = harness();
    mocks.testPlatformLlmCredential.mockRejectedValueOnce(
      new ApiFailureError("endpoint refused", "LLM_PROVIDER_ENDPOINT_FAILED", 503),
    );
    await platformLlmActions.testPlatformLlmCredential({ credentialId: "cred-plat" }, setState);
    expect(state[PLATFORM.testResult]).toMatchObject({
      credentialId: "cred-plat",
      ok: false,
      error: "LLM_PROVIDER_ENDPOINT_FAILED: endpoint refused",
    });
  });

  it("previews a draft platform provider key and stores only the listing, never the key", async () => {
    mocks.previewPlatformLlmProviderSetup.mockResolvedValueOnce({
      ok: true,
      credentialVerified: true,
      verificationMethod: "models-endpoint",
      baseUrl: "https://api.example/v1",
      latencyMs: 12,
      models: [{ modelId: "m1", displayName: "Model One" }],
    });
    const { state, setState } = harness();
    await platformLlmActions.previewPlatformLlmProviderSetup(
      {
        provider: {
          name: "New provider",
          kind: "openai_compatible",
          baseUrl: "https://api.example/v1",
        },
        apiKey: "sk-draft-12345",
      },
      setState,
    );
    expect(mocks.previewPlatformLlmProviderSetup).toHaveBeenCalledWith({
      provider: {
        name: "New provider",
        kind: "openai_compatible",
        baseUrl: "https://api.example/v1",
      },
      apiKey: "sk-draft-12345",
    });
    expect(state[PLATFORM.setupPreview]).toMatchObject({
      providerId: null,
      credentialVerified: true,
      verificationMethod: "models-endpoint",
      latencyMs: 12,
      models: [{ modelId: "m1", displayName: "Model One" }],
    });
    expect(Object.keys(state[PLATFORM.setupPreview] as object).sort()).toEqual([
      "credentialVerified",
      "latencyMs",
      "loadedAt",
      "models",
      "providerId",
      "verificationMethod",
    ]);
    expect(JSON.stringify(state[PLATFORM.setupPreview])).not.toContain("sk-draft");
  });

  it("previews an existing platform provider key by provider id", async () => {
    mocks.previewPlatformLlmProviderSetup.mockResolvedValueOnce({
      ok: true,
      credentialVerified: false,
      verificationMethod: "none",
      baseUrl: "https://api.openai.com/v1",
      latencyMs: 20,
      models: [{ modelId: "gpt-a", displayName: "GPT A" }],
    });
    const { state, setState } = harness();
    await platformLlmActions.previewPlatformLlmProviderSetup(
      { providerId: "prov-plat", apiKey: "sk-draft-12345" },
      setState,
    );
    expect(mocks.previewPlatformLlmProviderSetup).toHaveBeenCalledWith({
      providerId: "prov-plat",
      apiKey: "sk-draft-12345",
    });
    expect(state[PLATFORM.setupPreview]).toMatchObject({
      providerId: "prov-plat",
      credentialVerified: false,
      verificationMethod: "none",
      models: [{ modelId: "gpt-a", displayName: "GPT A" }],
    });
    expect(Object.keys(state[PLATFORM.setupPreview] as object).sort()).toEqual([
      "credentialVerified",
      "latencyMs",
      "loadedAt",
      "models",
      "providerId",
      "verificationMethod",
    ]);
  });

  it("surfaces a preview failure without writing preview state", async () => {
    mocks.previewPlatformLlmProviderSetup.mockRejectedValueOnce(
      new ApiFailureError("bad key", "LLM_CREDENTIAL_REJECTED", 401),
    );
    const { state, setState } = harness();
    await expect(
      platformLlmActions.previewPlatformLlmProviderSetup(
        {
          provider: { name: "New provider", kind: "openai_compatible" },
          apiKey: "sk-draft-12345",
        },
        setState,
      ),
    ).rejects.toThrow("LLM_CREDENTIAL_REJECTED: bad key");
    expect(state[PLATFORM.setupPreview]).toBeUndefined();
  });

  it("creates the platform provider setup atomically and refreshes the selected org", async () => {
    mocks.createPlatformLlmProviderSetup.mockResolvedValueOnce({
      provider: { id: "prov-new" },
      credential: { id: "cred-new" },
      models: [],
    });
    const { state, setState } = harness();
    await platformLlmActions.loadPlatformLlm({}, setState);
    mocks.fetchPlatformOrgPolicy.mockClear();
    mocks.fetchPlatformOrgEffectivePolicy.mockClear();
    await platformLlmActions.createPlatformLlmProviderSetup(
      {
        provider: { name: "New provider", kind: "anthropic" },
        credential: {
          label: "Key",
          apiKey: "sk-new-123456",
          trial: true,
          expiresAt: "2026-12-31T00:00:00.000Z",
          limits: { monthlyTokens: 500 },
          defaultModel: { modelId: "m1" },
          modelAllowlist: [{ modelId: "m1" }],
        },
        models: [
          { modelId: "m1", displayName: "Model One" },
          { modelId: "m2", displayName: "Manual Two", source: "manual" },
        ],
      },
      setState,
      state,
    );
    expect(mocks.createPlatformLlmProviderSetup).toHaveBeenCalledWith({
      provider: { name: "New provider", kind: "anthropic" },
      credential: {
        label: "Key",
        apiKey: "sk-new-123456",
        trial: true,
        expiresAt: "2026-12-31T00:00:00.000Z",
        limits: { monthlyTokens: 500 },
        defaultModel: { modelId: "m1" },
        modelAllowlist: [{ modelId: "m1" }],
      },
      models: [
        { modelId: "m1", displayName: "Model One", source: "fetched" },
        { modelId: "m2", displayName: "Manual Two", source: "manual" },
      ],
      verification: "required",
    });
    expect(state[PLATFORM.notice]).toEqual({ kind: "providerSetupCreated" });
    expect(mocks.fetchPlatformOrgPolicy).toHaveBeenCalledWith("org-1");
    expect(mocks.fetchPlatformOrgEffectivePolicy).toHaveBeenCalledWith("org-1");
  });

  it("creates an existing-provider credential setup atomically and refreshes the selected org", async () => {
    mocks.createPlatformLlmCredentialSetup.mockResolvedValueOnce({
      credential: { id: "cred-new" },
      models: [],
    });
    const { state, setState } = harness();
    await platformLlmActions.loadPlatformLlm({}, setState);
    mocks.fetchPlatformOrgPolicy.mockClear();
    mocks.fetchPlatformOrgEffectivePolicy.mockClear();
    await platformLlmActions.createPlatformLlmCredentialSetup(
      {
        providerId: "prov-plat",
        credential: {
          label: "Key",
          apiKey: "sk-new-123456",
          trial: false,
          defaultModel: { modelId: "m1" },
          modelAllowlist: [{ modelId: "m1" }],
        },
        models: [
          { modelId: "m1", displayName: "Model One", source: "fetched" },
          { modelId: "local-model", source: "manual" },
        ],
      },
      setState,
      state,
    );
    expect(mocks.createPlatformLlmCredentialSetup).toHaveBeenCalledWith({
      providerId: "prov-plat",
      credential: {
        label: "Key",
        apiKey: "sk-new-123456",
        trial: false,
        defaultModel: { modelId: "m1" },
        modelAllowlist: [{ modelId: "m1" }],
      },
      models: [
        { modelId: "m1", displayName: "Model One", source: "fetched" },
        { modelId: "local-model", source: "manual" },
      ],
      verification: "required",
    });
    expect(mocks.createPlatformLlmCredential).not.toHaveBeenCalled();
    expect(state[PLATFORM.notice]).toEqual({ kind: "credentialCreated" });
    expect(mocks.fetchPlatformOrgPolicy).toHaveBeenCalledWith("org-1");
    expect(mocks.fetchPlatformOrgEffectivePolicy).toHaveBeenCalledWith("org-1");
  });

  it("passes an explicit verification skip through both setup actions", async () => {
    mocks.createPlatformLlmProviderSetup.mockResolvedValueOnce({
      provider: { id: "prov-skip" },
      credential: { id: "cred-skip" },
      models: [],
    });
    mocks.createPlatformLlmCredentialSetup.mockResolvedValueOnce({
      credential: { id: "cred-skip" },
      models: [],
    });
    const { state, setState } = harness();
    await platformLlmActions.createPlatformLlmProviderSetup(
      {
        provider: { name: "Skip provider", kind: "openai_compatible" },
        credential: {
          label: "Key",
          apiKey: "sk-skip-123456",
          trial: false,
          defaultModel: { modelId: "m1" },
          modelAllowlist: null,
        },
        models: [{ modelId: "m1", source: "manual" }],
        verification: "skip",
      },
      setState,
      state,
    );
    expect(mocks.createPlatformLlmProviderSetup).toHaveBeenCalledWith({
      provider: { name: "Skip provider", kind: "openai_compatible" },
      credential: {
        label: "Key",
        apiKey: "sk-skip-123456",
        trial: false,
        defaultModel: { modelId: "m1" },
        modelAllowlist: null,
      },
      models: [{ modelId: "m1", source: "manual" }],
      verification: "skip",
    });
    await platformLlmActions.createPlatformLlmCredentialSetup(
      {
        providerId: "prov-plat",
        credential: {
          label: "Key",
          apiKey: "sk-skip-123456",
          trial: false,
          defaultModel: { modelId: "m1" },
          modelAllowlist: null,
        },
        models: [{ modelId: "m1", source: "manual" }],
        verification: "skip",
      },
      setState,
      state,
    );
    expect(mocks.createPlatformLlmCredentialSetup).toHaveBeenCalledWith({
      providerId: "prov-plat",
      credential: {
        label: "Key",
        apiKey: "sk-skip-123456",
        trial: false,
        defaultModel: { modelId: "m1" },
        modelAllowlist: null,
      },
      models: [{ modelId: "m1", source: "manual" }],
      verification: "skip",
    });
    expect(state[PLATFORM.notice]).toEqual({ kind: "credentialCreated" });
  });

  it("propagates a credential setup failure without reporting a success notice", async () => {
    mocks.createPlatformLlmCredentialSetup.mockRejectedValueOnce(
      new ApiFailureError("key rejected", "LLM_CREDENTIAL_REJECTED", 401),
    );
    const { state, setState } = harness();
    await expect(
      platformLlmActions.createPlatformLlmCredentialSetup(
        {
          providerId: "prov-plat",
          credential: {
            label: "Key",
            apiKey: "sk-new-123456",
            trial: false,
            defaultModel: null,
            modelAllowlist: null,
          },
          models: [{ modelId: "m1" }],
        },
        setState,
        state,
      ),
    ).rejects.toThrow("LLM_CREDENTIAL_REJECTED: key rejected");
    expect(state[PLATFORM.notice]).toBeUndefined();
  });

  it("propagates a setup conflict without reporting a success notice", async () => {
    mocks.createPlatformLlmProviderSetup.mockRejectedValueOnce(
      new ApiFailureError("Provider exists", "LLM_PROVIDER_CONFLICT", 409),
    );
    const { state, setState } = harness();
    await expect(
      platformLlmActions.createPlatformLlmProviderSetup(
        {
          provider: { name: "Duplicate", kind: "openai_compatible" },
          credential: {
            label: "Key",
            apiKey: "sk-new-123456",
            trial: false,
            defaultModel: null,
            modelAllowlist: null,
          },
          models: [{ modelId: "m1" }],
        },
        setState,
        state,
      ),
    ).rejects.toThrow("LLM_PROVIDER_CONFLICT: Provider exists");
    expect(state[PLATFORM.notice]).toBeUndefined();
  });
});

describe("LLM model refresh async reconciliation (D-044)", () => {
  it("tenant: a 202 queued refresh polls the attempt read and reports the real applied counts", async () => {
    mocks.refreshLlmCredentialModels.mockResolvedValueOnce(refreshAttempt({ status: "queued" }));
    mocks.fetchLlmCredentialModelRefresh.mockResolvedValueOnce(
      refreshAttempt({ status: "running" }),
    );
    mocks.fetchLlmCredentialModelRefresh.mockResolvedValueOnce(
      refreshAttempt({ status: "succeeded", fetched: 7, markedUnavailable: 3 }),
    );
    const { state, setState } = harness();
    await llmActions.refreshLlmCredentialModels({ credentialId: "cred-1" }, setState);
    expect(mocks.fetchLlmCredentialModelRefresh).toHaveBeenCalledTimes(2);
    expect(mocks.fetchLlmModels).toHaveBeenCalled();
    expect(state[STATE.notice]).toEqual({
      kind: "modelsRefreshed",
      fetched: 7,
      markedUnavailable: 3,
    });
  });

  it("tenant: a 503 on the refresh POST reconciles through the attempt read instead of reporting nothing happened", async () => {
    mocks.refreshLlmCredentialModels.mockRejectedValueOnce(
      new ApiFailureError("Upstream unavailable", "origin_timeout", 503),
    );
    mocks.fetchLlmCredentialModelRefresh.mockResolvedValueOnce(
      refreshAttempt({ status: "succeeded", fetched: 4, markedUnavailable: 1 }),
    );
    const { state, setState } = harness();
    await llmActions.refreshLlmCredentialModels({ credentialId: "cred-1" }, setState);
    expect(mocks.fetchLlmCredentialModelRefresh).toHaveBeenCalledWith("cred-1");
    expect(mocks.fetchLlmModels).toHaveBeenCalled();
    expect(state[STATE.notice]).toEqual({
      kind: "modelsRefreshed",
      fetched: 4,
      markedUnavailable: 1,
    });
  });

  it("tenant: an ambiguous 503 with no readable attempt reloads models and shows a truthful reconciled notice", async () => {
    mocks.refreshLlmCredentialModels.mockRejectedValueOnce(
      new ApiFailureError("Upstream unavailable", "origin_timeout", 503),
    );
    mocks.fetchLlmCredentialModelRefresh.mockRejectedValueOnce(
      new ApiFailureError("No attempt", "NOT_FOUND", 404),
    );
    const { state, setState } = harness();
    await llmActions.refreshLlmCredentialModels({ credentialId: "cred-1" }, setState);
    expect(mocks.fetchLlmModels).toHaveBeenCalled();
    expect(state[STATE.notice]).toEqual({ kind: "modelsRefreshReconciled" });
  });

  it("tenant: an explicit LLM_MODEL_REFRESH_UNAVAILABLE is surfaced, not swallowed into a reconcile", async () => {
    mocks.refreshLlmCredentialModels.mockRejectedValueOnce(
      new ApiFailureError(
        "The model refresh queue is unavailable",
        "LLM_MODEL_REFRESH_UNAVAILABLE",
        503,
      ),
    );
    const { state, setState } = harness();
    await expect(
      llmActions.refreshLlmCredentialModels({ credentialId: "cred-1" }, setState),
    ).rejects.toThrow("LLM_MODEL_REFRESH_UNAVAILABLE: The model refresh queue is unavailable");
    expect(mocks.fetchLlmCredentialModelRefresh).not.toHaveBeenCalled();
    expect(mocks.fetchLlmModels).not.toHaveBeenCalled();
    expect(state[STATE.notice]).toBeNull();
  });

  it("tenant: a failed attempt reloads the list and surfaces the retryable failure (no spin)", async () => {
    mocks.refreshLlmCredentialModels.mockResolvedValueOnce(refreshAttempt({ status: "queued" }));
    mocks.fetchLlmCredentialModelRefresh.mockResolvedValueOnce(
      refreshAttempt({
        status: "failed",
        retryable: true,
        error: "LLM_CREDENTIAL_REJECTED: bad key",
      }),
    );
    const { state, setState } = harness();
    await expect(
      llmActions.refreshLlmCredentialModels({ credentialId: "cred-1" }, setState),
    ).rejects.toThrow("LLM_CREDENTIAL_REJECTED: bad key (retryable)");
    expect(mocks.fetchLlmModels).toHaveBeenCalled();
    expect(state[STATE.notice]).toBeNull();
  });

  it("tenant: test and preview record the verification outcome for truthful UI copy", async () => {
    mocks.testLlmCredential.mockResolvedValueOnce({
      ok: true,
      credentialVerified: false,
      verificationMethod: "none",
      providerId: "prov-org",
      providerKind: "openai_compatible",
      baseUrl: "https://llm.example/v1",
      latencyMs: 9,
      models: [{ modelId: "m1", displayName: null }],
    });
    mocks.previewLlmProviderModels.mockResolvedValueOnce({
      ok: true,
      credentialVerified: true,
      verificationMethod: "authenticated-endpoint",
      providerId: "prov-org",
      providerKind: "openai_compatible",
      baseUrl: "https://llm.example/v1",
      latencyMs: 9,
      models: [{ modelId: "m1", displayName: null }],
    });
    const { state, setState } = harness();
    await llmActions.testLlmCredential({ credentialId: "cred-1" }, setState);
    expect(state[STATE.testResult]).toMatchObject({
      credentialId: "cred-1",
      ok: true,
      credentialVerified: false,
      verificationMethod: "none",
    });
    await llmActions.previewLlmProviderModels(
      { providerId: "prov-org", apiKey: "sk-draft-123456" },
      setState,
    );
    expect(state[STATE.modelPreview]).toMatchObject({
      providerId: "prov-org",
      credentialVerified: true,
      verificationMethod: "authenticated-endpoint",
    });
  });

  it("platform parity: 503 refresh reconciles through the platform attempt read and notice", async () => {
    mocks.refreshPlatformLlmCredentialModels.mockRejectedValueOnce(
      new ApiFailureError("Upstream unavailable", "origin_timeout", 503),
    );
    mocks.fetchPlatformLlmCredentialModelRefresh.mockResolvedValueOnce(
      refreshAttempt({ status: "succeeded", fetched: 5, markedUnavailable: 2 }),
    );
    const { state, setState } = harness();
    await platformLlmActions.loadPlatformLlm({}, setState);
    mocks.fetchPlatformLlmModels.mockClear();
    await platformLlmActions.refreshPlatformLlmCredentialModels(
      { credentialId: "cred-plat" },
      setState,
      state,
    );
    expect(mocks.fetchPlatformLlmCredentialModelRefresh).toHaveBeenCalledWith("cred-plat");
    expect(mocks.fetchPlatformLlmModels).toHaveBeenCalled();
    expect(state[PLATFORM.notice]).toEqual({
      kind: "modelsRefreshed",
      fetched: 5,
      markedUnavailable: 2,
    });
  });

  it("platform parity: 202 queued polls the platform attempt and surfaces a failed state", async () => {
    mocks.refreshPlatformLlmCredentialModels.mockResolvedValueOnce(
      refreshAttempt({ status: "queued" }),
    );
    mocks.fetchPlatformLlmCredentialModelRefresh.mockResolvedValueOnce(
      refreshAttempt({ status: "failed", retryable: true, error: "queue stalled" }),
    );
    const { state, setState } = harness();
    await expect(
      platformLlmActions.refreshPlatformLlmCredentialModels(
        { credentialId: "cred-plat" },
        setState,
        state,
      ),
    ).rejects.toThrow("queue stalled (retryable)");
    expect(mocks.fetchPlatformLlmModels).toHaveBeenCalled();
  });
});
