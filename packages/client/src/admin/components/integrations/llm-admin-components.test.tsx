// @vitest-environment happy-dom
import {
  type ComponentRegistry,
  createStateStore,
  JSONUIProvider,
  type SetState,
} from "@json-render/react";
import { adminAiSpec, adminPlatformLlmSpec } from "@noname/layout-defaults/specs";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_STATE } from "../../../core/admin-state";
import { handlers } from "../../../platform/handlers";
import { PlatformLlmAdmin, type PlatformLlmAdminLabels } from "../platform/PlatformLlmAdmin";
import { LlmSettingsAdmin, type LlmSettingsAdminLabels } from "./LlmSettingsAdmin";
import { ModelPicker } from "./llm-admin-widgets";

/**
 * Component tests for the two LLM consoles, rendered in the real JSON-UI provider (the same wiring
 * the admin shell uses) with a stubbed `fetch` at the API boundary.
 *
 * They cover: rendering every section from the wire shapes, secret/platform-internal redaction, the
 * unfiltered key-remaining source, revoked-credential affordances, unique DOM ids, typed server
 * errors, the member-roster fallback, the policy read-only affordance, platform org selection +
 * Refresh consistency, and the actual request bodies of policy/override/credential mutations.
 */
const hoisted = vi.hoisted(() => ({
  session: {
    permissions: ["integrations:manage", "agent:manage", "auth:manage"],
  } as { permissions: string[] } | null,
}));

vi.mock("../../../auth/admin-access", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../auth/admin-access")>();
  return {
    ...actual,
    useAdminRouteState: () => ({
      state: "allowed",
      allowed: true,
      session: hoisted.session,
      retry: () => undefined,
    }),
    useAdminSession: () => ({
      loading: false,
      session: hoisted.session,
      retry: () => undefined,
    }),
  };
});

vi.mock("../../../auth/org", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../auth/org")>();
  return { ...actual, requireStoreSlug: () => "acme" };
});

const AT = "2026-12-23T10:00:00.000Z";
const LIMITS = { monthlyTokens: null, runTokens: null, ratePerMinute: null, concurrency: null };

const PLATFORM_PROVIDER = {
  id: "prov-plat",
  scope: "platform" as const,
  orgId: null,
  name: "OpenAI",
  kind: "openai_compatible" as const,
  baseUrl: "https://api.openai.com/v1",
  status: "active" as const,
  capabilities: {},
  createdBy: "operator-1",
  createdAt: AT,
  updatedAt: AT,
};

/** Tenant-view platform row as the server projects it (private internals are not expected). */
const TENANT_PLATFORM_PROVIDER = {
  ...PLATFORM_PROVIDER,
  baseUrl: "https://private.proxy.internal/v1",
  capabilities: { secret: "sk-platform-private" },
  createdBy: "platform-operator-private",
};

const ORG_PROVIDER = {
  ...PLATFORM_PROVIDER,
  id: "prov-org",
  scope: "org" as const,
  orgId: "org-1",
  name: "Acme gateway",
  baseUrl: "https://llm.acme.example/v1",
  createdBy: "user-1",
};

/** An org provider with no baseUrl: the console must say "provider default endpoint", not "platform". */
const ORG_ANTHROPIC_PROVIDER = {
  ...ORG_PROVIDER,
  id: "prov-anth",
  name: "Anthropic direct",
  kind: "anthropic" as const,
  baseUrl: null,
};

function orgCredential(overrides: Record<string, unknown> = {}) {
  return {
    id: "cred-1",
    providerId: "prov-org",
    providerName: "Acme gateway",
    providerKind: "openai_compatible" as const,
    scope: "org" as const,
    orgId: "org-1",
    label: "Production key",
    funding: "tenant" as const,
    status: "active" as const,
    expiresAt: null,
    modelAllowlist: null,
    defaultModel: null,
    limits: { monthlyTokens: 100_000 },
    last4: "1234",
    governance: {
      platformManaged: false,
      disabledReason: null,
      disabledAt: null,
      disabledBy: null,
      revokedReason: null,
      revokedAt: null,
      revokedBy: null,
      // Markers that must never be rendered (secrets/platform ids in governance notes).
      notes: {
        apiKey: "sk-should-not-render",
        platformCredentialId: "cred-plat-SECRET",
      },
    },
    createdBy: "user-1",
    updatedBy: "user-1",
    createdAt: AT,
    updatedAt: AT,
    ...overrides,
  };
}

const ORG_CREDENTIAL = orgCredential();
const ORG_CREDENTIAL_TWO = orgCredential({
  id: "cred-2",
  label: "Backup key",
  last4: "5678",
});
const ORG_CREDENTIAL_REVOKED = orgCredential({
  id: "cred-3",
  label: "Old key",
  last4: "0000",
  status: "revoked",
});

const ORG_MODEL = {
  id: "model-1",
  providerId: "prov-org",
  modelId: "gpt-x",
  displayName: "GPT X",
  source: "manual" as const,
  available: true,
  lastSeenAt: null,
  metadata: {},
  createdAt: AT,
  updatedAt: AT,
};

const ORG_POLICY = {
  orgId: "org-1",
  defaultModel: null,
  allowedModels: null,
  limits: LIMITS,
  defaultCredentialId: "cred-1",
  defaultCredentialPerProvider: { "prov-org": "cred-2" },
  userDefaults: LIMITS,
  agentTypeOverrides: {},
  channelOverrides: {},
  allowPlatformFallback: true,
  alertThresholds: null,
  updatedBy: null,
  updatedAt: null,
};

const EFFECTIVE = {
  orgId: "org-1",
  userId: null,
  agentType: null,
  channel: null,
  allowPlatformFallback: true,
  fundingOverride: null,
  platformForced: false,
  platform: {
    available: true,
    unavailableCode: null,
    unavailableReason: null,
    allowedModels: [{ providerId: "prov-plat", modelId: "gpt-a" }],
    defaultModel: { providerId: "prov-plat", modelId: "gpt-a" },
    defaultModelSource: "platform_policy",
    defaultCredentialId: null,
    limits: LIMITS,
    alertThresholds: null,
  },
  byok: {
    available: true,
    unavailableCode: null,
    unavailableReason: null,
    allowedModels: [{ providerId: "prov-org", modelId: "gpt-x" }],
    defaultModel: { providerId: "prov-org", modelId: "gpt-x" },
    defaultModelSource: "org_policy",
    defaultCredentialId: "cred-1",
    limits: LIMITS,
    alertThresholds: null,
  },
  override: {
    present: true,
    active: true,
    state: "active",
    expiresAt: "2026-12-31T00:00:00.000Z",
    trialEnd: "2026-12-30T00:00:00.000Z",
    reason: "Pilot extension",
  },
  alertThresholds: null,
};

const USAGE_FILTERED = {
  items: [
    {
      id: "u-own",
      orgId: "org-1",
      userId: "user-1",
      agentType: "site_builder",
      runId: "run-1",
      taskId: null,
      credentialId: "cred-1",
      providerId: "prov-org",
      funding: "tenant",
      model: "gpt-x",
      tokensIn: 30_000,
      tokensOut: 10_000,
      tokensTotal: 40_000,
      period: "2026-12",
      createdAt: AT,
    },
  ],
  nextCursor: null,
  summary: {
    orgId: "org-1",
    period: "2026-12",
    total: { tokensIn: 30_000, tokensOut: 10_000, tokensTotal: 40_000, runs: 1 },
    byCredential: [
      { key: "cred-1", tokensIn: 30_000, tokensOut: 10_000, tokensTotal: 40_000, runs: 1 },
    ],
    byUser: [{ key: "user-1", tokensIn: 30_000, tokensOut: 10_000, tokensTotal: 40_000, runs: 1 }],
    byModel: [{ key: "gpt-x", tokensIn: 30_000, tokensOut: 10_000, tokensTotal: 40_000, runs: 1 }],
    byFunding: [
      { key: "tenant", tokensIn: 30_000, tokensOut: 10_000, tokensTotal: 40_000, runs: 1 },
    ],
  },
};

const KEY_SUMMARY = {
  orgId: "org-1",
  period: "2026-12",
  total: { tokensIn: 100_000, tokensOut: 30_000, tokensTotal: 130_000, runs: 3 },
  byCredential: [
    { key: "cred-1", tokensIn: 30_000, tokensOut: 10_000, tokensTotal: 40_000, runs: 1 },
    { key: "cred-2", tokensIn: 67_000, tokensOut: 23_000, tokensTotal: 90_000, runs: 1 },
    { key: "platform", tokensIn: 3_000, tokensOut: 1_000, tokensTotal: 4_000, runs: 1 },
  ],
  byUser: [{ key: "user-1", tokensIn: 100_000, tokensOut: 30_000, tokensTotal: 130_000, runs: 3 }],
  byModel: [{ key: "gpt-x", tokensIn: 100_000, tokensOut: 30_000, tokensTotal: 130_000, runs: 3 }],
  byFunding: [
    { key: "tenant", tokensIn: 97_000, tokensOut: 29_000, tokensTotal: 126_000, runs: 2 },
    { key: "platform", tokensIn: 3_000, tokensOut: 1_000, tokensTotal: 4_000, runs: 1 },
  ],
};

const PLATFORM_CREDENTIAL = orgCredential({
  id: "cred-plat-SECRET",
  providerId: "prov-plat",
  providerName: "OpenAI",
  scope: "platform",
  orgId: null,
  label: "Platform key",
  funding: "platform",
  last4: "9999",
  limits: {},
});
const PLATFORM_CREDENTIAL_DISABLED = orgCredential({
  id: "cred-plat-disabled",
  providerId: "prov-plat",
  providerName: "OpenAI",
  scope: "platform",
  orgId: null,
  label: "Platform standby",
  funding: "platform",
  status: "disabled",
  last4: "8888",
  limits: {},
  governance: { ...PLATFORM_CREDENTIAL.governance, disabledReason: "Paused" },
});
const PLATFORM_CREDENTIAL_REVOKED = orgCredential({
  id: "cred-plat-revoked",
  providerId: "prov-plat",
  providerName: "OpenAI",
  scope: "platform",
  orgId: null,
  label: "Platform old",
  funding: "platform",
  status: "revoked",
  last4: "7777",
  limits: {},
});

const PLATFORM_MODEL = {
  ...ORG_MODEL,
  id: "model-p",
  providerId: "prov-plat",
  modelId: "gpt-a",
  displayName: "GPT A",
};
const PLATFORM_MODEL_EXTRA = {
  ...PLATFORM_MODEL,
  id: "model-p2",
  modelId: "gpt-b",
  displayName: "GPT B",
};

const PLATFORM_POLICY = {
  defaultModel: { providerId: "prov-plat", modelId: "gpt-a" },
  defaultCredentialId: "cred-plat-SECRET",
  limitDefaults: LIMITS,
  hardCaps: { monthlyTokens: 100_000 },
  userDefaults: LIMITS,
  alertThresholds: null,
  updatedBy: null,
  updatedAt: null,
};

const ORG_ONE = {
  orgId: "org-1",
  slug: "acme",
  status: "active",
  plan: null,
  region: null,
  excludedReason: null,
  provisioningState: "ready" as const,
  isPlatform: false,
  purgeState: null,
  createdAt: AT,
  updatedAt: AT,
};
const ORG_TWO = { ...ORG_ONE, orgId: "org-2", slug: "beta" };

const PLATFORM_ORG_POLICY = {
  orgId: "org-1",
  enabled: true,
  fundingOverride: null,
  defaultModel: null,
  allowedModels: null,
  allowedProviders: null,
  limits: LIMITS,
  userLimits: {},
  credentialIds: null,
  trialEnd: null,
  reason: "Pilot",
  expiresAt: null,
  alertThresholds: null,
  updatedBy: null,
  updatedAt: null,
};

const PLATFORM_USAGE = {
  items: [
    {
      id: "up-1",
      orgId: "org-1",
      userId: "user-1",
      agentType: "site_builder",
      runId: "run-1",
      taskId: null,
      credentialId: "cred-plat-SECRET",
      providerId: "prov-plat",
      funding: "platform",
      model: "gpt-a",
      tokensIn: 10,
      tokensOut: 5,
      tokensTotal: 15,
      period: "2026-12",
      createdAt: AT,
    },
  ],
  nextCursor: "next-cursor",
  summary: {
    orgId: "org-1",
    period: "2026-12",
    total: { tokensIn: 10, tokensOut: 5, tokensTotal: 15, runs: 1 },
    byCredential: [
      { key: "cred-plat-SECRET", tokensIn: 10, tokensOut: 5, tokensTotal: 15, runs: 1 },
    ],
    byUser: [{ key: "user-1", tokensIn: 10, tokensOut: 5, tokensTotal: 15, runs: 1 }],
    byModel: [{ key: "gpt-a", tokensIn: 10, tokensOut: 5, tokensTotal: 15, runs: 1 }],
    byFunding: [{ key: "platform", tokensIn: 10, tokensOut: 5, tokensTotal: 15, runs: 1 }],
  },
};

const TENANT_LABELS = (
  Object.values(adminAiSpec.elements ?? {}).find(
    (element) => element.type === "LlmSettingsAdmin",
  ) as { props: LlmSettingsAdminLabels }
).props;
const TENANT_TOKENS_LABELS: LlmSettingsAdminLabels = { ...TENANT_LABELS, surface: "tokens" };
const TENANT_USAGE_LABELS: LlmSettingsAdminLabels = { ...TENANT_LABELS, surface: "usage" };
const PLATFORM_LABELS = (
  Object.values(adminPlatformLlmSpec.elements ?? {}).find(
    (element) => element.type === "PlatformLlmAdmin",
  ) as { props: PlatformLlmAdminLabels }
).props;

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

let container: HTMLDivElement;
let root: Root;
let store: ReturnType<typeof createStateStore>;

type ApiCall = { url: string; method: string; body: unknown };
type StubResponse = { status?: number; body: unknown };

const ok = (data: unknown): StubResponse => ({ status: 200, body: { data } });
const fail = (status: number, code: string, error: string): StubResponse => ({
  status,
  body: { error, code },
});

function defaultResponse(call: ApiCall): StubResponse {
  const { url, method } = call;
  if (method !== "GET") {
    if (method === "DELETE") return ok({ deleted: true });
    if (url.includes("/api/platform/llm/provider-setups:preview")) {
      const body = call.body as { providerId?: string } | undefined;
      const existing = Boolean(body?.providerId);
      return ok({
        ok: true,
        credentialVerified: true,
        verificationMethod: "models-endpoint",
        baseUrl: existing ? "https://api.openai.com/v1" : "https://api.new.example/v1",
        latencyMs: 23,
        models: existing
          ? [
              { modelId: "gpt-a", displayName: "GPT A" },
              { modelId: "gpt-b", displayName: "GPT B" },
            ]
          : [
              { modelId: "gpt-new", displayName: "GPT New" },
              { modelId: "gpt-a", displayName: "GPT A" },
            ],
      });
    }
    if (url.endsWith("/api/platform/llm/provider-setups")) {
      return ok({
        provider: {
          ...PLATFORM_PROVIDER,
          id: "prov-new",
          name: "OpenAI Two",
          baseUrl: "https://api.new.example/v1",
        },
        credential: {
          ...PLATFORM_CREDENTIAL,
          id: "cred-new",
          providerId: "prov-new",
          label: "Primary key",
          last4: "3456",
        },
        models: [
          {
            ...PLATFORM_MODEL,
            id: "model-new",
            providerId: "prov-new",
            modelId: "gpt-new",
            displayName: "GPT New",
          },
        ],
      });
    }
    if (url.endsWith("/api/platform/llm/credential-setups")) {
      return ok({ credential: PLATFORM_CREDENTIAL, models: [PLATFORM_MODEL] });
    }
    if (url.includes("/api/platform/llm/providers/") && url.endsWith("/models:manage")) {
      return ok({ models: [PLATFORM_MODEL, PLATFORM_MODEL_EXTRA] });
    }
    if (url.includes("/models:preview")) {
      return ok({
        ok: true,
        credentialVerified: false,
        verificationMethod: "none",
        providerId: "prov-org",
        providerKind: "openai_compatible",
        baseUrl: "https://llm.acme.example/v1",
        latencyMs: 17,
        models: [
          { modelId: "fetched-one", displayName: "Fetched One" },
          { modelId: "gpt-x", displayName: "GPT X" },
        ],
      });
    }
    if (url.includes("/models:import")) {
      return ok({
        models: [
          {
            ...ORG_MODEL,
            id: "model-imported",
            modelId: "fetched-one",
            displayName: "Fetched One",
          },
        ],
      });
    }
    if (url.includes("/credentials/") && url.endsWith("/test")) {
      return ok({
        ok: true,
        credentialVerified: false,
        verificationMethod: "none",
        providerId: "prov-org",
        providerKind: "openai_compatible",
        baseUrl: "https://llm.acme.example/v1",
        latencyMs: 42,
        models: [{ modelId: "gpt-x", displayName: "GPT X" }],
      });
    }
    if (url.includes("models:refresh")) {
      return ok({
        providerId: "prov-org",
        credentialId: "cred-1",
        status: "queued",
        retryable: false,
        fetched: null,
        error: null,
        acceptedAt: AT,
        updatedAt: AT,
      });
    }
    if (
      url.includes("/rotate") ||
      url.includes("/disable") ||
      url.includes("/enable") ||
      url.includes("/revoke")
    ) {
      return ok(ORG_CREDENTIAL);
    }
    if (url.includes("/status") || url.includes("/governance")) {
      return ok(PLATFORM_CREDENTIAL);
    }
    if (url.includes("/api/integrations/acme/llm/policy")) return ok(ORG_POLICY);
    if (url.includes("/api/integrations/acme/llm/credentials")) return ok(ORG_CREDENTIAL);
    if (url.includes("/api/integrations/acme/llm/providers")) return ok(ORG_PROVIDER);
    if (url.includes("/api/integrations/acme/llm/models")) return ok(ORG_MODEL);
    if (url.includes("/api/integrations/acme/llm/members/")) return ok({ policy: null });
    if (url.includes("/platform/llm/orgs/") && url.endsWith("/policy")) {
      return ok(PLATFORM_ORG_POLICY);
    }
    if (url.includes("/platform/llm/credentials")) return ok(PLATFORM_CREDENTIAL);
    if (url.includes("/platform/llm/providers")) return ok(PLATFORM_PROVIDER);
    if (url.includes("/platform/llm/models")) return ok(PLATFORM_MODEL);
    if (url.includes("/platform/llm/policy")) return ok(PLATFORM_POLICY);
    throw new Error(`unexpected mutation ${method} ${url}`);
  }
  if (url.includes("/api/auth/acme/users")) return ok({ items: [], nextCursor: null });
  if (url.includes("/models:refresh")) {
    const platform = url.includes("/api/platform/");
    return ok({
      providerId: platform ? "prov-plat" : "prov-org",
      credentialId: platform ? "cred-plat-SECRET" : "cred-1",
      status: "succeeded",
      retryable: false,
      fetched: 2,
      error: null,
      acceptedAt: AT,
      updatedAt: AT,
    });
  }
  if (url.includes("/api/integrations/acme/llm/usage")) return ok(USAGE_FILTERED);
  if (url.includes("/api/integrations/acme/llm/effective-policy")) return ok(EFFECTIVE);
  if (url.includes("/api/integrations/acme/llm/members/")) return ok({ policy: null });
  if (url.includes("/api/integrations/acme/llm/providers")) {
    return ok({ providers: [TENANT_PLATFORM_PROVIDER, ORG_PROVIDER, ORG_ANTHROPIC_PROVIDER] });
  }
  if (url.includes("/api/integrations/acme/llm/credentials")) {
    return ok({ credentials: [ORG_CREDENTIAL, ORG_CREDENTIAL_TWO] });
  }
  if (url.includes("/api/integrations/acme/llm/models")) return ok({ models: [ORG_MODEL] });
  if (url.includes("/api/integrations/acme/llm/policy")) return ok(ORG_POLICY);
  if (url.includes("/api/platform/tenants")) return ok({ tenants: [ORG_ONE, ORG_TWO] });
  if (url.includes("/api/platform/llm/org-policies")) {
    return ok({ policies: [PLATFORM_ORG_POLICY] });
  }
  if (url.includes("/platform/llm/orgs/") && url.endsWith("/effective-policy")) {
    return ok(EFFECTIVE);
  }
  if (url.includes("/platform/llm/orgs/") && url.includes("/policy")) return ok({ policy: null });
  if (url.includes("/platform/llm/usage")) return ok(PLATFORM_USAGE);
  if (url.includes("/platform/llm/providers")) {
    return ok({ providers: [PLATFORM_PROVIDER] });
  }
  if (url.includes("/platform/llm/credentials")) {
    return ok({ credentials: [PLATFORM_CREDENTIAL] });
  }
  if (url.includes("/platform/llm/models")) {
    return ok({ models: [PLATFORM_MODEL, PLATFORM_MODEL_EXTRA] });
  }
  if (url.includes("/platform/llm/policy")) return ok(PLATFORM_POLICY);
  throw new Error(`unexpected GET ${url}`);
}

function installFetch(
  override: (call: ApiCall) => StubResponse | undefined = () => undefined,
): ApiCall[] {
  const calls: ApiCall[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    let body: unknown;
    if (typeof init?.body === "string") {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = init.body;
      }
    }
    const call = { url, method, body };
    calls.push(call);
    const response = override(call) ?? defaultResponse(call);
    const status = response.status ?? 200;
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => response.body,
    } as unknown as Response;
  });
  vi.stubGlobal("fetch", fetchMock);
  return calls;
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  hoisted.session = { permissions: ["integrations:manage", "agent:manage", "auth:manage"] };
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function renderElement(
  element: React.ReactElement,
  seed: (target: ReturnType<typeof createStateStore>) => void,
): Promise<void> {
  store = createStateStore({});
  seed(store);
  const actionHandlers = handlers(
    () => store.set.bind(store) as unknown as SetState,
    () => store.getSnapshot(),
  );
  await act(async () => {
    root.render(
      <JSONUIProvider registry={{} as ComponentRegistry} store={store} handlers={actionHandlers}>
        {element}
      </JSONUIProvider>,
    );
    await Promise.resolve();
  });
}

function seedTenant(
  target: ReturnType<typeof createStateStore>,
  overrides: {
    loaded?: Record<string, unknown>;
    usage?: Record<string, unknown> | null;
    keySummary?: Record<string, unknown> | null;
    keySummaryError?: string | null;
    memberPolicy?: Record<string, unknown> | null;
  } = {},
): void {
  target.set(ADMIN_STATE.integrations.llm.loaded, {
    providers: [TENANT_PLATFORM_PROVIDER, ORG_PROVIDER, ORG_ANTHROPIC_PROVIDER],
    credentials: [ORG_CREDENTIAL, ORG_CREDENTIAL_TWO],
    models: [ORG_MODEL],
    policy: ORG_POLICY,
    effective: EFFECTIVE,
    members: [
      {
        userId: "user-1",
        email: "owner@example.com",
        displayName: "Owner",
        state: "active",
        role: "admin",
        mfaEnrolled: false,
      },
    ],
    membersError: null,
    membersTruncated: false,
    loadedAt: 1,
    ...(overrides.loaded ?? {}),
  });
  target.set(ADMIN_STATE.integrations.llm.loading, false);
  target.set(ADMIN_STATE.integrations.llm.error, null);
  target.set(ADMIN_STATE.integrations.llm.notice, null);
  target.set(ADMIN_STATE.integrations.llm.testResult, null);
  target.set(
    ADMIN_STATE.integrations.llm.memberPolicy,
    overrides.memberPolicy === undefined ? null : overrides.memberPolicy,
  );
  target.set(ADMIN_STATE.integrations.llm.memberPolicyError, null);
  target.set(ADMIN_STATE.integrations.llm.memberPolicyLoading, false);
  target.set(
    ADMIN_STATE.integrations.llm.usage,
    overrides.usage === undefined
      ? {
          ...USAGE_FILTERED,
          scope: "own",
          credentialId: "cred-1",
          period: "2026-12",
          cursors: [null],
          index: 0,
          loadedAt: 1,
        }
      : overrides.usage,
  );
  target.set(ADMIN_STATE.integrations.llm.usageLoading, false);
  target.set(ADMIN_STATE.integrations.llm.usageError, null);
  target.set(
    ADMIN_STATE.integrations.llm.keySummary,
    overrides.keySummary === undefined
      ? { summary: KEY_SUMMARY, period: "2026-12", loadedAt: 1 }
      : overrides.keySummary,
  );
  target.set(
    ADMIN_STATE.integrations.llm.keySummaryError,
    overrides.keySummaryError === undefined ? null : overrides.keySummaryError,
  );
}

function seedPlatform(
  target: ReturnType<typeof createStateStore>,
  overrides: {
    loaded?: Record<string, unknown>;
    org?: Record<string, unknown> | null;
    orgUsage?: Record<string, unknown> | null;
  } = {},
): void {
  target.set(ADMIN_STATE.platformLlm.loaded, {
    providers: [PLATFORM_PROVIDER],
    credentials: [PLATFORM_CREDENTIAL],
    models: [PLATFORM_MODEL, PLATFORM_MODEL_EXTRA],
    policy: PLATFORM_POLICY,
    orgPolicies: [],
    orgs: [ORG_ONE, ORG_TWO],
    loadedAt: 1,
    ...(overrides.loaded ?? {}),
  });
  target.set(ADMIN_STATE.platformLlm.loading, false);
  target.set(ADMIN_STATE.platformLlm.error, null);
  target.set(ADMIN_STATE.platformLlm.notice, null);
  target.set(ADMIN_STATE.platformLlm.testResult, null);
  target.set(
    ADMIN_STATE.platformLlm.org,
    overrides.org === undefined
      ? { orgId: "org-1", policy: null, effective: EFFECTIVE, loadedAt: 1 }
      : overrides.org,
  );
  target.set(ADMIN_STATE.platformLlm.orgLoading, false);
  target.set(ADMIN_STATE.platformLlm.orgError, null);
  target.set(
    ADMIN_STATE.platformLlm.orgUsage,
    overrides.orgUsage === undefined
      ? {
          ...PLATFORM_USAGE,
          orgId: "org-1",
          period: "2026-12",
          credentialId: null,
          cursors: [null],
          index: 0,
          loadedAt: 1,
        }
      : overrides.orgUsage,
  );
  target.set(ADMIN_STATE.platformLlm.orgUsageLoading, false);
  target.set(ADMIN_STATE.platformLlm.orgUsageError, null);
}

function button(name: string, index = 0): HTMLButtonElement {
  const found = Array.from(container.querySelectorAll("button")).filter(
    (candidate) => candidate.textContent?.trim() === name,
  );
  if (!found[index]) throw new Error(`button not found: ${name}#${index}`);
  return found[index] as HTMLButtonElement;
}

function buttonCount(name: string): number {
  return Array.from(container.querySelectorAll("button")).filter(
    (candidate) => candidate.textContent?.trim() === name,
  ).length;
}

async function click(name: string, index = 0): Promise<void> {
  await act(async () => {
    button(name, index).click();
    await Promise.resolve();
  });
  await settle();
}

async function settle(ms = 30): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => window.setTimeout(resolve, ms));
  });
}

async function setInputValue(
  input: HTMLInputElement | HTMLTextAreaElement,
  value: string,
): Promise<void> {
  await act(async () => {
    const proto =
      input instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function setSelectValue(select: HTMLSelectElement, value: string): Promise<void> {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
    setter?.call(select, value);
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await settle();
}

async function waitFor(predicate: () => boolean, timeoutMs = 2500): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error("timed out waiting for the console");
    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 20));
    });
  }
}

async function renderTenant(
  overrides: Parameters<typeof seedTenant>[1] = {},
  overrideFetch?: (call: ApiCall) => StubResponse | undefined,
  surface: LlmSettingsAdminLabels["surface"] = "models",
): Promise<ApiCall[]> {
  const calls = installFetch(overrideFetch);
  const labels =
    surface === "tokens"
      ? TENANT_TOKENS_LABELS
      : surface === "usage"
        ? TENANT_USAGE_LABELS
        : TENANT_LABELS;
  await renderElement(<LlmSettingsAdmin props={labels} emit={() => undefined} />, (target) =>
    seedTenant(target, overrides),
  );
  return calls;
}

function ControlledModelPicker({
  models,
  providers,
}: {
  models: Array<{ providerId: string; modelId: string; displayName: string | null }>;
  providers: Array<{ id: string; name: string }>;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  return (
    <ModelPicker
      labels={TENANT_LABELS}
      models={models}
      providers={providers}
      selected={selected}
      onChange={setSelected}
    />
  );
}

async function renderPlatform(
  overrides: Parameters<typeof seedPlatform>[1] = {},
  overrideFetch?: (call: ApiCall) => StubResponse | undefined,
): Promise<ApiCall[]> {
  const calls = installFetch(overrideFetch);
  await renderElement(
    <PlatformLlmAdmin props={PLATFORM_LABELS} emit={() => undefined} />,
    (target) => seedPlatform(target, overrides),
  );
  return calls;
}

describe("tenant AI console surfaces", () => {
  it("renders Models (providers, keys, catalogue), Limits (tokens & spend) and AI usage as separate surfaces and never shows secrets", async () => {
    await renderTenant();

    let text = container.textContent ?? "";
    const headings = [...container.querySelectorAll("h1, h2, h3, h4, h5, h6")].map(
      (node) => node.textContent?.trim() ?? "",
    );
    expect(headings).not.toContain(TENANT_LABELS.title);
    expect(text).not.toContain(TENANT_LABELS.description ?? "\u0000");
    expect(text).toContain("Providers");
    expect(text).toContain("API keys");
    expect(text).toContain("Catalogue");
    expect(text).not.toContain("Save policy");
    expect(text).toContain("Managed by the platform");
    // Orphan org provider with no base URL gets the dedicated default-endpoint label.
    expect(text).toContain("Provider default endpoint");
    expect(text).toContain("Production key");
    expect(text).toContain("••••1234");
    expect(text).toContain("Default key");
    // Provider-level default badge (defaultCredentialPerProvider) on the second key.
    expect(text).toContain("Provider default");
    // Key remaining comes from the unfiltered org summary (100000 - 40000 / 100000 - 90000).
    expect(text).toContain("60000 tokens remaining");
    expect(text).toContain("10000 tokens remaining");
    expect(text).toContain("GPT X");

    await renderTenant({}, undefined, "tokens");
    text = container.textContent ?? "";
    expect(text).toContain("Organization");
    expect(text).toContain("Members");
    expect(text).toContain("Effective");
    expect(text).toContain("gpt-a · OpenAI");
    expect(text).toContain("gpt-x · Acme gateway");
    expect(text).toContain("Override expires at: 2026-12-31T00:00:00.000Z");
    expect(text).toContain("Trial end: 2026-12-30T00:00:00.000Z");
    // Admin session: policy writes are not read-only.
    expect(button("Save policy").closest("fieldset")?.disabled).toBe(false);

    await renderTenant({}, undefined, "usage");
    text = container.textContent ?? "";
    expect(text).toContain("Period 2026-12");
    expect(text).toContain("40000 tokens across 1 runs (30000 in / 10000 out)");
    // Secrets and platform-private markers never reach the DOM.
    expect(text).not.toContain("sk-");
    expect(text).not.toContain("cred-plat-SECRET");
    expect(text).not.toContain("private.proxy.internal");
    expect(text).not.toContain("platform-operator-private");
    expect(text).not.toContain("sk-platform-private");
  });

  it("keeps every key's remaining from the unfiltered org summary when the usage view is filtered/own", async () => {
    await renderTenant();
    // The usage view is own/cred-1 (only 40000 shown), yet key 2 remains 100000 - 90000 = 10000
    // on the Models page where the key cards live.
    const text = container.textContent ?? "";
    expect(text).toContain("10000 tokens remaining");
    expect(text).not.toContain("100000 tokens remaining");
    await renderTenant({}, undefined, "usage");
    // The standalone usage page keeps the same own/cred-1 filter the payload describes.
    const scope = container.querySelector("#llm-usage-scope") as HTMLSelectElement;
    const credential = container.querySelector("#llm-usage-credential") as HTMLSelectElement;
    expect(scope.value).toBe("own");
    expect(credential.value).toBe("cred-1");
  });

  it("shows 'unknown' remaining and an explanatory notice when the key summary is unavailable", async () => {
    await renderTenant({
      keySummary: null,
      keySummaryError: "LLM_USAGE_UNAVAILABLE: usage unavailable",
    });
    const text = container.textContent ?? "";
    expect(text).toContain("Unknown — usage unavailable");
    expect(text).toContain(
      "Remaining tokens are unavailable because usage could not be loaded — LLM_USAGE_UNAVAILABLE: usage unavailable",
    );
    // A capped key must not be reported as unlimited or full when usage is unknown.
    expect(text).not.toContain("100000 tokens remaining");
    expect(text).not.toContain("60000 tokens remaining");
  });

  it("derives the usage filter selects from the loaded page (no stale local state)", async () => {
    const calls = await renderTenant({}, undefined, "usage");
    const scope = container.querySelector("#llm-usage-scope") as HTMLSelectElement;
    const credential = container.querySelector("#llm-usage-credential") as HTMLSelectElement;
    expect(scope.value).toBe("own");
    expect(credential.value).toBe("cred-1");

    await act(async () => {
      store.set(ADMIN_STATE.integrations.llm.usage, {
        ...USAGE_FILTERED,
        scope: "org",
        credentialId: null,
        period: "2026-12",
        cursors: [null],
        index: 0,
        loadedAt: 2,
      });
    });
    expect(scope.value).toBe("org");
    expect(credential.value).toBe("");

    // The page Refresh re-issues the current filter instead of silently resetting to org/all.
    await act(async () => {
      store.set(ADMIN_STATE.integrations.llm.usage, {
        ...USAGE_FILTERED,
        scope: "own",
        credentialId: "cred-1",
        period: "2026-12",
        cursors: [null],
        index: 0,
        loadedAt: 3,
      });
    });
    calls.length = 0;
    await click("Refresh", 0);
    await waitFor(() =>
      calls.some(
        (call) =>
          call.method === "GET" &&
          call.url.includes("/api/integrations/acme/llm/usage") &&
          call.url.includes("scope=own") &&
          call.url.includes("credentialId=cred-1"),
      ),
    );
  });

  it("keeps every DOM id unique across repeated limit and allowlist forms", async () => {
    await renderTenant({
      loaded: {
        credentials: [ORG_CREDENTIAL, ORG_CREDENTIAL_TWO],
        members: [
          {
            userId: "user-1",
            email: "a@example.com",
            displayName: "A",
            state: "active",
            role: "admin",
            mfaEnrolled: false,
          },
          {
            userId: "user-2",
            email: "b@example.com",
            displayName: "B",
            state: "active",
            role: "admin",
            mfaEnrolled: false,
          },
        ],
      },
    });
    // Open both credential edit forms and one member policy form so every repeated limit grid is on
    // the page at once.
    await click("Edit key", 0);
    await click("Edit key", 0);
    let ids = Array.from(container.querySelectorAll("[id]")).map(
      (element) => element.getAttribute("id") as string,
    );
    expect(ids.filter((id, index) => ids.indexOf(id) !== index)).toEqual([]);
    expect(ids).toContain("llm-credential-create-monthlyTokens");
    expect(ids).toContain(`llm-credential-${ORG_CREDENTIAL.id}-monthlyTokens`);
    expect(ids).toContain(`llm-credential-${ORG_CREDENTIAL_TWO.id}-monthlyTokens`);

    await renderTenant(
      {
        loaded: {
          credentials: [ORG_CREDENTIAL, ORG_CREDENTIAL_TWO],
          members: [
            {
              userId: "user-1",
              email: "a@example.com",
              displayName: "A",
              state: "active",
              role: "admin",
              mfaEnrolled: false,
            },
          ],
        },
      },
      undefined,
      "tokens",
    );
    const memberSelect = container.querySelector("#llm-member-user") as HTMLSelectElement;
    await setSelectValue(memberSelect, "user-1");
    await waitFor(() => container.querySelector("#llm-member-user-1-monthlyTokens") !== null);
    ids = Array.from(container.querySelectorAll("[id]")).map(
      (element) => element.getAttribute("id") as string,
    );
    expect(ids.filter((id, index) => ids.indexOf(id) !== index)).toEqual([]);
    expect(ids).toContain("llm-policy-limits-monthlyTokens");
    expect(ids).toContain("llm-policy-user-defaults-monthlyTokens");
    expect(ids).toContain("llm-member-user-1-monthlyTokens");
  });

  it("hides edit/rotate/test/refresh and never offers Enable for a revoked key", async () => {
    await renderTenant({
      loaded: {
        credentials: [ORG_CREDENTIAL_REVOKED],
      },
    });
    const text = container.textContent ?? "";
    expect(text).toContain("Old key");
    expect(text).toContain("Revoked");
    const revokedCard = Array.from(container.querySelectorAll("li")).find((item) =>
      item.textContent?.includes("Old key"),
    );
    expect(revokedCard).toBeDefined();
    // A revoked key is read-only: no lifecycle, edit, rotate, test or refresh controls at all.
    expect(
      Array.from(revokedCard?.querySelectorAll("button") ?? []).map((b) => b.textContent?.trim()),
    ).toEqual([]);
    for (const label of ["Test", "Refresh models", "Edit key", "Rotate key"]) {
      expect(buttonCount(label), label).toBe(0);
    }
  });

  it("refuses malformed override JSON client-side before sending any request", async () => {
    const calls = await renderTenant({}, undefined, "tokens");
    const textarea = container.querySelector("#llm-agent-overrides") as HTMLTextAreaElement;
    await setInputValue(textarea, "[not json");
    const before = calls.filter((call) => call.method === "PATCH").length;
    await click("Save policy");
    expect(container.textContent).toContain("One of the override blocks is not a JSON object.");
    expect(calls.filter((call) => call.method === "PATCH").length).toBe(before);
  });

  it("PATCHes the org policy with the expected body, then renders a typed server 400 inline", async () => {
    let policyRejection: StubResponse | undefined;
    const fetchMockCalls = installFetch((call) => {
      if (call.method === "PATCH" && call.url.includes("/api/integrations/acme/llm/policy")) {
        return policyRejection;
      }
      return undefined;
    });
    await renderElement(
      <LlmSettingsAdmin props={TENANT_TOKENS_LABELS} emit={() => undefined} />,
      (target) => seedTenant(target),
    );

    await click("Save policy");
    const patchCall = fetchMockCalls.find(
      (call) => call.method === "PATCH" && call.url.includes("/llm/policy"),
    );
    expect(patchCall?.body).toMatchObject({
      allowPlatformFallback: true,
      defaultModel: null,
      defaultCredentialId: "cred-1",
      defaultCredentialPerProvider: { "prov-org": "cred-2" },
      limits: LIMITS,
      userDefaults: LIMITS,
      alertThresholds: null,
    });
    await waitFor(() => container.textContent?.includes("Limits saved.") ?? false);

    policyRejection = fail(400, "VALIDATION_ERROR", "Invalid org policy");
    await click("Save policy");
    await waitFor(
      () => container.textContent?.includes("VALIDATION_ERROR: Invalid org policy") ?? false,
    );
  });

  it("creates a BYOK key with the strict wire body and tests a stored key", async () => {
    const calls = await renderTenant();

    await setSelectValue(
      container.querySelector("#llm-credential-create-provider") as HTMLSelectElement,
      "prov-org",
    );
    await setInputValue(
      container.querySelector("#llm-credential-create-label") as HTMLInputElement,
      "New key",
    );
    await setInputValue(
      container.querySelector("#llm-credential-create-api-key") as HTMLInputElement,
      "sk-new-123456",
    );
    await click("Add API key");

    const createCall = calls.find(
      (call) =>
        call.method === "POST" && call.url.endsWith("/api/integrations/acme/llm/credentials"),
    );
    expect(createCall?.body).toEqual({
      providerId: "prov-org",
      label: "New key",
      apiKey: "sk-new-123456",
    });
    await waitFor(() => container.textContent?.includes("API key added.") ?? false);

    calls.length = 0;
    await click("Test", 0);
    const testCall = calls.find((call) => call.method === "POST" && call.url.endsWith("/test"));
    expect(testCall?.url).toContain("/api/integrations/acme/llm/credentials/cred-1/test");
    await waitFor(
      () =>
        container.textContent?.includes("Models listed — key not verified: 1 models in 42 ms.") ??
        false,
    );
  });

  it("names provider role and key source instead of showing every platform provider alike", async () => {
    await renderTenant({
      loaded: {
        providers: [
          TENANT_PLATFORM_PROVIDER,
          {
            ...TENANT_PLATFORM_PROVIDER,
            id: "prov-plat-2",
            name: "Anthropic platform",
          },
          ORG_PROVIDER,
          ORG_ANTHROPIC_PROVIDER,
        ],
      },
    });
    const text = container.textContent ?? "";
    expect(text).toContain("Platform providers");
    expect(text).toContain("Organization providers");
    expect(text).toContain("Platform default route");
    expect(text).toContain("Platform-funded models available");
    expect(text).toContain("No platform-funded models");
    expect(text).toContain("Your key attached");
    expect(text).toContain("No key yet — add one on API keys");
  });

  it("distinguishes an inactive key from no key on organization providers", async () => {
    await renderTenant({
      loaded: {
        providers: [ORG_PROVIDER],
        credentials: [orgCredential({ id: "cred-disabled", status: "disabled" })],
      },
    });
    const text = container.textContent ?? "";
    expect(text).toContain("Key attached but inactive");
    expect(text).not.toContain("No key yet — add one on API keys");
  });

  it("does not offer unavailable catalogue rows in the Add API key picker", async () => {
    await renderTenant({
      loaded: {
        models: [
          ORG_MODEL,
          {
            ...ORG_MODEL,
            id: "model-2",
            modelId: "gpt-unavailable",
            displayName: "GPT Unavailable",
            available: false,
          },
        ],
      },
    });
    await setSelectValue(
      container.querySelector("#llm-credential-create-provider") as HTMLSelectElement,
      "prov-org",
    );
    const restrict = container.querySelector("#llm-credential-create-restrict") as HTMLInputElement;
    await act(async () => {
      restrict.click();
    });
    await settle();
    const rows = [...container.querySelectorAll("[data-model-picker] label")].map(
      (label) => label.textContent ?? "",
    );
    expect(rows.some((text) => text.includes("GPT X"))).toBe(true);
    expect(rows.some((text) => text.includes("gpt-unavail"))).toBe(false);
  });

  it("does not re-offer a previewed model that the catalogue has disabled", async () => {
    await renderTenant({
      loaded: {
        models: [{ ...ORG_MODEL, available: false }],
        providers: [ORG_PROVIDER],
      },
    });
    await setSelectValue(
      container.querySelector("#llm-credential-create-provider") as HTMLSelectElement,
      "prov-org",
    );
    await setInputValue(
      container.querySelector("#llm-credential-create-label") as HTMLInputElement,
      "Preview disabled",
    );
    await setInputValue(
      container.querySelector("#llm-credential-create-api-key") as HTMLInputElement,
      "sk-draft-12345",
    );
    await click("Fetch models");
    await waitFor(
      () =>
        container.textContent?.includes("Models listed — key not verified: 2 models in 17 ms.") ??
        false,
    );
    const restrict = container.querySelector("#llm-credential-create-restrict") as HTMLInputElement;
    await act(async () => {
      restrict.click();
    });
    await settle();
    const rows = [...container.querySelectorAll("[data-model-picker] label")].map(
      (label) => label.textContent ?? "",
    );
    expect(rows.some((text) => text.includes("Fetched One"))).toBe(true);
    expect(rows.some((text) => text.includes("GPT X"))).toBe(false);
  });

  it("fetches models from a draft key, then imports the missing model in one batch before creating the key", async () => {
    const calls = await renderTenant();
    await setSelectValue(
      container.querySelector("#llm-credential-create-provider") as HTMLSelectElement,
      "prov-org",
    );
    await setInputValue(
      container.querySelector("#llm-credential-create-label") as HTMLInputElement,
      "Fetched key",
    );
    await setInputValue(
      container.querySelector("#llm-credential-create-api-key") as HTMLInputElement,
      "sk-draft-12345",
    );
    calls.length = 0;
    await click("Fetch models");
    await waitFor(
      () =>
        container.textContent?.includes("Models listed — key not verified: 2 models in 17 ms.") ??
        false,
    );
    const previewCall = calls.find((call) => call.url.includes("/models:preview"));
    expect(previewCall?.url).toContain(
      "/api/integrations/acme/llm/providers/prov-org/models:preview",
    );
    expect(previewCall?.body).toEqual({ apiKey: "sk-draft-12345" });

    const restrict = container.querySelector("#llm-credential-create-restrict") as HTMLInputElement;
    await act(async () => {
      restrict.click();
    });
    await settle();
    const fetchedRow = [...container.querySelectorAll("[data-model-picker] label")].find((label) =>
      label.textContent?.includes("Fetched One"),
    );
    expect(fetchedRow).toBeTruthy();
    const fetchedInput = fetchedRow?.querySelector("input");
    expect(fetchedInput).toBeTruthy();
    expect(
      [...container.querySelectorAll("[data-model-picker] label")].some((label) =>
        label.textContent?.includes("GPT X"),
      ),
    ).toBe(true);
    await act(async () => {
      (fetchedInput as HTMLInputElement).click();
    });
    calls.length = 0;
    await click("Add API key");
    const importCall = calls.find(
      (call) =>
        call.method === "POST" &&
        call.url.endsWith("/api/integrations/acme/llm/providers/prov-org/models:import"),
    );
    expect(importCall?.body).toEqual({
      models: [{ modelId: "fetched-one", displayName: "Fetched One" }],
    });
    const createCall = calls.find(
      (call) =>
        call.method === "POST" && call.url.endsWith("/api/integrations/acme/llm/credentials"),
    );
    expect(createCall?.body).toEqual({
      providerId: "prov-org",
      label: "Fetched key",
      apiKey: "sk-draft-12345",
      modelAllowlist: [{ providerId: "prov-org", modelId: "fetched-one" }],
    });
    expect(calls.indexOf(importCall as ApiCall)).toBeLessThan(calls.indexOf(createCall as ApiCall));
    expect(
      calls.filter(
        (call) => call.method === "POST" && call.url.endsWith("/api/integrations/acme/llm/models"),
      ),
    ).toHaveLength(0);
    expect(
      calls.some(
        (call) =>
          call.method === "POST" &&
          call.url.endsWith("/api/integrations/acme/llm/credentials/cred-1/models:refresh"),
      ),
    ).toBe(false);
    expect(
      calls.some(
        (call) =>
          call.method === "PATCH" &&
          call.url.endsWith("/api/integrations/acme/llm/credentials/cred-1"),
      ),
    ).toBe(false);
    await waitFor(() => container.textContent?.includes("API key added.") ?? false);
  });

  it("keeps the form error visible and creates no key when the batch import fails", async () => {
    const calls = await renderTenant({}, (call) => {
      if (
        call.method === "POST" &&
        call.url.endsWith("/api/integrations/acme/llm/providers/prov-org/models:import")
      ) {
        return fail(403, "LLM_PROVIDER_NOT_FOUND", "not org-owned");
      }
      return undefined;
    });
    await setSelectValue(
      container.querySelector("#llm-credential-create-provider") as HTMLSelectElement,
      "prov-org",
    );
    await setInputValue(
      container.querySelector("#llm-credential-create-label") as HTMLInputElement,
      "Import failure",
    );
    await setInputValue(
      container.querySelector("#llm-credential-create-api-key") as HTMLInputElement,
      "sk-draft-12345",
    );
    await click("Fetch models");
    await waitFor(
      () =>
        container.textContent?.includes("Models listed — key not verified: 2 models in 17 ms.") ??
        false,
    );
    const restrict = container.querySelector("#llm-credential-create-restrict") as HTMLInputElement;
    await act(async () => {
      restrict.click();
    });
    await settle();
    const row = [...container.querySelectorAll("[data-model-picker] label")].find((label) =>
      label.textContent?.includes("Fetched One"),
    );
    const input = row?.querySelector("input");
    await act(async () => {
      (input as HTMLInputElement).click();
    });
    await click("Add API key");
    await waitFor(
      () => container.textContent?.includes("LLM_PROVIDER_NOT_FOUND: not org-owned") ?? false,
    );
    expect(
      calls.some(
        (call) =>
          call.method === "POST" && call.url.endsWith("/api/integrations/acme/llm/credentials"),
      ),
    ).toBe(false);
    // No console refresh happened, so the typed error and the entered key are still on screen.
    expect(
      (container.querySelector("#llm-credential-create-api-key") as HTMLInputElement).value,
    ).toBe("sk-draft-12345");
  });

  it("pages and searches the model picker without losing the selection", async () => {
    const models = Array.from({ length: 25 }, (_, index) => ({
      providerId: "prov-org",
      modelId: `m-${String(index).padStart(2, "0")}`,
      displayName: null,
    }));
    await renderElement(
      <ControlledModelPicker
        models={models}
        providers={[{ id: "prov-org", name: "Acme gateway" }]}
      />,
      () => undefined,
    );
    const labels = () => [...container.querySelectorAll("[data-model-picker] label")];
    expect(labels()).toHaveLength(20);
    expect(container.textContent).toContain("Page 1 of 2");
    const first = labels().find((label) => label.textContent?.includes("m-00"));
    const firstInput = first?.querySelector("input");
    expect(firstInput).toBeTruthy();
    await act(async () => {
      (firstInput as HTMLInputElement).click();
    });
    await click("Next");
    expect(labels()).toHaveLength(5);
    expect(container.textContent).toContain("Page 2 of 2");
    expect(container.textContent).toContain("1 selected");
    expect(container.textContent).not.toContain("m-00 ·");
    await click("Previous");
    const back = labels().find((label) => label.textContent?.includes("m-00"));
    const backInput = back?.querySelector("input") as HTMLInputElement | null;
    expect(backInput).toBeTruthy();
    expect(backInput?.checked).toBe(true);
    await setInputValue(
      container.querySelector("[data-model-picker] input[aria-label]") as HTMLInputElement,
      "m-24",
    );
    expect(labels()).toHaveLength(1);
    expect(labels()[0]?.textContent).toContain("m-24");
    expect(container.textContent).not.toContain("Page 1 of 2");
  });

  it("searches and pages the model catalogue without losing the search across pages", async () => {
    const many = Array.from({ length: 30 }, (_, index) => ({
      ...ORG_MODEL,
      id: `model-${index}`,
      modelId: `long-${String(index).padStart(2, "0")}`,
      displayName: `Long ${index}`,
    }));
    const platformModels = Array.from({ length: 5 }, (_, index) => ({
      ...ORG_MODEL,
      id: `plat-model-${index}`,
      providerId: "prov-plat",
      modelId: `plat-${index}`,
      displayName: `Plat ${index}`,
    }));
    await renderTenant({
      loaded: {
        models: [...many, ...platformModels],
        providers: [ORG_PROVIDER, TENANT_PLATFORM_PROVIDER],
      },
    });
    const panel = container.querySelector("#llm-panel-models") as HTMLElement;
    expect(panel.querySelectorAll("tbody tr")).toHaveLength(25);
    expect(panel.textContent).toContain("Page 1 of 2");
    const next = [...panel.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Next",
    );
    await act(async () => {
      next?.click();
    });
    await settle();
    expect(panel.querySelectorAll("tbody tr")).toHaveLength(10);
    expect(panel.textContent).toContain("Page 2 of 2");
    const providerFilter = panel.querySelector(
      'select[aria-label="Provider"]',
    ) as HTMLSelectElement;
    expect(providerFilter).not.toBeNull();
    await setSelectValue(providerFilter, "prov-plat");
    expect(panel.querySelectorAll("tbody tr")).toHaveLength(5);
    expect(panel.textContent).toContain("plat-0");
    expect(panel.textContent).not.toContain("Page 1 of 2");
    await setSelectValue(providerFilter, "");
    const search = panel.querySelector(
      'input[aria-label="Search models or providers"]',
    ) as HTMLInputElement;
    await setInputValue(search, "long-29");
    expect(panel.querySelectorAll("tbody tr")).toHaveLength(1);
    expect(panel.textContent).toContain("long-29");
    expect(panel.textContent).not.toContain("Page 1 of 2");
    // The page-2-only row is found by search, proving the search is not limited to the visible page.
    await setInputValue(search, "not-a-model");
    expect(panel.textContent).toContain("No models match this search.");
  });

  it("D-041: edit-key pickers/defaults offer only available rows while keeping a stored unavailable ref", async () => {
    const unavailable = {
      ...ORG_MODEL,
      id: "model-unavail",
      modelId: "gpt-unavail",
      displayName: "GPT Unavailable",
      available: false,
    };
    const otherUnavailable = {
      ...ORG_MODEL,
      id: "model-other-unavailable",
      modelId: "gpt-other",
      displayName: "GPT Other Unavailable",
      available: false,
    };
    const otherProviderModel = {
      ...ORG_MODEL,
      id: "model-platform-available",
      providerId: "prov-plat",
      modelId: "gpt-platform",
      displayName: "Platform Model",
      available: true,
    };
    const storedRef = { providerId: "prov-org", modelId: "gpt-unavail" };
    const calls = await renderTenant({
      loaded: {
        models: [ORG_MODEL, unavailable, otherUnavailable, otherProviderModel],
        credentials: [
          orgCredential({
            defaultModel: storedRef,
            modelAllowlist: [storedRef],
          }),
        ],
      },
    });
    const panel = container.querySelector("#llm-panel-credentials") as HTMLElement;
    const edit = [...panel.querySelectorAll("button")].find(
      (candidate) => candidate.textContent?.trim() === "Edit key",
    );
    await act(async () => {
      edit?.click();
    });
    await settle();
    const pickerRows = [...panel.querySelectorAll("[data-model-picker] label")];
    const texts = pickerRows.map((label) => label.textContent ?? "");
    expect(texts.some((text) => text.includes("GPT X"))).toBe(true);
    // The stored (now unavailable) ref stays visible and selected so a save cannot drop it.
    expect(texts.some((text) => text.includes("gpt-unavail"))).toBe(true);
    expect(texts.some((text) => text.includes("gpt-other"))).toBe(false);
    // A key belongs to its provider: another provider's available model is not offered.
    expect(texts.some((text) => text.includes("Platform Model"))).toBe(false);
    const storedRow = pickerRows.find((label) => label.textContent?.includes("gpt-unavail"));
    expect((storedRow?.querySelector("input") as HTMLInputElement | null)?.checked).toBe(true);
    const select = panel.querySelector("#llm-credential-default-model-cred-1") as HTMLSelectElement;
    const optionTexts = [...select.options].map((option) => option.textContent ?? "");
    expect(optionTexts.some((text) => text.includes("gpt-unavail"))).toBe(true);
    expect(optionTexts.some((text) => text.includes("gpt-other"))).toBe(false);
    expect(optionTexts.some((text) => text.includes("Platform Model"))).toBe(false);
    expect(select.value).toBe(JSON.stringify(["prov-org", "gpt-unavail"]));

    await click("Save key settings");
    const patchCall = calls.find(
      (call) =>
        call.method === "PATCH" &&
        call.url.endsWith("/api/integrations/acme/llm/credentials/cred-1"),
    );
    expect(patchCall?.body).toMatchObject({
      defaultModel: storedRef,
      modelAllowlist: [storedRef],
    });
  });

  it("D-041: org policy pickers/defaults exclude unoffered unavailable rows and preserve stored refs", async () => {
    const unavailable = {
      ...ORG_MODEL,
      id: "model-unavail",
      modelId: "gpt-unavail",
      displayName: "GPT Unavailable",
      available: false,
    };
    const otherUnavailable = {
      ...ORG_MODEL,
      id: "model-other-unavailable",
      modelId: "gpt-other",
      displayName: "GPT Other Unavailable",
      available: false,
    };
    const storedRef = { providerId: "prov-org", modelId: "gpt-unavail" };
    const calls = await renderTenant(
      {
        loaded: {
          models: [ORG_MODEL, unavailable, otherUnavailable],
          policy: {
            ...ORG_POLICY,
            defaultModel: storedRef,
            allowedModels: [storedRef],
          },
        },
      },
      undefined,
      "tokens",
    );
    const form = button("Save policy").closest("form") as HTMLFormElement;
    const pickerRows = [...form.querySelectorAll("[data-model-picker] label")];
    const texts = pickerRows.map((label) => label.textContent ?? "");
    expect(texts.some((text) => text.includes("GPT X"))).toBe(true);
    expect(texts.some((text) => text.includes("gpt-unavail"))).toBe(true);
    expect(texts.some((text) => text.includes("gpt-other"))).toBe(false);
    const select = form.querySelector("#llm-policy-default-model") as HTMLSelectElement;
    const optionTexts = [...select.options].map((option) => option.textContent ?? "");
    expect(optionTexts.some((text) => text.includes("gpt-unavail"))).toBe(true);
    expect(optionTexts.some((text) => text.includes("gpt-other"))).toBe(false);
    expect(select.value).toBe(JSON.stringify(["prov-org", "gpt-unavail"]));

    await click("Save policy");
    const patchCall = calls.find(
      (call) => call.method === "PATCH" && call.url.endsWith("/api/integrations/acme/llm/policy"),
    );
    expect(patchCall?.body).toMatchObject({
      defaultModel: storedRef,
      allowedModels: [storedRef],
    });
  });

  it("D-041: member policy pickers/defaults exclude unoffered unavailable rows and preserve stored refs", async () => {
    const unavailable = {
      ...ORG_MODEL,
      id: "model-unavail",
      modelId: "gpt-unavail",
      displayName: "GPT Unavailable",
      available: false,
    };
    const otherUnavailable = {
      ...ORG_MODEL,
      id: "model-other-unavailable",
      modelId: "gpt-other",
      displayName: "GPT Other Unavailable",
      available: false,
    };
    const storedRef = { providerId: "prov-org", modelId: "gpt-unavail" };
    const calls = await renderTenant(
      {
        loaded: { models: [ORG_MODEL, unavailable, otherUnavailable] },
        memberPolicy: {
          userId: "user-1",
          policy: {
            orgId: "org-1",
            userId: "user-1",
            limits: LIMITS,
            allowedModels: [storedRef],
            defaultModel: storedRef,
            defaultCredentialId: null,
            updatedBy: null,
            updatedAt: null,
          },
          loadedAt: 1,
        },
      },
      undefined,
      "tokens",
    );
    const form = button("Save member policy").closest("form") as HTMLFormElement;
    const texts = [...form.querySelectorAll("[data-model-picker] label")].map(
      (label) => label.textContent ?? "",
    );
    expect(texts.some((text) => text.includes("GPT X"))).toBe(true);
    expect(texts.some((text) => text.includes("gpt-unavail"))).toBe(true);
    expect(texts.some((text) => text.includes("gpt-other"))).toBe(false);
    const select = form.querySelector("#llm-member-default-model-user-1") as HTMLSelectElement;
    const optionTexts = [...select.options].map((option) => option.textContent ?? "");
    expect(optionTexts.some((text) => text.includes("gpt-unavail"))).toBe(true);
    expect(optionTexts.some((text) => text.includes("gpt-other"))).toBe(false);
    expect(select.value).toBe(JSON.stringify(["prov-org", "gpt-unavail"]));

    await click("Save member policy");
    const putCall = calls.find(
      (call) =>
        call.method === "PUT" &&
        call.url.endsWith("/api/integrations/acme/llm/members/user-1/policy"),
    );
    expect(putCall?.body).toMatchObject({
      defaultModel: storedRef,
      allowedModels: [storedRef],
    });
  });

  it("shows the member roster failure and loads a policy through the typed user id fallback", async () => {
    const calls = await renderTenant(
      {
        loaded: {
          members: [],
          membersError: "FORBIDDEN: roster unavailable",
          membersTruncated: true,
        },
      },
      undefined,
      "tokens",
    );
    const text = container.textContent ?? "";
    expect(text).toContain("The team roster could not be loaded (FORBIDDEN: roster unavailable)");
    expect(text).toContain("Only the first members are listed");
    const input = container.querySelector("#llm-member-user-id") as HTMLInputElement;
    expect(input).not.toBeNull();
    await setInputValue(input, "user-9");
    await click("Load policy");
    await waitFor(() =>
      calls.some((call) => call.url.includes("/api/integrations/acme/llm/members/user-9/policy")),
    );
  });

  it("renders the policy forms read-only for an integrations-only viewer (L2 write split)", async () => {
    hoisted.session = { permissions: ["integrations:manage"] };
    await renderTenant({}, undefined, "tokens");
    const text = container.textContent ?? "";
    expect(text).toContain(
      "You can view this policy, but changing it requires an agent or auth manager permission.",
    );
    expect(button("Save policy").closest("fieldset")?.disabled).toBe(true);
    // Credential writes remain available (integrations:manage owns keys).
    await renderTenant();
    expect(button("Test").closest("fieldset")?.disabled).not.toBe(true);
  });

  it("requires a base URL for an OpenAI-compatible org provider before posting", async () => {
    const calls = await renderTenant();
    await setInputValue(
      container.querySelector("#llm-provider-name") as HTMLInputElement,
      "Acme 2",
    );
    await click("Add provider");
    expect(container.textContent).toContain(
      "Enter an https base URL for an OpenAI-compatible provider.",
    );
    expect(
      calls.some((call) => call.method === "POST" && call.url.includes("/llm/providers")),
    ).toBe(false);

    await setSelectValue(
      container.querySelector("#llm-provider-kind") as HTMLSelectElement,
      "anthropic",
    );
    await click("Add provider");
    const post = calls.find(
      (call) => call.method === "POST" && call.url.endsWith("/api/integrations/acme/llm/providers"),
    );
    expect(post?.body).toEqual({ name: "Acme 2", kind: "anthropic" });
  });

  it("renders a typed credential test failure with its server code", async () => {
    const calls = installFetch((call) => {
      if (call.method === "POST" && call.url.endsWith("/test")) {
        return fail(503, "LLM_PROVIDER_ENDPOINT_FAILED", "endpoint refused");
      }
      return undefined;
    });
    await renderElement(
      <LlmSettingsAdmin props={TENANT_LABELS} emit={() => undefined} />,
      (target) => seedTenant(target),
    );
    await click("Test", 0);
    expect(calls.some((call) => call.url.endsWith("/test"))).toBe(true);
    await waitFor(
      () =>
        container.textContent?.includes(
          "Connection test failed: LLM_PROVIDER_ENDPOINT_FAILED: endpoint refused",
        ) ?? false,
    );
  });
});

describe("platform LLM console", () => {
  const NEW_KEY = "sk-new-provider-123456";

  function byId<T extends HTMLElement>(id: string): T | null {
    return container.querySelector<T>(`#${id}`);
  }

  async function selectComboboxModel(inputId: string, modelId: string): Promise<void> {
    const input = byId<HTMLInputElement>(inputId);
    if (!input) throw new Error(`combobox input not found: ${inputId}`);
    await setInputValue(input, modelId);
    await settle();
    // Options render the friendly label (`GPT New · OpenAI`), not the raw model id; after typing
    // the filter, the matching option is the only/first rendered row.
    const option = container.querySelector<HTMLElement>('[role="option"]');
    if (!option) throw new Error(`option not found for filter: ${modelId}`);
    await act(async () => {
      option.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
      await Promise.resolve();
    });
    await settle();
  }

  async function fillProviderAndKey(
    key: string,
    overrides: { name?: string; baseUrl?: string; label?: string } = {},
  ): Promise<void> {
    await setInputValue(
      byId<HTMLInputElement>("platform-provider-setup-name")!,
      overrides.name ?? "OpenAI Two",
    );
    await setInputValue(
      byId<HTMLInputElement>("platform-provider-setup-baseurl")!,
      overrides.baseUrl ?? "https://api.new.example/v1",
    );
    await setInputValue(
      byId<HTMLInputElement>("platform-provider-setup-label")!,
      overrides.label ?? "Primary",
    );
    await setInputValue(byId<HTMLInputElement>("platform-provider-setup-api-key")!, key);
  }

  it("renders the platform console with sections, key health, lifecycle labels and no secrets", async () => {
    const calls = await renderPlatform({
      loaded: {
        credentials: [
          PLATFORM_CREDENTIAL,
          PLATFORM_CREDENTIAL_DISABLED,
          PLATFORM_CREDENTIAL_REVOKED,
        ],
      },
    });
    const text = container.textContent ?? "";
    for (const heading of [
      "Platform providers",
      "Platform API keys",
      "Platform models",
      "Platform policy",
      "Per-organization overrides",
      "Effective policy preview",
      "Organization usage",
    ]) {
      expect(text, heading).toContain(heading);
    }
    // Key health summary on the provider card.
    expect(text).toContain("API keys: 1 Active, 1 Disabled, 1 Revoked");
    // Lifecycle labels are Disable/Enable; the old Retire/Activate/Governance affordances are gone.
    expect(buttonCount("Retire")).toBe(0);
    expect(buttonCount("Activate")).toBe(0);
    expect(buttonCount("Governance")).toBe(0);
    // Revoked key card stays as history with the hint, and offers no actions.
    expect(text).toContain(PLATFORM_LABELS.credentialRevokedHintLabel);
    // The revoked card (label "Platform old") offers no buttons at all.
    const revokedCard = [...container.querySelectorAll("li")].find((node) =>
      node.textContent?.includes("Platform old"),
    );
    expect(revokedCard).toBeTruthy();
    expect(revokedCard!.querySelectorAll("button").length).toBe(0);
    // Platform internals and secrets are never rendered.
    expect(text).not.toContain("sk-should-not-render");
    expect(text).not.toContain("sk-platform-private");
    expect(calls).toEqual([]);
  });

  it("shows only enabled models of active providers in the read-only Models table", async () => {
    const disabledProvider = {
      ...PLATFORM_PROVIDER,
      id: "prov-off",
      name: "Off Provider",
      status: "disabled" as const,
    };
    await renderPlatform({
      loaded: {
        providers: [PLATFORM_PROVIDER, disabledProvider],
        models: [
          PLATFORM_MODEL,
          PLATFORM_MODEL_EXTRA,
          { ...PLATFORM_MODEL, id: "model-off", modelId: "gpt-off", available: false },
          {
            ...PLATFORM_MODEL,
            id: "model-hidden",
            providerId: "prov-off",
            modelId: "gpt-hidden",
            available: true,
          },
        ],
      },
    });
    const text = container.textContent ?? "";
    expect(text).toContain("gpt-a");
    expect(text).toContain("gpt-b");
    expect(text).not.toContain("gpt-off");
    expect(text).not.toContain("gpt-hidden");
    // The disabled provider itself remains on the platform Providers card so it can be enabled.
    expect(text).toContain("Off Provider");
    const table = container.querySelector("table");
    expect(table).not.toBeNull();
    expect(table!.querySelectorAll("button").length).toBe(0);
  });

  it("walks the three-step Add platform provider wizard, auto-defaults a single model and commits atomically", async () => {
    const calls = await renderPlatform();
    await click("Add platform provider");
    // Manual entry is collapsed by default.
    expect(byId("platform-provider-setup-manual-model-id")).toBeNull();
    await click("Next");
    expect(container.textContent).toContain(PLATFORM_LABELS.providerSetupProviderNameRequiredLabel);
    expect(calls.some((call) => call.url.includes("provider-setups:preview"))).toBe(false);

    await fillProviderAndKey(NEW_KEY);
    await click("Next");
    await waitFor(() => byId("platform-provider-setup-models") !== null);
    expect(
      calls.some(
        (call) =>
          call.url.endsWith("/api/platform/llm/provider-setups:preview") &&
          (call.body as { provider?: { name?: string } }).provider?.name === "OpenAI Two",
      ),
    ).toBe(true);
    // The manual block stays collapsed until expanded.
    expect(byId("platform-provider-setup-manual-model-id")).toBeNull();
    await act(async () => {
      const toggle = [...container.querySelectorAll("button")].find((node) =>
        node.textContent?.startsWith("Manual models"),
      );
      toggle!.click();
      await Promise.resolve();
    });
    await settle();
    expect(byId("platform-provider-setup-manual-model-id")).not.toBeNull();

    await selectComboboxModel("platform-provider-setup-models", "gpt-new");
    await click("Next");
    await waitFor(() => byId("platform-provider-setup-default-model") !== null);
    // One selected model becomes the default automatically.
    const defaultSelect = byId<HTMLSelectElement>("platform-provider-setup-default-model")!;
    expect(defaultSelect.options[defaultSelect.selectedIndex]?.textContent).toContain("GPT New");
    // New-provider wizard has no allowlist/trial; expiry defaults to Never; limits are collapsed as Unlimited.
    expect(byId("platform-provider-setup-restrict")).toBeNull();
    expect(byId<HTMLSelectElement>("platform-provider-setup-expiry-mode")!.value).toBe("never");
    expect(container.textContent).toContain("Unlimited");
    expect(byId("platform-provider-setup-monthlyTokens")).toBeNull();

    await click("Save provider");
    await waitFor(() =>
      calls.some(
        (call) => call.method === "POST" && call.url.endsWith("/api/platform/llm/provider-setups"),
      ),
    );
    const save = calls.find(
      (call) => call.method === "POST" && call.url.endsWith("/api/platform/llm/provider-setups"),
    )!;
    expect(save.body).toMatchObject({
      provider: {
        name: "OpenAI Two",
        kind: "openai_compatible",
        baseUrl: "https://api.new.example/v1",
      },
      credential: {
        label: "Primary",
        apiKey: NEW_KEY,
        defaultModel: { modelId: "gpt-new" },
        modelAllowlist: null,
      },
      models: [{ modelId: "gpt-new", displayName: "GPT New", source: "fetched" }],
    });
    // The wire schema defaults the explicit verification mode; the UI does not send "skip" here.
    expect(save.body).toMatchObject({ verification: "required" });
  });

  it("validates Connect, keeps a preview failure on Connect, and saves the explicit manual fallback with verification skip", async () => {
    const calls = await renderPlatform({}, (call) =>
      call.url.endsWith("/provider-setups:preview")
        ? fail(401, "LLM_CREDENTIAL_REJECTED", "key rejected")
        : undefined,
    );
    await click("Add platform provider");
    await click("Next");
    expect(container.textContent).toContain(PLATFORM_LABELS.providerSetupProviderNameRequiredLabel);

    await setInputValue(byId<HTMLInputElement>("platform-provider-setup-name")!, "OpenAI Two");
    await setInputValue(
      byId<HTMLInputElement>("platform-provider-setup-baseurl")!,
      "https://api.new.example/v1",
    );
    await setInputValue(byId<HTMLInputElement>("platform-provider-setup-label")!, "Primary");
    await setInputValue(byId<HTMLInputElement>("platform-provider-setup-api-key")!, "short");
    await click("Next");
    expect(container.textContent).toContain(PLATFORM_LABELS.credentialApiKeyInvalidLabel);
    expect(calls.some((call) => call.url.includes("provider-setups:preview"))).toBe(false);

    await setInputValue(byId<HTMLInputElement>("platform-provider-setup-api-key")!, NEW_KEY);
    await click("Next");
    await waitFor(() => (container.textContent ?? "").includes("key rejected"));
    // Still on Connect with typed values kept; no Models step yet.
    expect(byId("platform-provider-setup-name")).not.toBeNull();
    expect(byId("platform-provider-setup-models")).toBeNull();

    await click(PLATFORM_LABELS.providerSetupSkipVerificationLabel);
    await waitFor(() => byId("platform-provider-setup-manual-model-id") !== null);
    expect(container.textContent).toContain(PLATFORM_LABELS.providerSetupSkipVerificationWarning);
    await setInputValue(
      byId<HTMLInputElement>("platform-provider-setup-manual-model-id")!,
      "gpt-manual",
    );
    await setInputValue(
      byId<HTMLInputElement>("platform-provider-setup-manual-display")!,
      "Manual",
    );
    await click(PLATFORM_LABELS.providerSetupManualModelAddLabel);
    await click("Next");
    await waitFor(() => byId("platform-provider-setup-default-model") !== null);
    await click("Save provider");
    await waitFor(() =>
      calls.some(
        (call) => call.method === "POST" && call.url.endsWith("/api/platform/llm/provider-setups"),
      ),
    );
    const save = calls.find(
      (call) => call.method === "POST" && call.url.endsWith("/api/platform/llm/provider-setups"),
    )!;
    expect(save.body).toMatchObject({
      credential: {
        label: "Primary",
        apiKey: NEW_KEY,
        defaultModel: { modelId: "gpt-manual" },
        modelAllowlist: null,
      },
      models: [{ modelId: "gpt-manual", displayName: "Manual", source: "manual" }],
      verification: "skip",
    });
  });

  it("keeps typed values across Back and closes on Cancel without persisting anything", async () => {
    const calls = await renderPlatform();
    await click("Add platform provider");
    await fillProviderAndKey(NEW_KEY);
    await click("Next");
    await waitFor(() => byId("platform-provider-setup-models") !== null);
    await click("Back");
    expect(byId<HTMLInputElement>("platform-provider-setup-name")!.value).toBe("OpenAI Two");
    expect(byId<HTMLInputElement>("platform-provider-setup-api-key")!.value).toBe(NEW_KEY);
    await click("Cancel");
    expect(byId("platform-provider-setup-name")).toBeNull();
    expect(
      calls.some(
        (call) =>
          call.method === "POST" &&
          (call.url.endsWith("/provider-setups") ||
            call.url.endsWith("/credential-setups") ||
            call.url.endsWith("/api/platform/llm/credentials")),
      ),
    ).toBe(false);
  });

  it("invalidates the preview when provider fields or the key change and refetches on Next", async () => {
    const calls = await renderPlatform({}, (call) =>
      call.url.endsWith("/provider-setups:preview")
        ? ok({
            ok: true,
            credentialVerified: true,
            verificationMethod: "models-endpoint",
            baseUrl: "https://api.new.example/v1",
            latencyMs: 12,
            models: [{ modelId: "gpt-new", displayName: "GPT New" }],
          })
        : undefined,
    );
    await click("Add platform provider");
    await fillProviderAndKey(NEW_KEY);
    await click("Next");
    await waitFor(() => byId("platform-provider-setup-models") !== null);
    await click("Back");
    // Next without changes reuses the fetched list (no extra preview call).
    await click("Next");
    await waitFor(() => byId("platform-provider-setup-models") !== null);
    expect(calls.filter((call) => call.url.includes("provider-setups:preview"))).toHaveLength(1);
    await click("Back");
    await setInputValue(
      byId<HTMLInputElement>("platform-provider-setup-api-key")!,
      "sk-other-key-987654",
    );
    await click("Next");
    await waitFor(() => byId("platform-provider-setup-models") !== null);
    expect(calls.filter((call) => call.url.includes("provider-setups:preview"))).toHaveLength(2);
    await click("Back");
    await setInputValue(byId<HTMLInputElement>("platform-provider-setup-name")!, "OpenAI Three");
    await click("Next");
    await waitFor(() => byId("platform-provider-setup-models") !== null);
    const previews = calls.filter((call) => call.url.includes("provider-setups:preview"));
    expect(previews).toHaveLength(3);
    expect((previews[2]!.body as { provider?: { name?: string } }).provider?.name).toBe(
      "OpenAI Three",
    );
  });

  it("Add key fetches with Next, offers only not-yet-catalogued models and saves a credential setup", async () => {
    const calls = await renderPlatform({}, (call) =>
      call.url.endsWith("/provider-setups:preview")
        ? ok({
            ok: true,
            credentialVerified: true,
            verificationMethod: "models-endpoint",
            baseUrl: "https://api.openai.com/v1",
            latencyMs: 9,
            models: [
              { modelId: "gpt-a", displayName: "GPT A" },
              { modelId: "gpt-new", displayName: "GPT New" },
            ],
          })
        : undefined,
    );
    await click("Add key");
    expect(container.textContent).toContain("Provider: OpenAI");
    await setInputValue(byId<HTMLInputElement>("platform-provider-setup-label")!, "Second key");
    await setInputValue(byId<HTMLInputElement>("platform-provider-setup-api-key")!, NEW_KEY);
    await click("Next");
    await waitFor(() => byId("platform-provider-setup-models") !== null);
    const preview = calls.find((call) => call.url.includes("provider-setups:preview"))!;
    expect(preview.body).toMatchObject({ providerId: "prov-plat", apiKey: NEW_KEY });
    // gpt-a already exists in the catalogue, so only gpt-new is offered.
    const search = byId<HTMLInputElement>("platform-provider-setup-models")!;
    await setInputValue(search, "gpt-a");
    await settle();
    expect(container.querySelectorAll('[role="option"]').length).toBe(0);
    await selectComboboxModel("platform-provider-setup-models", "gpt-new");
    await click("Next");
    await waitFor(() => byId("platform-provider-setup-default-model") !== null);
    // Add key keeps the per-key allowlist over the provider's available catalogue.
    expect(byId("platform-provider-setup-restrict")).not.toBeNull();
    await click("Save key");
    await waitFor(() =>
      calls.some(
        (call) =>
          call.method === "POST" && call.url.endsWith("/api/platform/llm/credential-setups"),
      ),
    );
    const save = calls.find(
      (call) => call.method === "POST" && call.url.endsWith("/api/platform/llm/credential-setups"),
    )!;
    expect(save.body).toMatchObject({
      providerId: "prov-plat",
      credential: {
        label: "Second key",
        apiKey: NEW_KEY,
        defaultModel: null,
        modelAllowlist: null,
      },
      models: [{ modelId: "gpt-new", displayName: "GPT New", source: "fetched" }],
    });
  });

  it("Add key with no new models falls back to the plain credential create", async () => {
    const calls = await renderPlatform();
    await click("Add key");
    await setInputValue(byId<HTMLInputElement>("platform-provider-setup-label")!, "Second key");
    await setInputValue(byId<HTMLInputElement>("platform-provider-setup-api-key")!, NEW_KEY);
    await click("Next");
    await waitFor(() => container.textContent?.includes("No models were returned") ?? false);
    await click("Next");
    await waitFor(() => byId("platform-provider-setup-default-model") !== null);
    await click("Save key");
    await waitFor(() =>
      calls.some(
        (call) => call.method === "POST" && call.url.endsWith("/api/platform/llm/credentials"),
      ),
    );
    expect(calls.some((call) => call.url.endsWith("/api/platform/llm/credential-setups"))).toBe(
      false,
    );
    const save = calls.find(
      (call) => call.method === "POST" && call.url.endsWith("/api/platform/llm/credentials"),
    )!;
    expect(save.body).toMatchObject({ providerId: "prov-plat", funding: "platform" });
  });

  it("Manage models preselects available catalogue rows, adds chosen fetched models and saves the desired set", async () => {
    const secondKey = orgCredential({
      id: "cred-two",
      providerId: "prov-plat",
      providerName: "OpenAI",
      scope: "platform",
      orgId: null,
      label: "Second key",
      funding: "platform",
      last4: "2222",
      limits: {},
      createdAt: "2026-12-24T00:00:00.000Z",
    });
    const calls = await renderPlatform(
      { loaded: { credentials: [PLATFORM_CREDENTIAL, secondKey] } },
      (call) =>
        call.method === "POST" && call.url.includes("/credentials/") && call.url.endsWith("/test")
          ? ok({
              ok: true,
              credentialVerified: true,
              verificationMethod: "models-endpoint",
              providerId: "prov-plat",
              providerKind: "openai_compatible",
              baseUrl: "https://api.openai.com/v1",
              latencyMs: 5,
              models: [
                { modelId: "gpt-a", displayName: "GPT A" },
                { modelId: "gpt-b", displayName: "GPT B" },
                { modelId: "gpt-new", displayName: "GPT New" },
              ],
            })
          : undefined,
    );
    await click("Manage models");
    await waitFor(() => byId("platform-manage-models-prov-plat") !== null);
    // First usable key is used by default, and a key picker appears when several keys are usable.
    expect(calls.some((call) => call.url.endsWith("/credentials/cred-plat-SECRET/test"))).toBe(
      true,
    );
    const keyPicker = byId<HTMLSelectElement>("platform-manage-key-prov-plat")!;
    expect([...keyPicker.options].map((option) => option.value)).toEqual([
      "cred-plat-SECRET",
      "cred-two",
    ]);
    // Available catalogue rows (gpt-a, gpt-b) start checked; add gpt-new and uncheck gpt-b.
    expect(container.querySelector('button[aria-label="Remove GPT A"]')).not.toBeNull();
    expect(container.querySelector('button[aria-label="Remove GPT B"]')).not.toBeNull();
    await selectComboboxModel("platform-manage-models-prov-plat", "gpt-new");
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Remove GPT B"]')!.click();
      await Promise.resolve();
    });
    await settle();
    await click("Save provider");
    await waitFor(() =>
      calls.some((call) => call.url.endsWith("/providers/prov-plat/models:manage")),
    );
    const save = calls.find((call) => call.url.endsWith("/providers/prov-plat/models:manage"))!;
    expect(save.body).toMatchObject({
      availableModelIds: ["gpt-a", "gpt-new"],
    });
    const candidates = (save.body as { models: Array<{ modelId: string; source: string }> }).models;
    expect(candidates.find((row) => row.modelId === "gpt-new")?.source).toBe("fetched");
  });

  it("Disable and Revoke capture a reason; revoked cards keep history and offer no actions", async () => {
    vi.stubGlobal(
      "prompt",
      vi.fn(() => "paused by test"),
    );
    vi.stubGlobal(
      "confirm",
      vi.fn(() => true),
    );
    const calls = await renderPlatform();
    // Provider card Disable is first; the active credential's Disable is second.
    await click("Disable", 1);
    const status = calls.find((call) => call.method === "POST" && call.url.endsWith("/status"))!;
    expect(status.url).toContain("/credentials/cred-plat-SECRET/status");
    expect(status.body).toMatchObject({
      status: "disabled",
      reason: "paused by test",
    });
    await click("Revoke", 0);
    const revoke = calls.find((call) => call.method === "POST" && call.url.endsWith("/revoke"))!;
    expect(revoke.url).toContain("/credentials/cred-plat-SECRET/revoke");
    expect(revoke.body).toMatchObject({ reason: "paused by test" });
  });

  it("saves the platform policy without allowlists and clears the removed legacy fields", async () => {
    const calls = await renderPlatform();
    const text = container.textContent ?? "";
    for (const heading of [
      "Platform defaults (fallback route)",
      "Default limits — all tenants, all providers",
      "Hard ceilings — nothing may exceed",
      "Default limits per user (per member, not per tenant)",
      "Alert threshold",
    ]) {
      expect(text).toContain(heading);
    }
    expect(text).not.toContain("Restrict platform funding to selected models");
    expect(text).not.toContain("Restrict platform funding to selected providers");
    await click("Save platform policy");
    const put = calls.find(
      (call) => call.method === "PUT" && call.url.endsWith("/api/platform/llm/policy"),
    )!;
    const body = put.body as Record<string, unknown>;
    expect(body).not.toHaveProperty("allowedModels");
    expect(body).not.toHaveProperty("allowedProviders");
    expect(body.alertThresholds).toBeNull();
  });

  it("lists per-organization overrides with Edit and confirmed Delete, and the chooser offers only orgs without one", async () => {
    vi.stubGlobal(
      "confirm",
      vi.fn(() => true),
    );
    const calls = await renderPlatform(
      { loaded: { orgPolicies: [PLATFORM_ORG_POLICY] }, org: null },
      (call) =>
        call.method === "GET" && call.url.endsWith("/api/platform/llm/orgs/org-1/policy")
          ? ok({ policy: PLATFORM_ORG_POLICY })
          : undefined,
    );
    const text = container.textContent ?? "";
    expect(text).toContain("acme");
    expect(text).toContain("Pilot");
    expect(text).toContain("Automatic");
    const orgSelect = byId<HTMLSelectElement>("platform-llm-org")!;
    expect([...orgSelect.options].map((option) => option.value)).toEqual(["", "org-2"]);
    const overrideRow = [...container.querySelectorAll("li")].find(
      (node) => node.textContent?.includes("acme") && node.textContent?.includes("Pilot"),
    )!;
    await act(async () => {
      [...overrideRow.querySelectorAll("button")]
        .find((node) => node.textContent?.trim() === "Edit")!
        .click();
      await Promise.resolve();
    });
    await settle();
    await waitFor(() =>
      calls.some(
        (call) => call.method === "GET" && call.url.endsWith("/api/platform/llm/orgs/org-1/policy"),
      ),
    );
    await waitFor(() => container.textContent?.includes("Funding path") ?? false);
    await click("Delete override", 0);
    await waitFor(() =>
      calls.some(
        (call) =>
          call.method === "DELETE" && call.url.endsWith("/api/platform/llm/orgs/org-1/policy"),
      ),
    );
  });

  it("explains the per-org allowlist without the removed platform allowlist and saves the funding path", async () => {
    const calls = await renderPlatform({
      loaded: { orgPolicies: [PLATFORM_ORG_POLICY] },
      org: { orgId: "org-1", policy: PLATFORM_ORG_POLICY, effective: EFFECTIVE, loadedAt: 1 },
    });
    const text = container.textContent ?? "";
    expect(text).toContain(
      "Limit which enabled platform models this organization may use. Off means every enabled platform model is allowed (tenant policy and per-key limits can still narrow).",
    );
    expect(text).not.toContain("replaces the platform allowlist");
    const funding = [...container.querySelectorAll("select")].find((select) =>
      [...select.options].some((option) => option.textContent === "Force platform-funded"),
    );
    expect(funding).toBeTruthy();
    expect([...funding!.options].map((option) => option.textContent)).toEqual([
      "Automatic",
      "Force platform-funded",
      "Force organization's own keys (BYOK)",
    ]);
    await setSelectValue(funding!, "platform");
    await click("Save override");
    await waitFor(() =>
      calls.some(
        (call) => call.method === "PUT" && call.url.endsWith("/api/platform/llm/orgs/org-1/policy"),
      ),
    );
    const save = calls.find(
      (call) => call.method === "PUT" && call.url.endsWith("/api/platform/llm/orgs/org-1/policy"),
    )!;
    expect(save.body).toMatchObject({ fundingOverride: "platform" });
  });

  it("hides the null user bucket from the By-user chart, explains system-only usage, and hides breakdowns with no runs", async () => {
    const base = {
      orgId: "org-1",
      period: "2026-12",
      credentialId: null,
      cursors: [null],
      index: 0,
      loadedAt: 1,
      items: [],
      nextCursor: null,
    };
    const systemOnly = {
      ...base,
      summary: {
        orgId: "org-1",
        period: "2026-12",
        total: { tokensIn: 10, tokensOut: 5, tokensTotal: 15, runs: 1 },
        byCredential: [{ key: "platform", tokensIn: 10, tokensOut: 5, tokensTotal: 15, runs: 1 }],
        byUser: [{ key: null, tokensIn: 10, tokensOut: 5, tokensTotal: 15, runs: 1 }],
        byModel: [{ key: "gpt-a", tokensIn: 10, tokensOut: 5, tokensTotal: 15, runs: 1 }],
        byFunding: [{ key: "platform", tokensIn: 10, tokensOut: 5, tokensTotal: 15, runs: 1 }],
      },
    };
    await renderPlatform({ orgUsage: systemOnly });
    expect(container.textContent).toContain(PLATFORM_LABELS.usageByUserSystemOnlyLabel);
    expect(container.textContent).not.toContain(`${PLATFORM_LABELS.usageUnattributedLabel}:`);

    const mixed = {
      ...base,
      summary: {
        ...systemOnly.summary,
        byUser: [
          { key: "user-1", tokensIn: 10, tokensOut: 5, tokensTotal: 15, runs: 1 },
          { key: null, tokensIn: 10, tokensOut: 5, tokensTotal: 15, runs: 1 },
        ],
      },
    };
    await act(async () => root.unmount());
    container.remove();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await renderPlatform({ orgUsage: mixed });
    expect(container.textContent).toContain("user-1:");
    expect(container.textContent).not.toContain(`${PLATFORM_LABELS.usageUnattributedLabel}:`);

    const empty = {
      ...base,
      summary: {
        orgId: "org-1",
        period: "2026-12",
        total: { tokensIn: 0, tokensOut: 0, tokensTotal: 0, runs: 0 },
        byCredential: [],
        byUser: [],
        byModel: [],
        byFunding: [],
      },
    };
    await act(async () => root.unmount());
    container.remove();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await renderPlatform({ orgUsage: empty });
    expect(container.textContent).not.toContain(PLATFORM_LABELS.usageByCredentialLabel);
    expect(container.textContent).not.toContain(PLATFORM_LABELS.usageByUserLabel);
  });
});
