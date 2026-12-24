import { beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_STATE } from "../admin-state";

const mocks = vi.hoisted(() => ({
  fetchLlmProviders: vi.fn(),
  fetchLlmCredentials: vi.fn(),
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
  refreshLlmCredentialModels: vi.fn(),
  addLlmModel: vi.fn(),
  setLlmModelAvailability: vi.fn(),
  fetchTeamUsers: vi.fn(),
  fetchPlatformLlmProviders: vi.fn(),
  fetchPlatformLlmCredentials: vi.fn(),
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
  createPlatformLlmProvider: vi.fn(),
}));

vi.mock("../../auth/llm-settings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../auth/llm-settings")>();
  return {
    ...actual,
    fetchLlmProviders: mocks.fetchLlmProviders,
    fetchLlmCredentials: mocks.fetchLlmCredentials,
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
    createPlatformLlmProvider: mocks.createPlatformLlmProvider,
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

beforeEach(() => {
  vi.clearAllMocks();
  mocks.fetchLlmProviders.mockResolvedValue([]);
  mocks.fetchLlmCredentials.mockResolvedValue([]);
  mocks.fetchLlmModels.mockResolvedValue([]);
  mocks.fetchLlmOrgPolicy.mockResolvedValue(POLICY);
  mocks.fetchLlmEffectivePolicy.mockResolvedValue(EFFECTIVE);
  mocks.fetchTeamUsers.mockResolvedValue({ items: [], nextCursor: null });
  mocks.fetchLlmUsage.mockResolvedValue(USAGE);
  mocks.saveLlmOrgPolicy.mockResolvedValue(POLICY);
  mocks.saveLlmMemberPolicy.mockResolvedValue({ orgId: "org-1", userId: "user-1", limits: {} });
  mocks.fetchPlatformLlmProviders.mockResolvedValue([]);
  mocks.fetchPlatformLlmCredentials.mockResolvedValue([]);
  mocks.fetchPlatformLlmModels.mockResolvedValue([]);
  mocks.fetchPlatformLlmPolicy.mockResolvedValue(PLATFORM_POLICY);
  mocks.fetchSelectableLlmOrgs.mockResolvedValue([ORG]);
  mocks.fetchPlatformOrgPolicy.mockResolvedValue(null);
  mocks.fetchPlatformOrgEffectivePolicy.mockResolvedValue(EFFECTIVE);
  mocks.fetchPlatformLlmUsage.mockResolvedValue(USAGE);
  mocks.savePlatformOrgPolicy.mockResolvedValue({ orgId: "org-1" });
});

describe("tenant AI & LLM actions", () => {
  it("loads the console and the first org usage page", async () => {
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
    expect(mocks.fetchLlmUsage).toHaveBeenCalledWith({ scope: "org" });
  });

  it("surfaces an all-or-nothing policy refusal by throwing (the form shows the server message)", async () => {
    mocks.saveLlmOrgPolicy.mockRejectedValueOnce(new Error("LLM_MODEL_NOT_ALLOWED: default"));
    const { state, setState } = harness();
    await expect(
      llmActions.saveLlmOrgPolicy(
        { patch: { defaultModel: { providerId: "p", modelId: "m" } }, clear: ["allowedModels"] },
        setState,
      ),
    ).rejects.toThrow(/LLM_MODEL_NOT_ALLOWED/);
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

  it("records a credential test outcome as data, including a typed failure", async () => {
    const { state, setState } = harness();
    mocks.testLlmCredential.mockRejectedValueOnce(new Error("LLM_VAULT_UNAVAILABLE"));
    await llmActions.testLlmCredential({ credentialId: "cred-1" }, setState);
    expect(state[STATE.testResult]).toMatchObject({
      credentialId: "cred-1",
      ok: false,
      error: "LLM_VAULT_UNAVAILABLE",
    });
  });
});

describe("platform LLM actions", () => {
  it("loads the platform console and auto-selects the first selectable organization", async () => {
    const { state, setState } = harness();
    await platformLlmActions.loadPlatformLlm({}, setState);

    expect(state[PLATFORM.loading]).toBe(false);
    expect(state[PLATFORM.loaded]).toMatchObject({ policy: PLATFORM_POLICY, orgs: [ORG] });
    expect(state[PLATFORM.org]).toMatchObject({ orgId: "org-1", policy: null });
    expect(mocks.fetchPlatformLlmUsage).toHaveBeenCalledWith({ orgId: "org-1" });
    expect(state[PLATFORM.orgUsage]).toMatchObject({ orgId: "org-1", period: "2026-12" });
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

  it("reports a per-org 404 as an org error instead of a save success", async () => {
    mocks.savePlatformOrgPolicy.mockRejectedValueOnce(new Error("Organization not found"));
    const { state, setState } = harness();
    await expect(
      platformLlmActions.savePlatformOrgLlmPolicy(
        { orgId: "org-gone", patch: { enabled: false } },
        setState,
      ),
    ).rejects.toThrow(/not found/);
    expect(state[PLATFORM.notice]).toBeUndefined();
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
    );
    expect(mocks.savePlatformLlmPolicy).toHaveBeenCalledWith({ defaultCredentialId: "cred-plat" });
    expect(state[PLATFORM.notice]).toEqual({ kind: "defaultCredentialSet" });
  });
});
