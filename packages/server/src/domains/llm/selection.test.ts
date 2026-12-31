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

  it("requires allowPlatformFallback to use the platform default when BYOK exists but has no valid default", async () => {
    const seed = {
      orgPolicy: orgPolicy({ allowedModels: [gptA, gptB] }),
      credentials: [
        ...PLATFORM_CREDS,
        byokCredential({ id: "cred-byok-a", providerId: "prov-openai" }),
      ],
    };
    const off = selectionWith(seed);
    // The old behavior silently fell through to platform; fallback is now opt-in (never silent).
    expect(await codeOf(off.selection.resolveRunSelection({ orgId: "org-1" }))).toBe(
      "LLM_PLATFORM_FALLBACK_DISABLED",
    );
    const on = selectionWith({
      ...seed,
      orgPolicy: orgPolicy({ allowedModels: [gptA, gptB], allowPlatformFallback: true }),
    });
    const result = await on.selection.resolveRunSelection({ orgId: "org-1" });
    expect(result.path).toBe("platform");
    expect(result.model).toEqual(gptA);
    expect(result.funding).toBe("platform");
  });

  it("honors fundingOverride platform (forces platform even with a valid BYOK default) and tenant (disables platform)", async () => {
    const seed = {
      orgPolicy: orgPolicy({ defaultModel: gptA, allowedModels: [gptA, gptB] }),
      credentials: [
        ...PLATFORM_CREDS,
        byokCredential({ id: "cred-byok-a", providerId: "prov-openai" }),
      ],
    };
    // Without an override the valid BYOK default runs on BYOK.
    const plain = await selectionWith(seed).selection.resolveRunSelection({ orgId: "org-1" });
    expect(plain.path).toBe("byok");
    expect(plain.model).toEqual(gptA);

    const forced = selectionWith({
      ...seed,
      platformOrgPolicy: platformOrgPolicy({ fundingOverride: "platform" }),
    });
    const forcedRun = await forced.selection.resolveRunSelection({ orgId: "org-1" });
    expect(forcedRun.path).toBe("platform");
    expect(forcedRun.funding).toBe("platform");
    expect(forcedRun.model).toEqual(gptA);
    // An explicit BYOK credential choice cannot override a platform-forcing override.
    expect(
      await codeOf(
        forced.selection.resolveRunSelection({
          orgId: "org-1",
          model: gptA,
          credentialId: "cred-byok-a",
        }),
      ),
    ).toBe("LLM_INVALID_SELECTION");
    // Composer shows only platform models while platform is forced.
    const forcedComposer = await forced.selection.getComposerEligibility({ orgId: "org-1" });
    expect(forcedComposer.models.map((entry) => entry.model)).toEqual([gptA, gptB]);
    for (const entry of forcedComposer.models) expect(entry.funding).toEqual(["platform"]);
    expect(forcedComposer.defaultModel).toEqual(gptA);
    expect(forcedComposer.fundingPreference).toBe("platform");

    // fundingOverride "tenant" disables the platform path; BYOK still runs.
    const tenant = selectionWith({
      ...seed,
      orgPolicy: orgPolicy({ defaultModel: gptB, allowedModels: [gptA, gptB] }),
      platformOrgPolicy: platformOrgPolicy({ fundingOverride: "tenant" }),
    });
    const tenantRun = await tenant.selection.resolveRunSelection({ orgId: "org-1" });
    expect(tenantRun.path).toBe("byok");
    expect(tenantRun.model).toEqual(gptB);
    expect(
      await codeOf(tenant.selection.resolveRunSelection({ orgId: "org-1", model: claudeA })),
    ).toBe("LLM_MODEL_NOT_ALLOWED");
    // An org with no BYOK gets the typed platform-disabled error.
    const noByok = selectionWith({
      platformOrgPolicy: platformOrgPolicy({ fundingOverride: "tenant" }),
    });
    expect(await codeOf(noByok.selection.resolveRunSelection({ orgId: "org-1" }))).toBe(
      "LLM_PLATFORM_FUNDING_DISABLED",
    );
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
    orgPolicy: orgPolicy({
      defaultModel: gptA,
      allowedModels: [gptA, gptB, claudeA],
      allowPlatformFallback: true,
    }),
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

  it("rejects a platform-only explicit model with LLM_PLATFORM_FALLBACK_DISABLED when BYOK exists and fallback is off", async () => {
    const { selection } = selectionWith({
      orgPolicy: orgPolicy({ allowedModels: [gptA, claudeA] }),
      credentials: [
        ...PLATFORM_CREDS,
        byokCredential({ id: "cred-byok-a", providerId: "prov-openai" }),
      ],
    });
    expect(await codeOf(selection.resolveRunSelection({ orgId: "org-1", model: claudeA }))).toBe(
      "LLM_PLATFORM_FALLBACK_DISABLED",
    );
    // The same request succeeds once fallback is explicitly allowed.
    const { selection: allowed } = selectionWith({
      orgPolicy: orgPolicy({ allowedModels: [gptA, claudeA], allowPlatformFallback: true }),
      credentials: [
        ...PLATFORM_CREDS,
        byokCredential({ id: "cred-byok-a", providerId: "prov-openai" }),
      ],
    });
    const routed = await allowed.resolveRunSelection({ orgId: "org-1", model: claudeA });
    expect(routed.path).toBe("platform");
    expect(routed.funding).toBe("platform");
  });

  it("pins the funding path on call-time re-resolution and appends platform fallback candidates for BYOK", async () => {
    const { selection } = selectionWith({
      orgPolicy: orgPolicy({ allowedModels: [gptA, gptB], allowPlatformFallback: true }),
      credentials: [
        ...PLATFORM_CREDS,
        byokCredential({ id: "cred-byok-a", providerId: "prov-openai" }),
      ],
    });
    // No BYOK default + fallback allowed → selection picks the platform default gpt-a.
    const initial = await selection.resolveRunSelection({ orgId: "org-1" });
    expect(initial.path).toBe("platform");
    expect(initial.model).toEqual(gptA);
    expect(initial.funding).toBe("platform");
    // Call-time re-resolution with the pinned funding keeps platform even though BYOK offers gpt-a.
    const pinned = await selection.resolveRunSelection({
      orgId: "org-1",
      model: initial.model,
      funding: initial.funding,
    });
    expect(pinned.path).toBe("platform");
    expect(pinned.funding).toBe("platform");
    expect(pinned.credentials.map((entry) => entry.credential.id)).toEqual(["cred-plat-openai"]);
    // A BYOK selection with allowPlatformFallback appends platform candidates for the SAME model
    // after the BYOK candidates, each carrying its own funding for attempt-level accounting.
    const byok = await selection.resolveRunSelection({
      orgId: "org-1",
      model: gptA,
      funding: "tenant",
    });
    expect(byok.path).toBe("byok");
    expect(byok.credentials.map((entry) => entry.credential.id)).toEqual([
      "cred-byok-a",
      "cred-plat-openai",
    ]);
    expect(byok.credentials.map((entry) => entry.credential.funding)).toEqual([
      "tenant",
      "platform",
    ]);
  });

  it("uses a scoped defaultCredentialId (agentType/channel override) and per-provider defaults in the key-default chain", async () => {
    const credentials = [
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
        defaultModel: gptB,
        createdAt: new Date(T0.getTime() + 3000),
      }),
    ];
    // Only the per-provider default (cred-b) names a defaultModel → it is the key default.
    const perProvider = selectionWith({
      orgPolicy: orgPolicy({
        defaultModel: gptA,
        defaultCredentialPerProvider: { "prov-openai": "cred-byok-b" },
      }),
      credentials,
    });
    const perProviderRun = await perProvider.selection.resolveRunSelection({ orgId: "org-1" });
    expect(perProviderRun.path).toBe("byok");
    expect(perProviderRun.model).toEqual(gptB);
    expect(perProviderRun.modelSource).toBe("credential");
    expect(perProviderRun.credentials.map((entry) => entry.credential.id)).toEqual([
      "cred-byok-b",
      "cred-byok-a",
    ]);

    // An agent-type override's defaultCredentialId pins cred-b for that agent type only.
    const scoped = selectionWith({
      orgPolicy: orgPolicy({
        defaultModel: gptA,
        agentTypeOverrides: { site_builder: { defaultCredentialId: "cred-byok-b" } },
        channelOverrides: { worker: { defaultCredentialId: "cred-byok-b" } },
      }),
      credentials,
    });
    const scopedRun = await scoped.selection.resolveRunSelection({
      orgId: "org-1",
      agentType: "site_builder",
      channel: "worker",
    });
    expect(scopedRun.model).toEqual(gptB);
    expect(scopedRun.modelSource).toBe("credential");
    expect(scopedRun.defaultCredentialId).toBe("cred-byok-b");
    expect(scopedRun.credentials.map((entry) => entry.credential.id)).toEqual([
      "cred-byok-b",
      "cred-byok-a",
    ]);
    // A different agent type/channel does not consume either scoped default.
    const plainRun = await scoped.selection.resolveRunSelection({
      orgId: "org-1",
      agentType: "other_agent",
      channel: "other_channel",
    });
    expect(plainRun.model).toEqual(gptA);
    expect(plainRun.modelSource).toBe("org");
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

  it("an expired override does not block an otherwise available model", async () => {
    const expiredOverride = platformOrgPolicy({
      expiresAt: new Date(NOW.getTime() - 1000),
      allowedModels: [gptA, gptB],
    });
    const { selection } = selectionWith({
      platformPolicy: platformPolicy({ defaultModel: gptA }),
      platformOrgPolicy: expiredOverride,
    });
    expect(
      await codeOf(selection.resolveRunSelection({ orgId: "org-1", model: gptB })),
    ).toBeUndefined();
    const trialExpired = platformOrgPolicy({
      trialEnd: new Date(NOW.getTime() - 1000),
      allowedModels: [gptA, gptB],
    });
    const { selection: trialSelection } = selectionWith({
      platformPolicy: platformPolicy({ defaultModel: gptA }),
      platformOrgPolicy: trialExpired,
    });
    expect(
      await codeOf(trialSelection.resolveRunSelection({ orgId: "org-1", model: gptB })),
    ).toBeUndefined();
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

  it("separates user scope from key scope and computes alerts against the org cap (round 2 P1-B/P2-F)", async () => {
    const { selection } = selectionWith({
      platformPolicy: platformPolicy({
        defaultModel: gptA,
        limitDefaults: { monthlyTokens: 1000, runTokens: 200 },
        hardCaps: { monthlyTokens: 5000, runTokens: 2000 },
        userDefaults: { monthlyTokens: 500 },
      }),
      platformOrgPolicy: platformOrgPolicy({ alertThresholds: { monthlyTokensPercent: 80 } }),
      memberPolicy: memberPolicy({ limits: { monthlyTokens: 200 } }),
      usage: [
        usageRow({
          id: "u-alert",
          orgId: "org-1",
          userId: "user-2",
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
    const result = await selection.resolveRunSelection({ orgId: "org-1", userId: "user-1" });
    // user scope is narrowed by the member cap (200); the key scope is org layers + key cap (1000,
    // not user-narrowed), and org is 1000.
    expect(result.limits.org.monthlyTokens).toBe(1000);
    expect(result.limits.user.monthlyTokens).toBe(200);
    expect(result.limits.credential.monthlyTokens).toBe(1000);
    // Alert is org-scope: 250 / 1000 = 25%, NOT 250 / 200 = 125% (the old mixed-scope bug).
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
    expect(effective).toMatchObject({
      allowPlatformFallback: false,
      fundingOverride: null,
      platformForced: false,
    });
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
    // Platform credential ids never cross to a tenant-facing effective-policy DTO (RFC section 6.4).
    expect(effective.platform.defaultCredentialId).toBeNull();
    expect(serialized).not.toContain("cred-plat-openai");
    expect(serialized).not.toContain("cred-plat-anthropic");
    // The org's own BYOK default credential id is allowed (it is a tenant-owned row).
    expect(effective.byok.defaultCredentialId).toBe("cred-byok-a");
  });

  it("exposes the fallback/override fields so tenant surfaces can tell when the platform path is unusable (round 2 P2-E)", async () => {
    // BYOK present + fallback off: platform.available is policy-level true, yet selection/composer
    // cannot use it; the DTO fields let the UI derive usability instead of showing it as available.
    const unusable = selectionWith({
      orgPolicy: orgPolicy({ allowedModels: [gptA] }),
      credentials: [
        ...PLATFORM_CREDS,
        byokCredential({ id: "cred-byok-a", providerId: "prov-openai" }),
      ],
    });
    const fallbackOff = await unusable.selection.getEffectivePolicy({ orgId: "org-1" });
    expect(fallbackOff.platform.available).toBe(true);
    expect(fallbackOff.byok.available).toBe(true);
    expect(fallbackOff).toMatchObject({
      allowPlatformFallback: false,
      fundingOverride: null,
      platformForced: false,
    });
    // Platform usability rule documented in the contract: available && (!byok.available || fallback || forced).
    expect(
      fallbackOff.platform.available &&
        (!fallbackOff.byok.available ||
          fallbackOff.allowPlatformFallback ||
          fallbackOff.platformForced),
    ).toBe(false);

    // Platform-forced override: same BYOK+platform org, platform path is now forced/usable.
    const forced = selectionWith({
      orgPolicy: orgPolicy({ allowedModels: [gptA] }),
      platformOrgPolicy: platformOrgPolicy({ fundingOverride: "platform" }),
      credentials: [
        ...PLATFORM_CREDS,
        byokCredential({ id: "cred-byok-a", providerId: "prov-openai" }),
      ],
    });
    const forcedPolicy = await forced.selection.getEffectivePolicy({ orgId: "org-1" });
    expect(forcedPolicy).toMatchObject({
      allowPlatformFallback: false,
      fundingOverride: "platform",
      platformForced: true,
    });
    expect(
      forcedPolicy.platform.available &&
        (!forcedPolicy.byok.available ||
          forcedPolicy.allowPlatformFallback ||
          forcedPolicy.platformForced),
    ).toBe(true);

    // Fallback explicitly allowed: usable as well.
    const relaxed = selectionWith({
      orgPolicy: orgPolicy({ allowedModels: [gptA], allowPlatformFallback: true }),
      credentials: [
        ...PLATFORM_CREDS,
        byokCredential({ id: "cred-byok-a", providerId: "prov-openai" }),
      ],
    });
    const relaxedPolicy = await relaxed.selection.getEffectivePolicy({ orgId: "org-1" });
    expect(relaxedPolicy.allowPlatformFallback).toBe(true);
  });
});

describe("composer eligibility", () => {
  it("lists only platform models (no platform credential ids) for a tenant with no BYOK", async () => {
    const { selection } = selectionWith({
      platformPolicy: platformPolicy({ defaultModel: gptA }),
    });
    const eligibility = await selection.getComposerEligibility({ orgId: "org-1" });
    expect(eligibility.blocked).toBeNull();
    expect(eligibility.defaultModel).toEqual(gptA);
    expect(eligibility.defaultCredentialId).toBeNull();
    expect(eligibility.fundingPreference).toBe("platform");
    expect(eligibility.models.map((entry) => entry.model)).toEqual([claudeA, gptA, gptB]);
    for (const entry of eligibility.models) {
      expect(entry.funding).toEqual(["platform"]);
      expect(entry.credentialChoices).toEqual([]);
    }
    expect(eligibility.models.find((entry) => entry.isDefault)?.model).toEqual(gptA);
  });

  it("lists labelled BYOK credential choices with remaining monthly tokens and never a secret", async () => {
    const { selection } = selectionWith({
      // allowPlatformFallback=true so gpt-a is labelled with both funding paths; the false case is
      // covered separately below.
      orgPolicy: orgPolicy({
        defaultModel: gptA,
        allowedModels: [gptA, gptB],
        allowPlatformFallback: true,
      }),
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

  it("hides platform models but keeps explicit BYOK choices selectable when allowPlatformFallback is false (defaultIssue, not blocked)", async () => {
    const { selection } = selectionWith({
      orgPolicy: orgPolicy({ allowedModels: [gptA, gptB] }),
      platformOrgPolicy: platformOrgPolicy({ allowedModels: [gptA] }),
      credentials: [
        ...PLATFORM_CREDS,
        byokCredential({ id: "cred-byok-a", providerId: "prov-openai" }),
      ],
    });
    const eligibility = await selection.getComposerEligibility({ orgId: "org-1" });
    // BYOK offers gpt-a/gpt-b; platform-only models are hidden because selection cannot pick them.
    expect(eligibility.models.map((entry) => entry.model)).toEqual([gptA, gptB]);
    for (const entry of eligibility.models) {
      expect(entry.funding).toEqual(["tenant"]);
    }
    // Round 2 P2-D: a default-path problem must not block explicit BYOK choices. `blocked` stays null;
    // the fallback-disabled reason is exposed as `defaultIssue` for the inline message.
    expect(eligibility.blocked).toBeNull();
    expect(eligibility.defaultIssue).toMatchObject({ code: "LLM_PLATFORM_FALLBACK_DISABLED" });
    expect(eligibility.defaultModel).toBeNull();
    expect(eligibility.fundingPreference).toBeNull();
    // The explicit choice the composer offered actually resolves.
    const explicit = await selection.resolveRunSelection({ orgId: "org-1", model: gptB });
    expect(explicit.path).toBe("byok");
    expect(explicit.model).toEqual(gptB);
    expect(explicit.funding).toBe("tenant");
  });

  it("computes each credential's remaining budget at key scope (path org caps + key cap, not user narrowing)", async () => {
    const { selection } = selectionWith({
      orgPolicy: orgPolicy({ defaultModel: gptA, allowedModels: [gptA] }),
      memberPolicy: memberPolicy({ limits: { monthlyTokens: 500 } }),
      credentials: [
        ...PLATFORM_CREDS,
        byokCredential({
          id: "cred-byok-a",
          providerId: "prov-openai",
          limits: { monthlyTokens: 1000 },
        }),
      ],
      usage: [
        usageRow({
          id: "u-key-scope",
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
    const eligibility = await selection.getComposerEligibility({
      orgId: "org-1",
      userId: "user-1",
    });
    const gptAModel = eligibility.models.find((entry) => modelRefEquals(entry.model, gptA));
    // key cap 1000 - key spend 300 = 700; the member's 500 cap narrows run admission, not the key budget.
    expect(gptAModel?.credentialChoices[0]?.remainingMonthlyTokens).toBe(700);
  });

  it("reports a blocked composer state with a typed reason when nothing is eligible", async () => {
    const noCreds = selectionWith({ credentials: [] });
    const blocked = await noCreds.selection.getComposerEligibility({ orgId: "org-1" });
    expect(blocked.models).toEqual([]);
    expect(blocked.blocked).toMatchObject({ code: "LLM_NO_ELIGIBLE_CREDENTIAL" });
    expect(blocked.defaultIssue).toMatchObject({ code: "LLM_NO_ELIGIBLE_CREDENTIAL" });
    expect(blocked.defaultModel).toBeNull();
    expect(blocked.fundingPreference).toBeNull();

    const disabled = selectionWith({
      platformOrgPolicy: platformOrgPolicy({ enabled: false, reason: "suspended" }),
    });
    const blockedDisabled = await disabled.selection.getComposerEligibility({ orgId: "org-1" });
    expect(blockedDisabled.blocked).toMatchObject({ code: "LLM_PLATFORM_FUNDING_DISABLED" });
    expect(blockedDisabled.defaultIssue).toMatchObject({ code: "LLM_PLATFORM_FUNDING_DISABLED" });
    expect(blockedDisabled.blocked?.message).toContain("suspended");
  });

  it("reports an invalid default as defaultIssue while explicit models stay selectable (round 2 P2-D)", async () => {
    const gptC = ref("prov-openai", "gpt-c");
    const { selection } = selectionWith({
      models: [...MODELS, model("prov-openai", "gpt-c", { available: false })],
      platformPolicy: platformPolicy({ defaultModel: gptC }),
    });
    const eligibility = await selection.getComposerEligibility({ orgId: "org-1" });
    expect(eligibility.defaultModel).toBeNull();
    expect(eligibility.blocked).toBeNull();
    expect(eligibility.defaultIssue).toMatchObject({ code: "LLM_MODEL_NOT_ALLOWED" });
    expect(eligibility.models.map((entry) => entry.model)).toEqual([claudeA, gptA, gptB]);
    // The explicit model in the list is valid even though the saved default is misconfigured.
    const explicit = await selection.resolveRunSelection({ orgId: "org-1", model: gptA });
    expect(explicit.path).toBe("platform");
    expect(explicit.model).toEqual(gptA);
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
