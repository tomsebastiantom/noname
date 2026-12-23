import { describe, expect, it } from "vitest";
import { credentialStateError, last4Of } from "./entity";
import { withLimits } from "./limits";
import {
  modelRefEquals,
  modelRefsEqual,
  modelWouldNeedExpiredOverride,
  resolveEffectivePolicy,
  resolveOverrideState,
} from "./policy";
import {
  byokCredential,
  credential,
  memberPolicy,
  model,
  NOW,
  orgPolicy,
  platformOrgPolicy,
  platformPolicy,
  policyContext,
  provider,
  ref,
} from "./testing/fixtures";

/**
 * Policy truth table (RFC §6.1–§6.3, §7, §8): min-of-caps, intersection-of-allowlists, funding-path
 * isolation, override/trial expiry at resolution time, and the default chain's "no silent fallback".
 *
 * Deterministic clock: `NOW` = 2026-12-23T12:00:00Z; records created at `T0` = 2026-12-01.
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
  model("prov-anthropic", "claude-a", { displayName: "Claude A" }),
  model("prov-openai", "gpt-c", { available: false }),
  model("prov-org", "org-m"),
];

function platformCredential(overrides: Parameters<typeof credential>[0] = {}) {
  return credential({
    id: "cred-plat-openai",
    providerId: "prov-openai",
    label: "Platform OpenAI",
    ...overrides,
  });
}

function baseContext(overrides: Parameters<typeof policyContext>[0] = {}) {
  return policyContext({
    providers: [OPENAI, ANTHROPIC, ORG_GATEWAY],
    models: MODELS,
    platformPolicy: platformPolicy({
      defaultModel: ref("prov-openai", "gpt-a"),
      limitDefaults: { monthlyTokens: 5000, runTokens: 500, ratePerMinute: 10, concurrency: 2 },
      hardCaps: { monthlyTokens: 50_000, runTokens: 5000, ratePerMinute: 100, concurrency: 20 },
    }),
    credentials: [platformCredential()],
    ...overrides,
  });
}

describe("funding-path isolation (platform caps/disable/curation never touch BYOK)", () => {
  const ctx = baseContext({
    platformPolicy: platformPolicy({
      defaultModel: ref("prov-openai", "gpt-a"),
      allowedModels: [ref("prov-openai", "gpt-a")],
      limitDefaults: { monthlyTokens: 5000, runTokens: 500, ratePerMinute: 10, concurrency: 2 },
      hardCaps: { monthlyTokens: 1000, runTokens: 100, ratePerMinute: 5, concurrency: 1 },
      userDefaults: { monthlyTokens: 4000 },
    }),
    platformOrgPolicy: platformOrgPolicy({
      enabled: false,
      allowedModels: [ref("prov-openai", "gpt-a"), ref("prov-anthropic", "claude-a")],
      limits: { monthlyTokens: 300 },
    }),
    orgPolicy: orgPolicy({
      allowedModels: [
        ref("prov-openai", "gpt-a"),
        ref("prov-openai", "gpt-b"),
        ref("prov-org", "org-m"),
      ],
      limits: { monthlyTokens: 8000, runTokens: 200 },
    }),
    memberPolicy: memberPolicy({ limits: { monthlyTokens: 10_000 } }),
    credentials: [
      platformCredential(),
      byokCredential({ id: "cred-byok-openai", providerId: "prov-openai" }),
      byokCredential({
        id: "cred-byok-org",
        providerId: "prov-org",
        vaultPath: "noname/orgs/org-1/llm/cred-byok-org",
      }),
    ],
  });

  it("disables the platform path but leaves BYOK available and its models uncurated", () => {
    const policy = resolveEffectivePolicy(ctx);
    expect(policy.platform.available).toBe(false);
    expect(policy.platform.unavailableCode).toBe("LLM_PLATFORM_FUNDING_DISABLED");
    expect(policy.platform.override.state).toBe("disabled");

    expect(policy.byok.available).toBe(true);
    // gpt-b is outside the platform allowlist and would be excluded by curation; BYOK still offers it.
    expect(
      modelRefsEqual(policy.byok.allowedModels, [
        ref("prov-openai", "gpt-a"),
        ref("prov-openai", "gpt-b"),
        ref("prov-org", "org-m"),
      ]),
    ).toBe(true);
    expect(policy.byok.limits.org).toEqual({
      monthlyTokens: 8000,
      runTokens: 200,
      ratePerMinute: null,
      concurrency: null,
    });
  });

  it("keeps platform hard caps/override/defaults/user defaults out of BYOK limits", () => {
    const policy = resolveEffectivePolicy(ctx);
    // Member 10_000 cannot widen the org's 8_000.
    expect(policy.byok.limits.user.monthlyTokens).toBe(8000);
    expect(policy.byok.limits.user.runTokens).toBe(200);
    expect(policy.byok.limits.user.ratePerMinute).toBeNull();
    expect(policy.byok.limits.user.concurrency).toBeNull();
    // Credential limits narrow the credential scope only.
    const candidate = policy.byok.credentials.find(
      (entry) => entry.credential.id === "cred-byok-openai",
    );
    expect(candidate).toBeDefined();
    const credentialScope = withLimits(policy.byok.limits.user, { monthlyTokens: 100 });
    expect(credentialScope.monthlyTokens).toBe(100);
    expect(credentialScope.runTokens).toBe(200);
  });

  it("does not let a platform credential disable/revoke affect BYOK credentials", () => {
    const withRevokedPlatform = baseContext({
      credentials: [
        platformCredential({ id: "cred-plat-revoked", status: "revoked" }),
        byokCredential({ id: "cred-byok-openai" }),
      ],
    });
    const policy = resolveEffectivePolicy(withRevokedPlatform);
    expect(policy.platform.available).toBe(false);
    expect(policy.byok.available).toBe(true);
    expect(policy.byok.credentials.map((entry) => entry.credential.id)).toEqual([
      "cred-byok-openai",
    ]);
  });
});

describe("platform-funded path: field-by-field min across all layers", () => {
  const ctx = baseContext({
    platformPolicy: platformPolicy({
      defaultModel: ref("prov-openai", "gpt-a"),
      limitDefaults: { monthlyTokens: 5000, runTokens: 500, ratePerMinute: 10, concurrency: 2 },
      hardCaps: { monthlyTokens: 7000, runTokens: 2000, ratePerMinute: 30, concurrency: 10 },
      userDefaults: { monthlyTokens: 4500, runTokens: 700, ratePerMinute: 15, concurrency: 7 },
    }),
    platformOrgPolicy: platformOrgPolicy({
      limits: { monthlyTokens: 6000, runTokens: 800, ratePerMinute: 25, concurrency: 6 },
      userLimits: { "user-1": { runTokens: 550 } },
    }),
    orgPolicy: orgPolicy({
      limits: { monthlyTokens: 5500, runTokens: 900, ratePerMinute: 20, concurrency: 8 },
      agentTypeOverrides: { site_builder: { limits: { monthlyTokens: 3500, concurrency: 1 } } },
    }),
    memberPolicy: memberPolicy({
      limits: { monthlyTokens: 4000, runTokens: 600, ratePerMinute: 18, concurrency: 9 },
    }),
    credentials: [
      platformCredential({
        limits: { monthlyTokens: 3000, runTokens: 650, ratePerMinute: 12, concurrency: 3 },
      }),
    ],
  });

  it("takes the minimum per dimension for org, user and credential scopes", () => {
    const policy = resolveEffectivePolicy({ ...ctx, userId: "user-1", agentType: "site_builder" });

    // Org scope: platform layers (hardCaps + override/defaults) ∩ org policy ∩ agent-type policy.
    //   monthly: min(7000, 6000, 5500, 3500) = 3500
    //   run:     min(2000, 800, 900) = 800
    //   rate:    min(30, 25, 20) = 20
    //   conc:    min(10, 6, 8, 1) = 1
    expect(policy.platform.limits.org).toEqual({
      monthlyTokens: 3500,
      runTokens: 800,
      ratePerMinute: 20,
      concurrency: 1,
    });
    // User scope adds platform user defaults (override user run cap replaces the default), member.
    //   monthly: min(3500, 4500, 4000) = 3500
    //   run:     min(800, 550 (override user), 600) = 550
    //   rate:    min(20, 15, 18) = 15
    //   conc:    min(1, 7, 9) = 1
    expect(policy.platform.limits.user).toEqual({
      monthlyTokens: 3500,
      runTokens: 550,
      ratePerMinute: 15,
      concurrency: 1,
    });
  });

  it("narrows the credential scope with the credential's own caps only at that scope", () => {
    const policy = resolveEffectivePolicy({ ...ctx, userId: "user-1", agentType: "site_builder" });
    const credential = policy.platform.credentials.find(
      (entry) => entry.credential.id === "cred-plat-openai",
    );
    expect(credential).toBeDefined();
    const credentialScope = withLimits(policy.platform.limits.user, credential!.credential.limits);
    expect(credentialScope).toEqual({
      monthlyTokens: 3000,
      runTokens: 550,
      ratePerMinute: 12,
      concurrency: 1,
    });
    // The org/user scopes do not include the credential cap.
    expect(policy.platform.limits.org.monthlyTokens).toBe(3500);
    expect(policy.platform.limits.user.monthlyTokens).toBe(3500);
  });

  it("allows an override to raise a cap above the platform default, never above the hard cap", () => {
    const raised = baseContext({
      platformPolicy: platformPolicy({
        defaultModel: ref("prov-openai", "gpt-a"),
        limitDefaults: { monthlyTokens: 1000, runTokens: 100 },
        hardCaps: { monthlyTokens: 3000, runTokens: 2500 },
      }),
      platformOrgPolicy: platformOrgPolicy({
        limits: { monthlyTokens: 2000, runTokens: 4000 },
      }),
    });
    const policy = resolveEffectivePolicy(raised);
    expect(policy.platform.limits.org.monthlyTokens).toBe(2000);
    // The override asked for 4000 run tokens; the platform hard cap (2500) still bounds it.
    expect(policy.platform.limits.org.runTokens).toBe(2500);
  });

  it("keeps the hard cap when no override is active (platform defaults apply)", () => {
    const noOverride = baseContext({
      platformPolicy: platformPolicy({
        defaultModel: ref("prov-openai", "gpt-a"),
        limitDefaults: { monthlyTokens: 1000, runTokens: 100 },
        hardCaps: { monthlyTokens: 3000, runTokens: 2500 },
      }),
    });
    const policy = resolveEffectivePolicy(noOverride);
    expect(policy.platform.limits.org).toMatchObject({ monthlyTokens: 1000, runTokens: 100 });
  });
});

describe("allowlist intersection", () => {
  const ctx = policyContext({
    orgId: "org-1",
    now: NOW,
    providers: [OPENAI, ANTHROPIC, ORG_GATEWAY],
    models: MODELS,
    platformPolicy: platformPolicy({
      defaultModel: ref("prov-openai", "gpt-a"),
      allowedModels: null,
      allowedProviders: null,
    }),
    platformOrgPolicy: platformOrgPolicy({
      allowedModels: [ref("prov-openai", "gpt-a"), ref("prov-anthropic", "claude-a")],
    }),
    orgPolicy: orgPolicy({
      allowedModels: [
        ref("prov-openai", "gpt-a"),
        ref("prov-openai", "gpt-b"),
        ref("prov-anthropic", "claude-a"),
        ref("prov-org", "org-m"),
      ],
    }),
    memberPolicy: memberPolicy({
      allowedModels: [
        ref("prov-openai", "gpt-a"),
        ref("prov-openai", "gpt-b"),
        ref("prov-anthropic", "claude-a"),
      ],
    }),
    credentials: [
      platformCredential({
        modelAllowlist: [ref("prov-openai", "gpt-a"), ref("prov-openai", "gpt-b")],
      }),
      credential({
        id: "cred-plat-anthropic",
        providerId: "prov-anthropic",
        label: "Platform Anthropic",
        modelAllowlist: [ref("prov-anthropic", "claude-a")],
      }),
      byokCredential({
        id: "cred-byok",
        providerId: "prov-openai",
        modelAllowlist: [ref("prov-openai", "gpt-b")],
      }),
      byokCredential({
        id: "cred-byok-org",
        providerId: "prov-org",
        vaultPath: "noname/orgs/org-1/llm/cred-byok-org",
        modelAllowlist: null,
      }),
    ],
  });

  it("intersects platform/override/org/member/agent-type/credential allowlists on the platform path", () => {
    const policy = resolveEffectivePolicy({
      ...ctx,
      agentType: "site_builder",
      orgPolicy: orgPolicy({
        ...orgPolicy({}),
        allowedModels: ctx.orgPolicy!.allowedModels,
        agentTypeOverrides: {
          site_builder: {
            allowedModels: [ref("prov-openai", "gpt-a"), ref("prov-anthropic", "claude-a")],
          },
        },
      }),
    });
    // gpt-b: excluded by override allowlist and by the member allowlist.
    // gpt-c: unavailable. claude-a: allowed by every layer and its credential allowlist.
    expect(
      modelRefsEqual(policy.platform.allowedModels, [
        ref("prov-openai", "gpt-a"),
        ref("prov-anthropic", "claude-a"),
      ]),
    ).toBe(true);
  });

  it("does not apply platform curation/allowlists to BYOK — only org/member/scope and credential allowlists", () => {
    const policy = resolveEffectivePolicy(ctx);
    // BYOK: org ∩ member ∩ credential allowlist = gpt-b (platform override allowlist would exclude it).
    expect(modelRefsEqual(policy.byok.allowedModels, [ref("prov-openai", "gpt-b")])).toBe(true);
  });

  it("excludes models that are unavailable or whose provider is disabled", () => {
    const ctxWithDisabledProvider = {
      ...ctx,
      providers: [OPENAI, { ...ANTHROPIC, status: "disabled" as const }, ORG_GATEWAY],
      credentials: [
        platformCredential({ modelAllowlist: null }),
        credential({
          id: "cred-plat-anthropic",
          providerId: "prov-anthropic",
          label: "Platform Anthropic",
        }),
        byokCredential({ id: "cred-byok", providerId: "prov-openai", modelAllowlist: null }),
      ],
    };
    const policy = resolveEffectivePolicy(ctxWithDisabledProvider);
    const platformModels = policy.platform.allowedModels.map((entry) => entry.modelId);
    expect(platformModels).toContain("gpt-a");
    expect(platformModels).not.toContain("gpt-c");
    expect(platformModels).not.toContain("claude-a");
  });
});

describe("default model chain: key → agent/member → org → override → platform; no silent fallback", () => {
  const baseModels = MODELS;
  const platformCreds = [
    platformCredential({ defaultModel: null }),
    credential({
      id: "cred-plat-anthropic",
      providerId: "prov-anthropic",
      label: "Platform Anthropic",
    }),
  ];

  function ctx(overrides: Parameters<typeof policyContext>[0]) {
    return policyContext({
      providers: [OPENAI, ANTHROPIC, ORG_GATEWAY],
      models: baseModels,
      platformPolicy: platformPolicy({ defaultModel: ref("prov-openai", "gpt-a") }),
      credentials: platformCreds,
      ...overrides,
    });
  }

  it("uses the platform default when nothing more specific is set", () => {
    const policy = resolveEffectivePolicy(ctx({}));
    expect(policy.platform.defaultModel).toEqual(ref("prov-openai", "gpt-a"));
    expect(policy.platform.defaultModelSource).toBe("platform");
    expect(policy.platform.defaultIssue).toBeNull();
  });

  it("prefers org → override → platform in that order", () => {
    const withOrg = resolveEffectivePolicy(
      ctx({
        platformOrgPolicy: platformOrgPolicy({ defaultModel: ref("prov-anthropic", "claude-a") }),
        orgPolicy: orgPolicy({ defaultModel: ref("prov-openai", "gpt-a") }),
      }),
    );
    expect(withOrg.platform.defaultModel).toEqual(ref("prov-openai", "gpt-a"));
    expect(withOrg.platform.defaultModelSource).toBe("org");

    const withOverride = resolveEffectivePolicy(
      ctx({
        platformOrgPolicy: platformOrgPolicy({ defaultModel: ref("prov-anthropic", "claude-a") }),
      }),
    );
    expect(withOverride.platform.defaultModel).toEqual(ref("prov-anthropic", "claude-a"));
    expect(withOverride.platform.defaultModelSource).toBe("platform_override");
  });

  it("puts a member default before the org default, and the credential default before both", () => {
    const withMember = resolveEffectivePolicy(
      ctx({
        userId: "user-1",
        platformPolicy: platformPolicy({
          defaultModel: ref("prov-openai", "gpt-a"),
          defaultCredentialId: "cred-plat-openai",
        }),
        memberPolicy: memberPolicy({ defaultModel: ref("prov-anthropic", "claude-a") }),
        orgPolicy: orgPolicy({ defaultModel: ref("prov-openai", "gpt-a") }),
      }),
    );
    expect(withMember.platform.defaultModel).toEqual(ref("prov-anthropic", "claude-a"));
    expect(withMember.platform.defaultModelSource).toBe("member");

    const withCredentialDefault = resolveEffectivePolicy(
      ctx({
        userId: "user-1",
        platformPolicy: platformPolicy({
          defaultModel: ref("prov-openai", "gpt-a"),
          defaultCredentialId: "cred-plat-openai",
        }),
        memberPolicy: memberPolicy({ defaultModel: ref("prov-anthropic", "claude-a") }),
        orgPolicy: orgPolicy({ defaultModel: ref("prov-openai", "gpt-a") }),
        credentials: [
          platformCredential({ defaultModel: ref("prov-openai", "gpt-b") }),
          ...platformCreds.slice(1),
        ],
      }),
    );
    expect(withCredentialDefault.platform.defaultModel).toEqual(ref("prov-openai", "gpt-b"));
    expect(withCredentialDefault.platform.defaultModelSource).toBe("credential");
  });

  it("reports an invalid default as a typed issue instead of falling through to a lower default", () => {
    const policy = resolveEffectivePolicy(
      ctx({
        userId: "user-1",
        platformPolicy: platformPolicy({
          defaultModel: ref("prov-openai", "gpt-a"),
          allowedModels: [ref("prov-openai", "gpt-a")],
        }),
        memberPolicy: memberPolicy({ defaultModel: ref("prov-openai", "gpt-b") }),
        orgPolicy: orgPolicy({ defaultModel: ref("prov-openai", "gpt-a") }),
      }),
    );
    // gpt-b is the member's default but is outside the platform allowlist; gpt-a would have
    // worked at the org/platform level, but the resolver must not silently fall back.
    expect(policy.platform.defaultModel).toBeNull();
    expect(policy.platform.defaultIssue).toMatchObject({
      code: "LLM_MODEL_NOT_ALLOWED",
      source: "member",
      model: ref("prov-openai", "gpt-b"),
    });
  });

  it("has no default when no layer names one (LLM_NO_DEFAULT_MODEL is thrown by selection)", () => {
    const policy = resolveEffectivePolicy(ctx({ platformPolicy: platformPolicy({}) }));
    expect(policy.platform.defaultModel).toBeNull();
    expect(policy.platform.defaultIssue).toBeNull();
  });

  it("resolves BYOK defaults from the BYOK chain only (credential → member → org), never platform defaults", () => {
    const policy = resolveEffectivePolicy(
      ctx({
        platformPolicy: platformPolicy({
          defaultModel: ref("prov-openai", "gpt-a"),
          allowedModels: [ref("prov-openai", "gpt-a")],
        }),
        orgPolicy: orgPolicy({
          allowedModels: [ref("prov-openai", "gpt-a"), ref("prov-openai", "gpt-b")],
        }),
        credentials: [
          platformCredential(),
          byokCredential({ id: "cred-byok", providerId: "prov-openai", defaultModel: null }),
        ],
      }),
    );
    expect(policy.byok.available).toBe(true);
    // No credential/member/org default → no BYOK default; the platform default is not in the BYOK chain.
    expect(policy.byok.defaultModel).toBeNull();
    expect(policy.byok.defaultIssue).toBeNull();
    // The platform path still resolves its own default.
    expect(policy.platform.defaultModel).toEqual(ref("prov-openai", "gpt-a"));

    const withOrgDefault = resolveEffectivePolicy(
      ctx({
        orgPolicy: orgPolicy({ defaultModel: ref("prov-openai", "gpt-b") }),
        credentials: [
          platformCredential(),
          byokCredential({ id: "cred-byok", providerId: "prov-openai" }),
        ],
      }),
    );
    expect(withOrgDefault.byok.defaultModel).toEqual(ref("prov-openai", "gpt-b"));
    expect(withOrgDefault.byok.defaultModelSource).toBe("org");
  });
});

describe("override/trial expiry at resolution time", () => {
  function expiredContext(override: Parameters<typeof platformOrgPolicy>[0]) {
    return baseContext({
      platformPolicy: platformPolicy({
        defaultModel: ref("prov-openai", "gpt-a"),
        allowedModels: [ref("prov-openai", "gpt-a")],
        limitDefaults: { monthlyTokens: 1000, runTokens: 100 },
        hardCaps: { monthlyTokens: 5000, runTokens: 5000 },
      }),
      platformOrgPolicy: platformOrgPolicy({
        defaultModel: ref("prov-openai", "gpt-b"),
        allowedModels: [ref("prov-openai", "gpt-a"), ref("prov-openai", "gpt-b")],
        limits: { monthlyTokens: 3000, runTokens: 3000 },
        ...override,
      }),
    });
  }

  it("applies an active override (future expiry) and its grants", () => {
    const future = new Date(NOW.getTime() + 86_400_000);
    const policy = resolveEffectivePolicy(expiredContext({ expiresAt: future }));
    expect(policy.override.state).toBe("active");
    expect(policy.override.active).toBe(true);
    expect(policy.platform.allowedModels.map((entry) => entry.modelId)).toEqual(["gpt-a", "gpt-b"]);
    expect(policy.platform.defaultModel).toEqual(ref("prov-openai", "gpt-b"));
    expect(policy.platform.limits.org.monthlyTokens).toBe(3000);
  });

  it("ignores an expired override: defaults return and its extra model/raised limits disappear", () => {
    const past = new Date(NOW.getTime() - 1000);
    const ctx = expiredContext({ expiresAt: past, reason: "trial extension" });
    const policy = resolveEffectivePolicy(ctx);
    expect(policy.override).toMatchObject({ present: true, active: false, state: "expired" });
    expect(policy.override.reason).toBe("trial extension");
    expect(policy.platform.available).toBe(true);
    // Default reverts to the platform default; the override's extra model is gone; its raised cap is gone.
    expect(policy.platform.defaultModel).toEqual(ref("prov-openai", "gpt-a"));
    expect(policy.platform.defaultModelSource).toBe("platform");
    expect(policy.platform.allowedModels.map((entry) => entry.modelId)).toEqual(["gpt-a"]);
    expect(policy.platform.limits.org.monthlyTokens).toBe(1000);
  });

  it("reports the expired grant when a caller asks for a model the override had allowed", () => {
    const past = new Date(NOW.getTime() - 1000);
    const ctx = expiredContext({ expiresAt: past });
    expect(modelWouldNeedExpiredOverride(ctx, ref("prov-openai", "gpt-b"))).toBe(
      "LLM_OVERRIDE_EXPIRED",
    );
    expect(modelWouldNeedExpiredOverride(ctx, ref("prov-openai", "gpt-a"))).toBeNull();
  });

  it("evaluates trial_end expiry independently of expires_at", () => {
    const past = new Date(NOW.getTime() - 1000);
    const future = new Date(NOW.getTime() + 86_400_000);
    const ctx = expiredContext({ trialEnd: past, expiresAt: future });
    expect(modelWouldNeedExpiredOverride(ctx, ref("prov-openai", "gpt-b"))).toBe(
      "LLM_TRIAL_EXPIRED",
    );
    const policy = resolveEffectivePolicy(ctx);
    expect(policy.override.state).toBe("trial_expired");
    expect(policy.platform.defaultModel).toEqual(ref("prov-openai", "gpt-a"));
  });

  it("evaluates expiry exactly at the boundary (<= now is expired)", () => {
    expect(resolveOverrideState(platformOrgPolicy({ expiresAt: NOW }), NOW).state).toBe("expired");
    expect(resolveOverrideState(platformOrgPolicy({ trialEnd: NOW }), NOW).state).toBe(
      "trial_expired",
    );
    expect(
      resolveOverrideState(platformOrgPolicy({ expiresAt: new Date(NOW.getTime() + 1) }), NOW)
        .state,
    ).toBe("active");
  });
});

describe("revoked/disabled/expired credentials fail closed at resolution", () => {
  it("classifies each unusable credential state with its typed error", () => {
    expect(credentialStateError(credential({ status: "revoked" }), NOW)?.code).toBe(
      "LLM_CREDENTIAL_REVOKED",
    );
    expect(credentialStateError(credential({ status: "disabled" }), NOW)?.code).toBe(
      "LLM_CREDENTIAL_DISABLED",
    );
    expect(
      credentialStateError(credential({ expiresAt: new Date(NOW.getTime() - 1) }), NOW)?.code,
    ).toBe("LLM_CREDENTIAL_EXPIRED");
    expect(
      credentialStateError(credential({ expiresAt: new Date(NOW.getTime() + 1) }), NOW),
    ).toBeNull();
    expect(credentialStateError(credential(), NOW)).toBeNull();
  });

  it("excludes revoked/disabled/expired credentials from the eligible pool", () => {
    const ctx = baseContext({
      credentials: [
        platformCredential({ id: "cred-revoked", status: "revoked" }),
        platformCredential({ id: "cred-disabled", status: "disabled" }),
        platformCredential({ id: "cred-expired", expiresAt: new Date(NOW.getTime() - 1) }),
        platformCredential({ id: "cred-active" }),
      ],
    });
    const policy = resolveEffectivePolicy(ctx);
    expect(policy.platform.credentials.map((entry) => entry.credential.id)).toEqual([
      "cred-active",
    ]);
  });

  it("treats a pool with no active credential as unavailable rather than falling back", () => {
    const ctx = baseContext({
      credentials: [platformCredential({ status: "revoked" })],
    });
    const policy = resolveEffectivePolicy(ctx);
    expect(policy.platform.available).toBe(false);
    expect(policy.platform.unavailableCode).toBe("LLM_NO_ELIGIBLE_CREDENTIAL");
    expect(policy.platform.allowedModels).toEqual([]);
  });
});

describe("alert thresholds (notify-only) resolution", () => {
  it("takes the most specific tenant-set threshold, else the override/platform threshold", () => {
    const withOrg = baseContext({
      platformPolicy: platformPolicy({ alertThresholds: { monthlyTokensPercent: 50 } }),
      orgPolicy: orgPolicy({ alertThresholds: { monthlyTokensPercent: 80 } }),
    });
    expect(resolveEffectivePolicy(withOrg).platform.alertThresholds).toEqual({
      monthlyTokensPercent: 80,
    });

    const withPlatform = baseContext({
      platformPolicy: platformPolicy({ alertThresholds: { monthlyTokensPercent: 50 } }),
    });
    expect(resolveEffectivePolicy(withPlatform).platform.alertThresholds).toEqual({
      monthlyTokensPercent: 50,
    });

    const none = baseContext({});
    expect(resolveEffectivePolicy(none).platform.alertThresholds).toBeNull();
  });

  it("applies a platform-configured alert threshold to the BYOK path too (notify-only, tenant request)", () => {
    const ctx = baseContext({
      platformOrgPolicy: platformOrgPolicy({ alertThresholds: { monthlyTokensPercent: 90 } }),
      credentials: [byokCredential({ id: "cred-byok" })],
    });
    expect(resolveEffectivePolicy(ctx).byok.alertThresholds).toEqual({ monthlyTokensPercent: 90 });
  });
});

describe("small helpers", () => {
  it("compares model refs and redacts key material to last4", () => {
    expect(modelRefEquals(ref("p", "m"), ref("p", "m"))).toBe(true);
    expect(modelRefEquals(ref("p", "m"), ref("p", "n"))).toBe(false);
    expect(modelRefEquals(null, ref("p", "m"))).toBe(false);
    expect(modelRefsEqual([ref("p", "m")], [ref("p", "m")])).toBe(true);
    expect(modelRefsEqual([ref("p", "m")], [ref("p", "n")])).toBe(false);
    expect(last4Of("sk-abcdefgh1234")).toBe("1234");
    expect(last4Of("short")).toBeNull();
  });
});

describe("platform-org override allowlists and funding flags (review P1-1/P1-4)", () => {
  const gptA = ref("prov-openai", "gpt-a");
  const claudeA = ref("prov-anthropic", "claude-a");
  const bothPlatformCreds = [
    platformCredential(),
    credential({
      id: "cred-plat-anthropic",
      providerId: "prov-anthropic",
      label: "Platform Anthropic",
    }),
  ];

  it("a limits-only override (allowed_models = null) keeps the platform allowlist instead of dropping it", () => {
    const ctx = baseContext({
      platformPolicy: platformPolicy({ defaultModel: gptA, allowedModels: [gptA, claudeA] }),
      platformOrgPolicy: platformOrgPolicy({ limits: { monthlyTokens: 1000 } }),
      credentials: bothPlatformCreds,
    });
    const policy = resolveEffectivePolicy(ctx);
    expect(policy.override.active).toBe(true);
    // Before the fix, null replaced the platform layer and every platform model was dropped.
    expect(modelRefsEqual(policy.platform.allowedModels, [gptA, claudeA])).toBe(true);
    expect(policy.platform.defaultModel).toEqual(gptA);
  });

  it("an active override's non-empty curated list can add a model", () => {
    const ctx = baseContext({
      platformPolicy: platformPolicy({
        defaultModel: gptA,
        allowedModels: [gptA],
        limitDefaults: { monthlyTokens: 5000 },
        hardCaps: { monthlyTokens: 50_000 },
      }),
      platformOrgPolicy: platformOrgPolicy({ allowedModels: [gptA, claudeA] }),
      credentials: bothPlatformCreds,
    });
    expect(
      modelRefsEqual(resolveEffectivePolicy(ctx).platform.allowedModels, [gptA, claudeA]),
    ).toBe(true);
  });

  it("treats an explicit empty curated list as deny-all, never as unset (round 2 P2-H)", () => {
    // Each empty list curates that dimension to nothing: it must NOT widen back to platform defaults.
    for (const empty of [{ allowedModels: [] }, { allowedProviders: [] }, { credentialIds: [] }]) {
      const ctx = baseContext({
        platformPolicy: platformPolicy({ defaultModel: gptA, allowedModels: [gptA, claudeA] }),
        platformOrgPolicy: platformOrgPolicy({
          defaultModel: null,
          ...empty,
        }),
        credentials: bothPlatformCreds,
      });
      const policy = resolveEffectivePolicy(ctx);
      if ("allowedModels" in empty) {
        expect(modelRefsEqual(policy.platform.allowedModels, [])).toBe(true);
      }
      if ("allowedProviders" in empty || "credentialIds" in empty) {
        expect(policy.platform.credentials).toEqual([]);
        expect(policy.platform.available).toBe(false);
      }
    }
  });

  it("still uses platform defaults when the lists are explicitly null (unset)", () => {
    const ctx = baseContext({
      platformPolicy: platformPolicy({ defaultModel: gptA, allowedModels: [gptA, claudeA] }),
      platformOrgPolicy: platformOrgPolicy({
        allowedModels: null,
        allowedProviders: null,
        credentialIds: null,
      }),
      credentials: bothPlatformCreds,
    });
    const policy = resolveEffectivePolicy(ctx);
    expect(modelRefsEqual(policy.platform.allowedModels, [gptA, claudeA])).toBe(true);
    expect(policy.platform.credentials.map((entry) => entry.credential.id).sort()).toEqual([
      "cred-plat-anthropic",
      "cred-plat-openai",
    ]);
  });

  it("excludes legacy scope/funding-mismatched credentials from both pools (round 2 P2-I)", () => {
    const legacyOrgPlatformFunded = credential({
      id: "cred-legacy-org-platform",
      scope: "org",
      orgId: "org-1",
      funding: "platform",
      providerId: "prov-openai",
      vaultPath: "noname/platform/llm/cred-legacy-org-platform",
    });
    const legacyPlatformTenantFunded = credential({
      id: "cred-legacy-platform-tenant",
      scope: "platform",
      orgId: null,
      funding: "tenant",
      providerId: "prov-openai",
      vaultPath: "noname/orgs/org-1/llm/cred-legacy-platform-tenant",
    });
    const ctx = baseContext({
      credentials: [legacyOrgPlatformFunded, legacyPlatformTenantFunded],
    });
    const policy = resolveEffectivePolicy(ctx);
    // Neither mismatched row may pay platform or BYOK runs (even though the org-scoped one is visible
    // to org-1 and its funding says "platform").
    expect(policy.platform.credentials).toEqual([]);
    expect(policy.platform.available).toBe(false);
    expect(policy.byok.credentials).toEqual([]);
    expect(policy.byok.available).toBe(false);
  });

  it("expiry restores platform defaults (the expired override's allowlist/default/limits disappear)", () => {
    const ctx = baseContext({
      platformPolicy: platformPolicy({
        defaultModel: gptA,
        allowedModels: [gptA],
        limitDefaults: { monthlyTokens: 5000 },
        hardCaps: { monthlyTokens: 50_000 },
      }),
      platformOrgPolicy: platformOrgPolicy({
        allowedModels: [gptA, claudeA],
        defaultModel: claudeA,
        limits: { monthlyTokens: 10 },
        expiresAt: new Date(NOW.getTime() - 1000),
      }),
      credentials: bothPlatformCreds,
    });
    const policy = resolveEffectivePolicy(ctx);
    expect(policy.override.state).toBe("expired");
    expect(modelRefsEqual(policy.platform.allowedModels, [gptA])).toBe(true);
    expect(policy.platform.defaultModel).toEqual(gptA);
    expect(policy.platform.limits.org.monthlyTokens).toBe(5000);
  });

  it("exposes allowPlatformFallback, fundingOverride and platformForced on the effective policy", () => {
    const plain = resolveEffectivePolicy(baseContext());
    expect(plain.allowPlatformFallback).toBe(false);
    expect(plain.fundingOverride).toBeNull();
    expect(plain.platformForced).toBe(false);

    const fallbackOn = resolveEffectivePolicy(
      baseContext({ orgPolicy: orgPolicy({ allowPlatformFallback: true }) }),
    );
    expect(fallbackOn.allowPlatformFallback).toBe(true);

    const forced = resolveEffectivePolicy(
      baseContext({ platformOrgPolicy: platformOrgPolicy({ fundingOverride: "platform" }) }),
    );
    expect(forced.platformForced).toBe(true);
    expect(forced.fundingOverride).toBe("platform");
    expect(forced.platform.available).toBe(true);

    // A disabled override is inactive: its funding_override does not force platform.
    const disabled = resolveEffectivePolicy(
      baseContext({
        platformOrgPolicy: platformOrgPolicy({ fundingOverride: "platform", enabled: false }),
      }),
    );
    expect(disabled.platformForced).toBe(false);
    expect(disabled.fundingOverride).toBeNull();
    expect(disabled.platform.available).toBe(false);
  });
});
