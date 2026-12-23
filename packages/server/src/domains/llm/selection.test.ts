import { describe, expect, it } from "vitest";
import { modelRefEquals } from "./policy";
import { chooseDefault, createLlmSelection, loadPolicyContext } from "./selection";
import {
  byokCredential,
  createMemoryLlmStorage,
  credential,
  memberPolicy,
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
 * Selection + composer eligibility (RFC §6.1, §6.2, §6.4): default chain, explicit model/credential
 * validation, fail-closed revoked/disabled/expired credentials, allowlist errors instead of silent
 * fallback, BYOK-vs-platform routing, and the composer's labelled credential choices.
 */

const gptA = ref("prov-openai", "gpt-a");
const gptB = ref("prov-openai", "gpt-b");
const claudeA = ref("prov-anthropic", "claude-a");
const orgM = ref("prov-org", "org-m");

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
  model("prov-anthropic", "claude-a", { displayName: "Claude A" }),
  model("prov-org", "org-m"),
];

const PLATFORM_POLICY = platformPolicy({
  defaultModel: gptA,
  limitDefaults: { monthlyTokens: 1000, runTokens: 200, ratePerMinute: 10, concurrency: 2 },
  hardCaps: { monthlyTokens: 5000, runTokens: 2000, ratePerMinute: 50, concurrency: 10 },
});
const PLATFORM_CREDS = [
  credential({ id: "cred-plat-openai", providerId: "prov-openai", label: "Platform OpenAI" }),
  credential({
    id: "cred-plat-anthropic",
    providerId: "prov-anthropic",
    label: "Platform Anthropic",
    createdAt: new Date(T0.getTime() + 1000),
  }),
];

function selectionWith(seed: Parameters<typeof createMemoryLlmStorage>[0] = {}) {
  const storage = createMemoryLlmStorage({
    providers: [OPENAI, ANTHROPIC, ORG_GATEWAY],
    models: MODELS,
    platformPolicy: PLATFORM_POLICY,
    credentials: PLATFORM_CREDS,
    ...seed,
  });
  return { storage, selection: createLlmSelection({ storage, now: () => NOW }) };
}

async function codeOf(promise: Promise<unknown>): Promise<string | undefined> {
  return promise.then(
    () => undefined,
    (cause: unknown) => (cause as { code?: string }).code,
  );
}

describe("default run selection", () => {
  it("selects the platform default model and the first eligible platform credential for a tenant without BYOK", async () => {
    const { selection } = selectionWith();
    const result = await selection.resolveRunSelection({ orgId: "org-1" });
    expect(result.model).toEqual(gptA);
    expect(result.modelSource).toBe("platform");
    expect(result.path).toBe("platform");
    expect(result.funding).toBe("platform");
    expect(result.explicitCredentialId).toBeNull();
    expect(result.defaultCredentialId).toBe("cred-plat-openai");
    expect(result.credentials.map((entry) => entry.credential.id)).toEqual(["cred-plat-openai"]);
    expect(result.limits.org.monthlyTokens).toBe(1000);
    expect(result.limits.credential.monthlyTokens).toBe(1000);
  });

  it("prefers BYOK when the org has eligible own credentials and a valid default", async () => {
    const { selection } = selectionWith({
      orgPolicy: orgPolicy({
        defaultModel: gptB,
        limits: { monthlyTokens: 4000, runTokens: 900 },
      }),
      credentials: [
        ...PLATFORM_CREDS,
        byokCredential({
          id: "cred-byok-a",
          providerId: "prov-openai",
          label: "Org key A",
          createdAt: new Date(T0.getTime() + 2000),
        }),
        byokCredential({
          id: "cred-byok-b",
          providerId: "prov-openai",
          label: "Org key B",
          createdAt: new Date(T0.getTime() + 3000),
        }),
      ],
    });
    const result = await selection.resolveRunSelection({ orgId: "org-1" });
    expect(result.model).toEqual(gptB);
    expect(result.modelSource).toBe("org");
    expect(result.path).toBe("byok");
    expect(result.funding).toBe("tenant");
    // Ordered fallback candidates: the default credential first, then the other active key.
    expect(result.credentials.map((entry) => entry.credential.id)).toEqual([
      "cred-byok-a",
      "cred-byok-b",
    ]);
    expect(result.defaultCredentialId).toBe("cred-byok-a");
    // BYOK limits come from org policy only (no platform hard caps/defaults).
    expect(result.limits.org.monthlyTokens).toBe(4000);
    expect(result.limits.org.runTokens).toBe(900);
    expect(result.limits.org.ratePerMinute).toBeNull();
  });

  it("orders the per-provider default credential first and honors a member default model", async () => {
    const { selection } = selectionWith({
      orgPolicy: orgPolicy({
        defaultModel: gptA,
        defaultCredentialPerProvider: { "prov-openai": "cred-byok-b" },
      }),
      memberPolicy: memberPolicy({ defaultModel: gptB }),
      credentials: [
        ...PLATFORM_CREDS,
        byokCredential({
          id: "cred-byok-a",
          providerId: "prov-openai",
          createdAt: new Date(T0.getTime() + 2000),
        }),
        byokCredential({
          id: "cred-byok-b",
          providerId: "prov-openai",
          createdAt: new Date(T0.getTime() + 3000),
        }),
      ],
    });
    const result = await selection.resolveRunSelection({ orgId: "org-1", userId: "user-1" });
    expect(result.model).toEqual(gptB);
    expect(result.modelSource).toBe("member");
    expect(result.path).toBe("byok");
    expect(result.credentials.map((entry) => entry.credential.id)).toEqual([
      "cred-byok-b",
      "cred-byok-a",
    ]);
    expect(result.defaultCredentialId).toBe("cred-byok-b");
  });

  it("uses the platform default when BYOK credentials exist but no BYOK default is configured", async () => {
    const { selection } = selectionWith({
      orgPolicy: orgPolicy({ allowedModels: [gptA, gptB] }),
      credentials: [
        ...PLATFORM_CREDS,
        byokCredential({ id: "cred-byok-a", providerId: "prov-openai" }),
      ],
    });
    const result = await selection.resolveRunSelection({ orgId: "org-1" });
    expect(result.path).toBe("platform");
    expect(result.model).toEqual(gptA);
    expect(result.funding).toBe("platform");
  });

  it("fails with LLM_MODEL_NOT_ALLOWED when the BYOK default is outside the effective allowlist — no platform fallback", async () => {
    const { selection } = selectionWith({
      orgPolicy: orgPolicy({
        defaultModel: gptB,
        allowedModels: [gptA],
      }),
      credentials: [
        ...PLATFORM_CREDS,
        byokCredential({ id: "cred-byok-a", providerId: "prov-openai" }),
      ],
    });
    const cause = await selection.resolveRunSelection({ orgId: "org-1" }).then(
      () => undefined,
      (error: unknown) => error as { code?: string; details?: Record<string, unknown> },
    );
    expect(cause?.code).toBe("LLM_MODEL_NOT_ALLOWED");
    expect(cause?.details).toMatchObject({ source: "org", model: gptB });
  });

  it("fails with LLM_NO_DEFAULT_MODEL when no path names a default", async () => {
    const { selection } = selectionWith({ platformPolicy: platformPolicy({}) });
    expect(await codeOf(selection.resolveRunSelection({ orgId: "org-1" }))).toBe(
      "LLM_NO_DEFAULT_MODEL",
    );
  });
});

describe("explicit model and credential choices", () => {
  const byokSeed = {
    orgPolicy: orgPolicy({ defaultModel: gptA, allowedModels: [gptA, gptB, claudeA] }),
    credentials: [
      ...PLATFORM_CREDS,
      byokCredential({ id: "cred-byok-a", providerId: "prov-openai", label: "Org key A" }),
      byokCredential({
        id: "cred-byok-b",
        providerId: "prov-openai",
        label: "Org key B",
        modelAllowlist: [gptB],
        createdAt: new Date(T0.getTime() + 3000),
      }),
      byokCredential({
        id: "cred-byok-revoked",
        providerId: "prov-openai",
        status: "revoked",
        label: "Revoked key",
      }),
      byokCredential({
        id: "cred-byok-disabled",
        providerId: "prov-openai",
        status: "disabled",
        label: "Disabled key",
      }),
      byokCredential({
        id: "cred-byok-expired",
        providerId: "prov-openai",
        expiresAt: new Date(NOW.getTime() - 1000),
        label: "Expired key",
      }),
    ],
  };

  it("routes an explicit model to BYOK when BYOK offers it, and to platform when only platform does", async () => {
    const { selection } = selectionWith(byokSeed);
    const byok = await selection.resolveRunSelection({ orgId: "org-1", model: gptB });
    expect(byok.path).toBe("byok");
    expect(byok.model.modelId).toBe("gpt-b");
    // Only the Anthropic platform credential serves claude-a; no BYOK credential does.
    const platform = await selection.resolveRunSelection({ orgId: "org-1", model: claudeA });
    expect(platform.path).toBe("platform");
    expect(platform.funding).toBe("platform");
    expect(platform.defaultCredentialId).toBe("cred-plat-anthropic");
  });

  it("rejects an explicit model outside the effective set with LLM_MODEL_NOT_ALLOWED (no fallback)", async () => {
    const { selection } = selectionWith({
      platformPolicy: platformPolicy({ defaultModel: gptA, allowedModels: [gptA] }),
      orgPolicy: orgPolicy({ allowedModels: [gptA] }),
      credentials: [
        ...PLATFORM_CREDS,
        byokCredential({ id: "cred-byok-a", providerId: "prov-openai" }),
      ],
    });
    const cause = await selection.resolveRunSelection({ orgId: "org-1", model: gptB }).then(
      () => undefined,
      (error: unknown) => error as { code?: string; details?: Record<string, unknown> },
    );
    expect(cause?.code).toBe("LLM_MODEL_NOT_ALLOWED");
    expect(cause?.details).toMatchObject({ model: gptB });
  });

  it("reports the expired override/trial when a model the override had allowed is requested", async () => {
    const expiredOverride = platformOrgPolicy({
      expiresAt: new Date(NOW.getTime() - 1000),
      allowedModels: [gptA, gptB],
    });
    const { selection } = selectionWith({
      platformPolicy: platformPolicy({ defaultModel: gptA, allowedModels: [gptA] }),
      platformOrgPolicy: expiredOverride,
    });
    expect(await codeOf(selection.resolveRunSelection({ orgId: "org-1", model: gptB }))).toBe(
      "LLM_OVERRIDE_EXPIRED",
    );
    const trialExpired = platformOrgPolicy({
      trialEnd: new Date(NOW.getTime() - 1000),
      allowedModels: [gptA, gptB],
    });
    const { selection: trialSelection } = selectionWith({
      platformPolicy: platformPolicy({ defaultModel: gptA, allowedModels: [gptA] }),
      platformOrgPolicy: trialExpired,
    });
    expect(await codeOf(trialSelection.resolveRunSelection({ orgId: "org-1", model: gptB }))).toBe(
      "LLM_TRIAL_EXPIRED",
    );
  });

  it("uses only the explicitly chosen BYOK credential and never falls back to another key", async () => {
    const { selection } = selectionWith(byokSeed);
    const result = await selection.resolveRunSelection({
      orgId: "org-1",
      model: gptB,
      credentialId: "cred-byok-b",
    });
    expect(result.path).toBe("byok");
    expect(result.explicitCredentialId).toBe("cred-byok-b");
    expect(result.credentials.map((entry) => entry.credential.id)).toEqual(["cred-byok-b"]);
    expect(result.defaultCredentialId).toBe("cred-byok-b");
  });

  it("rejects a credential that does not allow the chosen model", async () => {
    const { selection } = selectionWith(byokSeed);
    // cred-byok-b allowlists only gpt-b.
    expect(
      await codeOf(
        selection.resolveRunSelection({ orgId: "org-1", model: gptA, credentialId: "cred-byok-b" }),
      ),
    ).toBe("LLM_MODEL_NOT_ALLOWED");
  });

  it("never accepts a platform credential id from a caller (platform runs choose a model, not a key)", async () => {
    const { selection } = selectionWith(byokSeed);
    expect(
      await codeOf(
        selection.resolveRunSelection({ orgId: "org-1", credentialId: "cred-plat-openai" }),
      ),
    ).toBe("LLM_CREDENTIAL_NOT_FOUND");
    expect(
      await codeOf(
        selection.resolveRunSelection({ orgId: "org-1", credentialId: "does-not-exist" }),
      ),
    ).toBe("LLM_CREDENTIAL_NOT_FOUND");
  });

  it("fails closed with the typed state for an explicit revoked/disabled/expired credential", async () => {
    const { selection } = selectionWith(byokSeed);
    for (const [credentialId, code] of [
      ["cred-byok-revoked", "LLM_CREDENTIAL_REVOKED"],
      ["cred-byok-disabled", "LLM_CREDENTIAL_DISABLED"],
      ["cred-byok-expired", "LLM_CREDENTIAL_EXPIRED"],
    ] as const) {
      expect(
        await codeOf(selection.resolveRunSelection({ orgId: "org-1", model: gptA, credentialId })),
        credentialId,
      ).toBe(code);
    }
  });

  it("fails closed with the typed state when every eligible credential is revoked/disabled/expired", async () => {
    const revoked = selectionWith({
      credentials: [credential({ id: "cred-plat-openai", status: "revoked" })],
    });
    expect(await codeOf(revoked.selection.resolveRunSelection({ orgId: "org-1" }))).toBe(
      "LLM_CREDENTIAL_REVOKED",
    );
    const disabled = selectionWith({
      credentials: [credential({ id: "cred-plat-openai", status: "disabled" })],
    });
    expect(await codeOf(disabled.selection.resolveRunSelection({ orgId: "org-1" }))).toBe(
      "LLM_CREDENTIAL_DISABLED",
    );
    const expired = selectionWith({
      credentials: [credential({ id: "cred-plat-openai", expiresAt: new Date(NOW.getTime() - 1) })],
    });
    expect(await codeOf(expired.selection.resolveRunSelection({ orgId: "org-1" }))).toBe(
      "LLM_CREDENTIAL_EXPIRED",
    );
  });

  it("reports a disabled platform path and a disabled provider with their typed codes", async () => {
    const disabledFunding = selectionWith({
      platformOrgPolicy: platformOrgPolicy({ enabled: false, reason: "non-payment" }),
    });
    expect(await codeOf(disabledFunding.selection.resolveRunSelection({ orgId: "org-1" }))).toBe(
      "LLM_PLATFORM_FUNDING_DISABLED",
    );

    const disabledProvider = selectionWith({
      providers: [OPENAI, { ...ANTHROPIC, status: "disabled" }, ORG_GATEWAY],
    });
    expect(
      await codeOf(
        disabledProvider.selection.resolveRunSelection({ orgId: "org-1", model: claudeA }),
      ),
    ).toBe("LLM_PROVIDER_DISABLED");
  });
});

describe("selection limits and alert thresholds", () => {
  it("narrows the credential scope with the credential's own caps and feeds notify-only alerts", async () => {
    const { selection } = selectionWith({
      platformOrgPolicy: platformOrgPolicy({ alertThresholds: { monthlyTokensPercent: 80 } }),
      credentials: [
        credential({
          id: "cred-plat-openai",
          providerId: "prov-openai",
          limits: { monthlyTokens: 600, runTokens: 150 },
        }),
      ],
      usage: [
        usageRow({
          id: "u-1",
          orgId: "org-1",
          funding: "platform",
          model: "gpt-a",
          credentialId: "cred-plat-openai",
          providerId: "prov-openai",
          tokensIn: 200,
          tokensOut: 50,
          tokensTotal: 250,
          period: "2026-12",
          createdAt: new Date("2026-12-20T00:00:00Z"),
        }),
      ],
    });
    const result = await selection.resolveRunSelection({ orgId: "org-1" });
    expect(result.limits.org).toMatchObject({ monthlyTokens: 1000, runTokens: 200 });
    expect(result.limits.credential).toMatchObject({ monthlyTokens: 600, runTokens: 150 });
    // org usage 250 / org cap 1000 = 25% < 80% → no alert; the alert object is notify-only.
    expect(result.alert).toEqual({ notify: false, percentUsed: 25, thresholdPercent: 80 });
  });
});

describe("effective policy DTO", () => {
  it("exposes both paths, the override state and no credential secrets", async () => {
    const { selection } = selectionWith({
      orgPolicy: orgPolicy({ defaultModel: gptA, limits: { monthlyTokens: 3000 } }),
      platformOrgPolicy: platformOrgPolicy({
        defaultModel: claudeA,
        expiresAt: new Date(NOW.getTime() + 86_400_000),
        reason: "extended trial",
        limits: { monthlyTokens: 2500 },
      }),
      credentials: [
        ...PLATFORM_CREDS,
        byokCredential({
          id: "cred-byok-a",
          providerId: "prov-openai",
          limits: { monthlyTokens: 500 },
        }),
      ],
    });
    const effective = await selection.getEffectivePolicy({ orgId: "org-1", userId: "user-1" });
    expect(effective.orgId).toBe("org-1");
    expect(effective.platform.available).toBe(true);
    // The org default (gptA) precedes the platform-org override default (claudeA) in the chain.
    expect(effective.platform.defaultModel).toEqual(gptA);
    expect(effective.platform.defaultModelSource).toBe("org");
    expect(effective.platform.limits.monthlyTokens).toBe(2500);
    expect(effective.byok.available).toBe(true);
    expect(effective.byok.defaultModel).toEqual(gptA);
    expect(effective.byok.limits.monthlyTokens).toBe(3000);
    expect(effective.override).toMatchObject({
      present: true,
      active: true,
      state: "active",
      reason: "extended trial",
    });
    const serialized = JSON.stringify(effective);
    expect(serialized).not.toContain("vaultPath");
    expect(serialized).not.toContain("apiKey");
    expect(serialized).not.toContain("sk-");
  });
});

describe("composer eligibility", () => {
  it("lists only platform models (no platform credential ids) for a tenant with no BYOK", async () => {
    const { selection } = selectionWith({
      platformPolicy: platformPolicy({ defaultModel: gptA, allowedModels: [gptA, claudeA] }),
    });
    const eligibility = await selection.getComposerEligibility({ orgId: "org-1" });
    expect(eligibility.blocked).toBeNull();
    expect(eligibility.defaultModel).toEqual(gptA);
    expect(eligibility.defaultCredentialId).toBeNull();
    expect(eligibility.fundingPreference).toBe("platform");
    expect(eligibility.models.map((entry) => entry.model)).toEqual([claudeA, gptA]);
    for (const entry of eligibility.models) {
      expect(entry.funding).toEqual(["platform"]);
      expect(entry.credentialChoices).toEqual([]);
    }
    expect(eligibility.models.find((entry) => entry.isDefault)?.model).toEqual(gptA);
  });

  it("lists labelled BYOK credential choices with remaining monthly tokens and never a secret", async () => {
    const { selection } = selectionWith({
      orgPolicy: orgPolicy({ defaultModel: gptA, allowedModels: [gptA, gptB] }),
      platformOrgPolicy: platformOrgPolicy({ allowedModels: [gptA] }),
      credentials: [
        ...PLATFORM_CREDS,
        byokCredential({
          id: "cred-byok-a",
          providerId: "prov-openai",
          label: "Org key A",
          last4: "AAAA",
          limits: { monthlyTokens: 1000 },
          createdAt: new Date(T0.getTime() + 2000),
        }),
        byokCredential({
          id: "cred-byok-b",
          providerId: "prov-openai",
          label: "Org key B",
          last4: "BBBB",
          createdAt: new Date(T0.getTime() + 3000),
        }),
      ],
      usage: [
        usageRow({
          id: "u-byok",
          orgId: "org-1",
          funding: "tenant",
          model: "gpt-a",
          credentialId: "cred-byok-a",
          providerId: "prov-openai",
          tokensIn: 200,
          tokensOut: 100,
          tokensTotal: 300,
          period: "2026-12",
        }),
      ],
    });
    const eligibility = await selection.getComposerEligibility({ orgId: "org-1" });
    expect(eligibility.blocked).toBeNull();
    expect(eligibility.fundingPreference).toBe("tenant");
    expect(eligibility.defaultModel).toEqual(gptA);
    expect(eligibility.defaultCredentialId).toBe("cred-byok-a");

    // gpt-a: offered by platform (override allowlist) and BYOK; gpt-b: BYOK only.
    const gptAModel = eligibility.models.find((entry) => modelRefEquals(entry.model, gptA));
    expect(gptAModel?.funding).toEqual(["platform", "tenant"]);
    expect(gptAModel?.isDefault).toBe(true);
    expect(gptAModel?.credentialChoices).toEqual([
      {
        credentialId: "cred-byok-a",
        providerId: "prov-openai",
        providerName: "OpenAI",
        label: "Org key A",
        funding: "tenant",
        last4: "AAAA",
        remainingMonthlyTokens: 700,
      },
      {
        credentialId: "cred-byok-b",
        providerId: "prov-openai",
        providerName: "OpenAI",
        label: "Org key B",
        funding: "tenant",
        last4: "BBBB",
        remainingMonthlyTokens: null,
      },
    ]);
    const gptBModel = eligibility.models.find((entry) => modelRefEquals(entry.model, gptB));
    expect(gptBModel?.funding).toEqual(["tenant"]);
    expect(gptBModel?.isDefault).toBe(false);
    expect(JSON.stringify(eligibility)).not.toContain("apiKey");
    expect(JSON.stringify(eligibility)).not.toContain("vaultPath");
    // Platform credential ids are never exposed anywhere in the composer payload.
    expect(JSON.stringify(eligibility)).not.toContain("cred-plat-openai");
  });

  it("narrows the model list for a member allowlist and cannot be widened by it", async () => {
    const { selection } = selectionWith({
      orgPolicy: orgPolicy({ defaultModel: gptA, allowedModels: [gptA, gptB] }),
      memberPolicy: memberPolicy({
        defaultModel: gptA,
        // Includes claudeA (only platform-curated for the platform path) and orgM (no BYOK credential)
        // — both must stay excluded; gptB is excluded for this member.
        allowedModels: [gptA, claudeA, orgM],
      }),
      credentials: [
        ...PLATFORM_CREDS,
        byokCredential({ id: "cred-byok-a", providerId: "prov-openai" }),
      ],
    });
    const eligibility = await selection.getComposerEligibility({
      orgId: "org-1",
      userId: "user-1",
    });
    expect(eligibility.models.map((entry) => entry.model.modelId)).toEqual(["gpt-a"]);
    expect(eligibility.blocked).toBeNull();
  });

  it("reports a blocked composer state with a typed reason when nothing is eligible", async () => {
    const noCreds = selectionWith({ credentials: [] });
    const blocked = await noCreds.selection.getComposerEligibility({ orgId: "org-1" });
    expect(blocked.models).toEqual([]);
    expect(blocked.blocked).toMatchObject({ code: "LLM_NO_ELIGIBLE_CREDENTIAL" });
    expect(blocked.defaultModel).toBeNull();
    expect(blocked.fundingPreference).toBeNull();

    const disabled = selectionWith({
      platformOrgPolicy: platformOrgPolicy({ enabled: false, reason: "suspended" }),
    });
    const blockedDisabled = await disabled.selection.getComposerEligibility({ orgId: "org-1" });
    expect(blockedDisabled.blocked).toMatchObject({ code: "LLM_PLATFORM_FUNDING_DISABLED" });
    expect(blockedDisabled.blocked?.message).toContain("suspended");
  });

  it("blocks with LLM_MODEL_NOT_ALLOWED when the configured default is outside the effective set", async () => {
    const { selection } = selectionWith({
      platformPolicy: platformPolicy({ defaultModel: gptB, allowedModels: [gptA] }),
    });
    const eligibility = await selection.getComposerEligibility({ orgId: "org-1" });
    expect(eligibility.defaultModel).toBeNull();
    expect(eligibility.blocked).toMatchObject({ code: "LLM_MODEL_NOT_ALLOWED" });
    expect(eligibility.models.map((entry) => entry.model)).toEqual([gptA]);
  });

  it("chooseDefault prefers BYOK then platform and reports the typed blocked reason", async () => {
    const { storage } = selectionWith();
    const ctx = await loadPolicyContext(storage, { orgId: "org-1", now: NOW });
    const { resolveEffectivePolicy } = await import("./policy");
    const policy = resolveEffectivePolicy(ctx);
    expect(chooseDefault(policy)).toMatchObject({
      path: "platform",
      model: gptA,
      modelSource: "platform",
      blocked: null,
    });
  });
});
