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
    trial: false,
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
  allowedModels: [{ providerId: "prov-plat", modelId: "gpt-a" }],
  allowedProviders: null,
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
        markedUnavailable: null,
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
      markedUnavailable: 0,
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
  it("renders the platform console and maps raw platform key ids to labels (no secrets/raw ids)", async () => {
    await renderPlatform({
      loaded: {
        credentials: [PLATFORM_CREDENTIAL, PLATFORM_CREDENTIAL_DISABLED],
      },
      org: { orgId: "org-1", policy: null, effective: EFFECTIVE, loadedAt: 1 },
    });
    const text = container.textContent ?? "";
    const headings = [...container.querySelectorAll("h1, h2, h3, h4, h5, h6")].map(
      (node) => node.textContent?.trim() ?? "",
    );
    expect(headings).not.toContain(PLATFORM_LABELS.title);
    expect(text).not.toContain(PLATFORM_LABELS.description ?? "\u0000");
    expect(text).toContain("Platform providers");
    expect(text).toContain("Platform API keys");
    expect(text).toContain("Platform key");
    expect(text).toContain("Platform standby");
    expect(text).toContain("Disabled reason: Paused");
    expect(text).toContain("GPT A");
    expect(text).toContain("gpt-a · OpenAI");
    expect(text).toContain("gpt-x · prov-org");
    expect(text).toContain("Organization overrides");
    expect(text).toContain("acme (org-1)");
    expect(text).toContain("Effective policy preview");
    expect(text).toContain("Organization usage");
    expect(text).toContain("Period 2026-12");
    // The platform usage is full-fidelity on the wire, but the UI renders the key label, never the
    // raw credential id or any secret marker.
    expect(text).toContain("Platform key: 15 tokens, 1 runs");
    expect(text).not.toContain("cred-plat-SECRET");
    expect(text).not.toContain("sk-");
    expect(text).not.toContain("cred-plat-disabled");
  });

  it("shows no legacy provider, platform key or manual model creation forms", async () => {
    await renderPlatform();
    const text = container.textContent ?? "";
    expect(text).not.toContain("Add platform API key");
    expect(text).not.toContain("Add manual model");
    expect(container.querySelector("#platform-provider-setup-name")).toBeNull();
    expect(container.querySelector("#platform-provider-name")).toBeNull();
    expect(container.querySelector("#platform-credential-create-provider")).toBeNull();
    expect(container.querySelector("#platform-credential-create-api-key")).toBeNull();
    expect(container.querySelector("#platform-model-add-id-prov-plat")).toBeNull();
    // The single guided entry point plus the provider-card resource actions remain.
    expect(button("Add platform provider")).toBeTruthy();
    expect(button("Add key")).toBeTruthy();
    expect(button("Add model")).toBeTruthy();
  });

  it("walks the Add platform provider wizard and commits provider, key and models atomically", async () => {
    const calls = await renderPlatform({
      loaded: {
        providers: [],
        credentials: [],
        models: [],
      },
    });
    await click("Add platform provider");
    expect(container.querySelector("#platform-provider-setup-name")).not.toBeNull();
    await setInputValue(
      container.querySelector("#platform-provider-setup-name") as HTMLInputElement,
      "OpenAI Two",
    );
    await setInputValue(
      container.querySelector("#platform-provider-setup-baseurl") as HTMLInputElement,
      "https://api.openai.com/v1",
    );
    calls.length = 0;
    await click("Next");
    await setInputValue(
      container.querySelector("#platform-provider-setup-label") as HTMLInputElement,
      "Primary key",
    );
    await setInputValue(
      container.querySelector("#platform-provider-setup-api-key") as HTMLInputElement,
      "sk-new-platform-123456",
    );
    // Advancing without a preview is blocked; the preview is draft-only and never saves the key.
    await click("Next");
    expect(container.textContent).toContain("Test the key and fetch models before continuing.");
    calls.length = 0;
    await click("Test & fetch models");
    await waitFor(
      () => container.textContent?.includes("Connection test passed — 2 models in 23 ms.") ?? false,
    );
    const previewCall = calls.find(
      (call) =>
        call.method === "POST" && call.url.endsWith("/api/platform/llm/provider-setups:preview"),
    );
    expect(previewCall?.body).toEqual({
      provider: {
        name: "OpenAI Two",
        kind: "openai_compatible",
        baseUrl: "https://api.openai.com/v1",
      },
      apiKey: "sk-new-platform-123456",
    });
    expect(
      calls.filter(
        (call) =>
          call.method !== "GET" && !call.url.endsWith("/api/platform/llm/provider-setups:preview"),
      ),
    ).toEqual([]);
    await click("Next");
    const selectAll = [...container.querySelectorAll("label")].find(
      (label) => label.textContent?.trim() === "Select all",
    );
    const selectAllInput = selectAll?.querySelector("input") as HTMLInputElement | null;
    await act(async () => {
      selectAllInput?.click();
    });
    await settle();
    expect(container.textContent).toContain("2 selected");
    const manualId = container.querySelector(
      "#platform-provider-setup-manual-model-id",
    ) as HTMLInputElement;
    await setInputValue(manualId, "local-model");
    await setInputValue(
      container.querySelector("#platform-provider-setup-manual-display") as HTMLInputElement,
      "Local Model",
    );
    const manualSection = manualId.closest("div.space-y-2") as HTMLElement;
    const addManual = [...manualSection.querySelectorAll("button")].find(
      (candidate) => candidate.textContent?.trim() === "Add manual model",
    ) as HTMLButtonElement | undefined;
    await act(async () => {
      addManual?.click();
      await Promise.resolve();
    });
    await settle();
    expect(container.textContent).toContain("Local Model");
    calls.length = 0;
    await click("Next");
    expect(calls.filter((call) => call.method === "POST")).toEqual([]);
    const defaultSelect = container.querySelector(
      "#platform-provider-setup-default-model",
    ) as HTMLSelectElement;
    const defaultOptionTexts = [...defaultSelect.options].map((option) => option.textContent ?? "");
    expect(defaultOptionTexts.some((text) => text.includes("GPT New"))).toBe(true);
    expect(defaultOptionTexts.some((text) => text.includes("Local Model"))).toBe(true);
    expect(defaultOptionTexts.some((text) => text.includes("GPT B"))).toBe(false);
    const gptNewOption = [...defaultSelect.options].find((option) =>
      option.textContent?.includes("GPT New"),
    );
    await setSelectValue(defaultSelect, gptNewOption?.value ?? "");
    expect(defaultSelect.value).toContain("gpt-new");
    const restrict = container.querySelector(
      "#platform-provider-setup-restrict",
    ) as HTMLInputElement;
    await act(async () => {
      restrict.click();
    });
    await settle();
    expect(restrict.checked).toBe(true);
    // The default must belong to the restricted allowlist.
    await click("Save provider");
    expect(container.textContent).toContain("The default model must be included in the allowlist.");
    expect(
      calls.some(
        (call) => call.method === "POST" && call.url.endsWith("/api/platform/llm/provider-setups"),
      ),
    ).toBe(false);
    const allowRow = [...container.querySelectorAll("[data-model-picker] label")].find((label) =>
      label.textContent?.includes("GPT New"),
    );
    await act(async () => {
      (allowRow?.querySelector("input") as HTMLInputElement | null)?.click();
    });
    await settle();
    const trial = container.querySelector("#platform-provider-setup-trial") as HTMLInputElement;
    await act(async () => {
      trial.click();
    });
    await setInputValue(
      container.querySelector("#platform-provider-setup-expires") as HTMLInputElement,
      "2027-01-15T10:00",
    );
    await setInputValue(
      container.querySelector("#platform-provider-setup-monthlyTokens") as HTMLInputElement,
      "5000",
    );
    calls.length = 0;
    await click("Save provider");
    const setupCall = calls.find(
      (call) => call.method === "POST" && call.url.endsWith("/api/platform/llm/provider-setups"),
    );
    expect(setupCall?.body).toEqual({
      provider: {
        name: "OpenAI Two",
        kind: "openai_compatible",
        baseUrl: "https://api.openai.com/v1",
      },
      credential: {
        label: "Primary key",
        apiKey: "sk-new-platform-123456",
        trial: true,
        expiresAt: new Date("2027-01-15T10:00").toISOString(),
        limits: { monthlyTokens: 5000, runTokens: null, ratePerMinute: null, concurrency: null },
        defaultModel: { modelId: "gpt-new" },
        modelAllowlist: [{ modelId: "gpt-new" }],
      },
      models: [
        { modelId: "gpt-new", displayName: "GPT New", source: "fetched" },
        { modelId: "gpt-a", displayName: "GPT A", source: "fetched" },
        { modelId: "local-model", displayName: "Local Model", source: "manual" },
      ],
      verification: "required",
    });
    expect(
      calls.some(
        (call) =>
          call.method === "POST" &&
          (call.url.endsWith("/api/platform/llm/providers") ||
            call.url.endsWith("/api/platform/llm/credentials") ||
            call.url.endsWith("/api/platform/llm/models")),
      ),
    ).toBe(false);
    await waitFor(() => container.textContent?.includes("Platform provider added.") ?? false);
    await waitFor(() =>
      calls.some(
        (call) =>
          call.method === "GET" && call.url.includes("/platform/llm/orgs/org-1/effective-policy"),
      ),
    );
  });

  it("supports Back and Cancel in the wizard without persisting anything", async () => {
    const calls = await renderPlatform();
    await click("Add platform provider");
    await setInputValue(
      container.querySelector("#platform-provider-setup-name") as HTMLInputElement,
      "Draft provider",
    );
    await setInputValue(
      container.querySelector("#platform-provider-setup-baseurl") as HTMLInputElement,
      "https://api.draft.example/v1",
    );
    await click("Next");
    await setInputValue(
      container.querySelector("#platform-provider-setup-label") as HTMLInputElement,
      "Draft key",
    );
    await setInputValue(
      container.querySelector("#platform-provider-setup-api-key") as HTMLInputElement,
      "sk-draft-123456",
    );
    await click("Test & fetch models");
    await waitFor(
      () => container.textContent?.includes("Connection test passed — 2 models in 23 ms.") ?? false,
    );
    await click("Next");
    await click("Back");
    expect(
      (container.querySelector("#platform-provider-setup-api-key") as HTMLInputElement).value,
    ).toBe("sk-draft-123456");
    expect(
      (container.querySelector("#platform-provider-setup-label") as HTMLInputElement).value,
    ).toBe("Draft key");
    await click("Back");
    expect(
      (container.querySelector("#platform-provider-setup-name") as HTMLInputElement).value,
    ).toBe("Draft provider");
    calls.length = 0;
    await click("Cancel");
    expect(container.querySelector("#platform-provider-setup-name")).toBeNull();
    expect(button("Add platform provider")).toBeTruthy();
    expect(calls.filter((call) => call.method !== "GET")).toEqual([]);
  });

  it("validates every wizard step before sending a save", async () => {
    const calls = await renderPlatform({ loaded: { providers: [], credentials: [], models: [] } });
    await click("Add platform provider");
    await click("Next");
    expect(container.textContent).toContain("Enter a provider name.");
    await setInputValue(
      container.querySelector("#platform-provider-setup-name") as HTMLInputElement,
      "Validated provider",
    );
    await click("Next");
    expect(container.textContent).toContain("Enter a base URL for an OpenAI-compatible provider.");
    await setInputValue(
      container.querySelector("#platform-provider-setup-baseurl") as HTMLInputElement,
      "https://api.validated.example/v1",
    );
    await click("Next");
    await click("Next");
    expect(container.textContent).toContain("Enter a key label.");
    await setInputValue(
      container.querySelector("#platform-provider-setup-label") as HTMLInputElement,
      "Validated key",
    );
    await setInputValue(
      container.querySelector("#platform-provider-setup-api-key") as HTMLInputElement,
      "short",
    );
    await click("Next");
    expect(container.textContent).toContain("Enter the API key (at least 8 characters).");
    await setInputValue(
      container.querySelector("#platform-provider-setup-api-key") as HTMLInputElement,
      "sk-valid-123456",
    );
    await click("Next");
    expect(container.textContent).toContain("Test the key and fetch models before continuing.");
    await click("Test & fetch models");
    await waitFor(
      () => container.textContent?.includes("Connection test passed — 2 models in 23 ms.") ?? false,
    );
    await click("Next");
    await click("Next");
    expect(container.textContent).toContain("Select or add at least one model.");
    expect(
      calls.some(
        (call) =>
          call.method === "POST" &&
          (call.url.endsWith("/api/platform/llm/provider-setups") ||
            call.url.endsWith("/api/platform/llm/providers") ||
            call.url.endsWith("/api/platform/llm/credentials")),
      ),
    ).toBe(false);
  });

  it("invalidates a preview when the key changes and surfaces a preview failure", async () => {
    let rejectPreview: StubResponse | undefined;
    await renderPlatform({ loaded: { providers: [], credentials: [], models: [] } }, (call) => {
      if (
        call.method === "POST" &&
        call.url.endsWith("/api/platform/llm/provider-setups:preview") &&
        rejectPreview
      ) {
        return rejectPreview;
      }
      return undefined;
    });
    await click("Add platform provider");
    await setInputValue(
      container.querySelector("#platform-provider-setup-name") as HTMLInputElement,
      "Preview provider",
    );
    await setInputValue(
      container.querySelector("#platform-provider-setup-baseurl") as HTMLInputElement,
      "https://api.preview.example/v1",
    );
    await click("Next");
    await setInputValue(
      container.querySelector("#platform-provider-setup-label") as HTMLInputElement,
      "Preview key",
    );
    await setInputValue(
      container.querySelector("#platform-provider-setup-api-key") as HTMLInputElement,
      "sk-preview-123456",
    );
    rejectPreview = fail(401, "LLM_CREDENTIAL_REJECTED", "bad key");
    await click("Test & fetch models");
    await waitFor(
      () => container.textContent?.includes("LLM_CREDENTIAL_REJECTED: bad key") ?? false,
    );
    expect(container.querySelector("#platform-provider-setup-api-key")).not.toBeNull();
    rejectPreview = undefined;
    await click("Test & fetch models");
    await waitFor(
      () => container.textContent?.includes("Connection test passed — 2 models in 23 ms.") ?? false,
    );
    await click("Next");
    const selectAll = [...container.querySelectorAll("label")].find(
      (label) => label.textContent?.trim() === "Select all",
    );
    await act(async () => {
      (selectAll?.querySelector("input") as HTMLInputElement | null)?.click();
    });
    await settle();
    await click("Back");
    await setInputValue(
      container.querySelector("#platform-provider-setup-api-key") as HTMLInputElement,
      "sk-changed-123456",
    );
    await click("Next");
    expect(container.textContent).toContain("Test the key and fetch models before continuing.");
    await click("Test & fetch models");
    await waitFor(
      () => container.textContent?.includes("Connection test passed — 2 models in 23 ms.") ?? false,
    );
    await click("Next");
    await click("Next");
    expect(container.textContent).toContain("Select or add at least one model.");
  });

  it("keeps the selected organization across Refresh and resets the usage filter with the reload", async () => {
    const calls = await renderPlatform();
    const orgSelect = container.querySelector("#platform-llm-org") as HTMLSelectElement;
    expect(orgSelect.value).toBe("org-1");

    await setSelectValue(orgSelect, "org-2");
    await waitFor(() => orgSelect.value === "org-2");
    await waitFor(() => calls.some((call) => call.url.includes("/platform/llm/orgs/org-2/policy")));

    // Pick a credential filter on the usage view.
    const usageSelect = container.querySelector(
      "#platform-llm-usage-credential",
    ) as HTMLSelectElement;
    await setSelectValue(usageSelect, "cred-plat-SECRET");
    await waitFor(() =>
      calls.some(
        (call) =>
          call.url.includes("/platform/llm/usage") &&
          call.url.includes("credentialId=cred-plat-SECRET"),
      ),
    );

    calls.length = 0;
    await click("Refresh");
    // Refresh requests the org the select shows (org-2), not the first org.
    await waitFor(() => calls.some((call) => call.url.includes("/platform/llm/orgs/org-2/policy")));
    expect(calls.some((call) => call.url.includes("/platform/llm/orgs/org-1/policy"))).toBe(false);
    // The reloaded org usage has no credential filter, so the filter select resets.
    await waitFor(() => orgSelect.value === "org-2");
    const usageAfter = container.querySelector(
      "#platform-llm-usage-credential",
    ) as HTMLSelectElement;
    expect(usageAfter.value).toBe("");
  });

  it("hides edit/governance/rotate/test/refresh for revoked keys and offers Enable only for disabled keys", async () => {
    await renderPlatform({
      loaded: {
        credentials: [
          PLATFORM_CREDENTIAL,
          PLATFORM_CREDENTIAL_DISABLED,
          PLATFORM_CREDENTIAL_REVOKED,
        ],
      },
    });
    const cardFor = (label: string) =>
      Array.from(container.querySelectorAll("li")).find(
        (item) => item.textContent?.includes(label) && item.textContent?.includes("••••"),
      ) as HTMLLIElement | undefined;
    const buttonLabels = (card: HTMLLIElement | undefined) =>
      Array.from(card?.querySelectorAll("button") ?? []).map((b) => b.textContent?.trim());
    const active = buttonLabels(cardFor("Platform key"));
    expect(active).toEqual(
      expect.arrayContaining([
        "Test",
        "Refresh models",
        "Disable",
        "Set default",
        "Edit",
        "Governance",
        "Rotate",
        "Revoke",
      ]),
    );
    expect(active).not.toContain("Enable");
    const disabled = buttonLabels(cardFor("Platform standby"));
    expect(disabled).toEqual(
      expect.arrayContaining([
        "Test",
        "Refresh models",
        "Enable",
        "Set default",
        "Edit",
        "Governance",
        "Rotate",
        "Revoke",
      ]),
    );
    expect(disabled).not.toContain("Disable");
    const revoked = buttonLabels(cardFor("Platform old"));
    expect(revoked).toEqual([]);
    const text = container.textContent ?? "";
    expect(text).toContain("Platform old");
    expect(text).toContain("Revoked");
  });

  it("saves the platform policy with the expected PUT body and reloads the selected org", async () => {
    const calls = await renderPlatform();
    calls.length = 0;
    await click("Save platform policy");
    const put = calls.find(
      (call) => call.method === "PUT" && call.url.endsWith("/api/platform/llm/policy"),
    );
    expect(put?.body).toMatchObject({
      defaultModel: { providerId: "prov-plat", modelId: "gpt-a" },
      defaultCredentialId: "cred-plat-SECRET",
      allowedModels: [{ providerId: "prov-plat", modelId: "gpt-a" }],
      hardCaps: { monthlyTokens: 100_000 },
    });
    await waitFor(() =>
      calls.some((call) => call.url.includes("/platform/llm/orgs/org-1/effective-policy")),
    );
    await waitFor(() => container.textContent?.includes("Platform policy saved.") ?? false);
  });

  it("saves an org override with raw userLimits and deletes it after confirmation", async () => {
    const calls = await renderPlatform(
      {
        org: { orgId: "org-1", policy: PLATFORM_ORG_POLICY, effective: EFFECTIVE, loadedAt: 1 },
      },
      (call) =>
        call.method === "GET" && call.url.includes("/platform/llm/orgs/org-1/policy")
          ? ok({ policy: PLATFORM_ORG_POLICY })
          : undefined,
    );
    vi.stubGlobal(
      "confirm",
      vi.fn(() => true),
    );

    await setInputValue(
      container.querySelector("#platform-org-user-limits") as HTMLTextAreaElement,
      '{"user-1":{"monthlyTokens":5000}}',
    );
    await click("Save override");
    const put = calls.find(
      (call) => call.method === "PUT" && call.url.endsWith("/platform/llm/orgs/org-1/policy"),
    );
    const putBody = put?.body as Record<string, unknown> | undefined;
    expect(putBody?.userLimits).toEqual({
      "user-1": { monthlyTokens: 5000 },
    });
    expect(putBody?.enabled).toBe(true);
    expect(putBody?.reason).toBe("Pilot");
    await waitFor(() => container.textContent?.includes("Organization override saved.") ?? false);

    await click("Delete override");
    const del = calls.find(
      (call) => call.method === "DELETE" && call.url.endsWith("/platform/llm/orgs/org-1/policy"),
    );
    expect(del).toBeDefined();
    await waitFor(() => container.textContent?.includes("Organization override removed.") ?? false);
  });

  it("passes an invalid nested userLimits through and renders the server 400 with its code", async () => {
    const calls = await renderPlatform(undefined, (call) => {
      if (call.method === "PUT" && call.url.includes("/platform/llm/orgs/org-1/policy")) {
        return fail(400, "VALIDATION_ERROR", "Invalid org override");
      }
      return undefined;
    });
    await setInputValue(
      container.querySelector("#platform-org-user-limits") as HTMLTextAreaElement,
      '{"user-1":{"monthlyTokens":"5000"}}',
    );
    await click("Save override");
    const put = calls.find(
      (call) => call.method === "PUT" && call.url.endsWith("/platform/llm/orgs/org-1/policy"),
    );
    const putBody = put?.body as Record<string, unknown> | undefined;
    expect(putBody?.userLimits).toEqual({
      "user-1": { monthlyTokens: "5000" },
    });
    await waitFor(
      () => container.textContent?.includes("VALIDATION_ERROR: Invalid org override") ?? false,
    );
  });

  it("adds a platform key from the provider card wizard at the key step and surfaces a server 400", async () => {
    let rejectCreate: StubResponse | undefined;
    const providerTwo = { ...PLATFORM_PROVIDER, id: "prov-plat-two", name: "OpenAI Two" };
    const otherProviderModel = {
      ...PLATFORM_MODEL,
      id: "model-other-provider",
      providerId: "prov-plat-two",
      modelId: "gpt-other",
      displayName: "Other Provider Model",
    };
    const calls = await renderPlatform(
      {
        loaded: {
          providers: [PLATFORM_PROVIDER, providerTwo],
          models: [PLATFORM_MODEL, PLATFORM_MODEL_EXTRA, otherProviderModel],
        },
      },
      (call) => {
        if (
          call.method === "POST" &&
          call.url.endsWith("/api/platform/llm/credential-setups") &&
          rejectCreate
        ) {
          return rejectCreate;
        }
        return undefined;
      },
    );
    await click("Add key", 0);
    // Existing provider: the provider step is skipped and the provider is fixed.
    expect(container.querySelector("#platform-provider-setup-name")).toBeNull();
    expect(container.querySelector("#platform-provider-setup-api-key")).not.toBeNull();
    expect(container.textContent).toContain("Provider: OpenAI");
    await setInputValue(
      container.querySelector("#platform-provider-setup-label") as HTMLInputElement,
      "Key two",
    );
    await setInputValue(
      container.querySelector("#platform-provider-setup-api-key") as HTMLInputElement,
      "sk-platform-123456",
    );
    calls.length = 0;
    await click("Test & fetch models");
    await waitFor(
      () => container.textContent?.includes("Connection test passed — 2 models in 23 ms.") ?? false,
    );
    const previewCall = calls.find(
      (call) =>
        call.method === "POST" && call.url.endsWith("/api/platform/llm/provider-setups:preview"),
    );
    expect(previewCall?.body).toEqual({
      providerId: "prov-plat",
      apiKey: "sk-platform-123456",
    });
    await click("Next");
    const wizardPicker = container.querySelector("[data-model-picker]") as HTMLElement;
    const pickerTexts = [...wizardPicker.querySelectorAll("label")].map(
      (label) => label.textContent ?? "",
    );
    expect(pickerTexts.some((text) => text.includes("GPT A"))).toBe(true);
    expect(pickerTexts.some((text) => text.includes("GPT B"))).toBe(true);
    // Provider scoping: another provider's available catalogue row is never offered.
    expect(pickerTexts.some((text) => text.includes("Other Provider Model"))).toBe(false);
    const gptARow = [...wizardPicker.querySelectorAll("label")].find((label) =>
      label.textContent?.includes("GPT A"),
    );
    await act(async () => {
      (gptARow?.querySelector("input") as HTMLInputElement | null)?.click();
    });
    await settle();
    await click("Next");
    const defaultSelect = container.querySelector(
      "#platform-provider-setup-default-model",
    ) as HTMLSelectElement;
    const defaultOptionTexts = [...defaultSelect.options].map((option) => option.textContent ?? "");
    expect(defaultOptionTexts.some((text) => text.includes("GPT A"))).toBe(true);
    expect(defaultOptionTexts.some((text) => text.includes("GPT B"))).toBe(true);
    expect(defaultOptionTexts.some((text) => text.includes("Other Provider Model"))).toBe(false);
    const gptAOption = [...defaultSelect.options].find((option) =>
      option.textContent?.includes("GPT A"),
    );
    await setSelectValue(defaultSelect, gptAOption?.value ?? "");
    calls.length = 0;
    await click("Save key");
    const post = calls.find(
      (call) => call.method === "POST" && call.url.endsWith("/api/platform/llm/credential-setups"),
    );
    expect(post?.body).toEqual({
      providerId: "prov-plat",
      credential: {
        label: "Key two",
        apiKey: "sk-platform-123456",
        trial: false,
        defaultModel: { modelId: "gpt-a" },
        modelAllowlist: null,
      },
      models: [{ modelId: "gpt-a", displayName: "GPT A", source: "manual" }],
      verification: "required",
    });
    expect(
      calls.some(
        (call) =>
          call.method === "POST" &&
          (call.url.endsWith("/api/platform/llm/provider-setups") ||
            call.url.endsWith("/api/platform/llm/credentials") ||
            call.url.endsWith("/api/platform/llm/providers") ||
            call.url.endsWith("/api/platform/llm/models")),
      ),
    ).toBe(false);
    await waitFor(() => container.textContent?.includes("Platform API key created.") ?? false);
    await waitFor(() =>
      calls.some((call) => call.url.includes("/platform/llm/orgs/org-1/effective-policy")),
    );

    // The same wizard surfaces a typed server 400 and leaves the draft on screen.
    rejectCreate = fail(400, "VALIDATION_ERROR", "Invalid platform credential");
    await click("Add key", 0);
    await setInputValue(
      container.querySelector("#platform-provider-setup-label") as HTMLInputElement,
      "Key three",
    );
    await setInputValue(
      container.querySelector("#platform-provider-setup-api-key") as HTMLInputElement,
      "sk-platform-654321",
    );
    await click("Test & fetch models");
    await waitFor(
      () => container.textContent?.includes("Connection test passed — 2 models in 23 ms.") ?? false,
    );
    await click("Next");
    const secondPicker = container.querySelector("[data-model-picker]") as HTMLElement;
    const secondGptA = [...secondPicker.querySelectorAll("label")].find((label) =>
      label.textContent?.includes("GPT A"),
    );
    await act(async () => {
      (secondGptA?.querySelector("input") as HTMLInputElement | null)?.click();
    });
    await settle();
    await click("Next");
    const secondDefault = container.querySelector(
      "#platform-provider-setup-default-model",
    ) as HTMLSelectElement;
    const secondOption = [...secondDefault.options].find((option) =>
      option.textContent?.includes("GPT A"),
    );
    await setSelectValue(secondDefault, secondOption?.value ?? "");
    await click("Save key");
    await waitFor(
      () =>
        container.textContent?.includes("VALIDATION_ERROR: Invalid platform credential") ?? false,
    );
    // The wizard stays open on the defaults step so the draft can be retried.
    expect(container.querySelector("#platform-provider-setup-default-model")).not.toBeNull();
  });

  it("lets a new provider with an empty preview add manual models and save", async () => {
    const calls = await renderPlatform(
      { loaded: { providers: [], credentials: [], models: [] } },
      (call) => {
        if (
          call.method === "POST" &&
          call.url.endsWith("/api/platform/llm/provider-setups:preview")
        ) {
          return ok({
            ok: true,
            credentialVerified: true,
            verificationMethod: "models-endpoint",
            baseUrl: "https://api.manual.example/v1",
            latencyMs: 15,
            models: [],
          });
        }
        return undefined;
      },
    );
    await click("Add platform provider");
    await setInputValue(
      container.querySelector("#platform-provider-setup-name") as HTMLInputElement,
      "Manual Provider",
    );
    await setInputValue(
      container.querySelector("#platform-provider-setup-baseurl") as HTMLInputElement,
      "https://api.manual.example/v1",
    );
    await click("Next");
    await setInputValue(
      container.querySelector("#platform-provider-setup-label") as HTMLInputElement,
      "Manual key",
    );
    await setInputValue(
      container.querySelector("#platform-provider-setup-api-key") as HTMLInputElement,
      "sk-manual-123456",
    );
    await click("Test & fetch models");
    await waitFor(
      () => container.textContent?.includes("Connection test passed — 0 models in 15 ms.") ?? false,
    );
    await click("Next");
    expect(container.textContent).toContain(
      "No models were returned. Add manual models below, or go back and test the key again.",
    );
    expect(container.querySelector("#platform-provider-setup-manual-model-id")).not.toBeNull();
    await click("Next");
    expect(container.textContent).toContain("Select or add at least one model.");
    expect(
      calls.some(
        (call) => call.method === "POST" && call.url.endsWith("/api/platform/llm/provider-setups"),
      ),
    ).toBe(false);
    const manualId = container.querySelector(
      "#platform-provider-setup-manual-model-id",
    ) as HTMLInputElement;
    await setInputValue(manualId, "local-model");
    await setInputValue(
      container.querySelector("#platform-provider-setup-manual-display") as HTMLInputElement,
      "Local Model",
    );
    const manualSection = manualId.closest("div.space-y-2") as HTMLElement;
    const addManual = [...manualSection.querySelectorAll("button")].find(
      (candidate) => candidate.textContent?.trim() === "Add manual model",
    ) as HTMLButtonElement | undefined;
    await act(async () => {
      addManual?.click();
      await Promise.resolve();
    });
    await settle();
    await click("Next");
    const defaultSelect = container.querySelector(
      "#platform-provider-setup-default-model",
    ) as HTMLSelectElement;
    const localOption = [...defaultSelect.options].find((option) =>
      option.textContent?.includes("Local Model"),
    );
    expect(localOption).toBeDefined();
    await setSelectValue(defaultSelect, localOption?.value ?? "");
    calls.length = 0;
    await click("Save provider");
    const setupCall = calls.find(
      (call) => call.method === "POST" && call.url.endsWith("/api/platform/llm/provider-setups"),
    );
    expect(setupCall?.body).toEqual({
      provider: {
        name: "Manual Provider",
        kind: "openai_compatible",
        baseUrl: "https://api.manual.example/v1",
      },
      credential: {
        label: "Manual key",
        apiKey: "sk-manual-123456",
        trial: false,
        defaultModel: { modelId: "local-model" },
        modelAllowlist: null,
      },
      models: [{ modelId: "local-model", displayName: "Local Model", source: "manual" }],
      verification: "required",
    });
    await waitFor(() => container.textContent?.includes("Platform provider added.") ?? false);
  });

  it("offers an explicit unverified manual path after a preview failure and saves with verification skip", async () => {
    const calls = await renderPlatform(
      { loaded: { providers: [], credentials: [], models: [] } },
      (call) => {
        if (
          call.method === "POST" &&
          call.url.endsWith("/api/platform/llm/provider-setups:preview")
        ) {
          return fail(401, "LLM_CREDENTIAL_REJECTED", "invalid key");
        }
        return undefined;
      },
    );
    await click("Add platform provider");
    await setInputValue(
      container.querySelector("#platform-provider-setup-name") as HTMLInputElement,
      "Offline Provider",
    );
    await setInputValue(
      container.querySelector("#platform-provider-setup-baseurl") as HTMLInputElement,
      "https://api.offline.example/v1",
    );
    await click("Next");
    await setInputValue(
      container.querySelector("#platform-provider-setup-label") as HTMLInputElement,
      "Offline key",
    );
    await setInputValue(
      container.querySelector("#platform-provider-setup-api-key") as HTMLInputElement,
      "sk-offline-123456",
    );
    expect(container.textContent).not.toContain("Continue with manual models (key not verified)");
    await click("Test & fetch models");
    await waitFor(
      () => container.textContent?.includes("LLM_CREDENTIAL_REJECTED: invalid key") ?? false,
    );
    expect(container.textContent).toContain("Continue with manual models (key not verified)");
    await click("Continue with manual models (key not verified)");
    expect(container.textContent).toContain(
      "Verification is skipped. The key will be saved unverified; test it or refresh models later to verify it.",
    );
    const manualId = container.querySelector(
      "#platform-provider-setup-manual-model-id",
    ) as HTMLInputElement;
    expect(manualId).not.toBeNull();
    const wizard = manualId.closest("div.space-y-3.rounded-md.border") as HTMLElement;
    expect(wizard.querySelector("[data-model-picker]")).toBeNull();
    await click("Next");
    expect(container.textContent).toContain("Select or add at least one model.");
    await setInputValue(manualId, "offline-model");
    await setInputValue(
      container.querySelector("#platform-provider-setup-manual-display") as HTMLInputElement,
      "Offline Model",
    );
    const manualSection = manualId.closest("div.space-y-2") as HTMLElement;
    const addManual = [...manualSection.querySelectorAll("button")].find(
      (candidate) => candidate.textContent?.trim() === "Add manual model",
    ) as HTMLButtonElement | undefined;
    await act(async () => {
      addManual?.click();
      await Promise.resolve();
    });
    await settle();
    await click("Next");
    const defaultSelect = container.querySelector(
      "#platform-provider-setup-default-model",
    ) as HTMLSelectElement;
    const offlineOption = [...defaultSelect.options].find((option) =>
      option.textContent?.includes("Offline Model"),
    );
    expect(offlineOption).toBeDefined();
    await setSelectValue(defaultSelect, offlineOption?.value ?? "");
    calls.length = 0;
    await click("Save provider");
    const setupCall = calls.find(
      (call) => call.method === "POST" && call.url.endsWith("/api/platform/llm/provider-setups"),
    );
    expect(setupCall?.body).toEqual({
      provider: {
        name: "Offline Provider",
        kind: "openai_compatible",
        baseUrl: "https://api.offline.example/v1",
      },
      credential: {
        label: "Offline key",
        apiKey: "sk-offline-123456",
        trial: false,
        defaultModel: { modelId: "offline-model" },
        modelAllowlist: null,
      },
      models: [{ modelId: "offline-model", displayName: "Offline Model", source: "manual" }],
      verification: "skip",
    });
    expect(
      calls.some(
        (call) => call.method === "POST" && call.url.endsWith("/api/platform/llm/credentials"),
      ),
    ).toBe(false);
    await waitFor(() => container.textContent?.includes("Platform provider added.") ?? false);
  });

  it("keeps the unverified manual path across Back and closes cleanly on Cancel", async () => {
    const calls = await renderPlatform(
      { loaded: { providers: [], credentials: [], models: [] } },
      (call) => {
        if (
          call.method === "POST" &&
          call.url.endsWith("/api/platform/llm/provider-setups:preview")
        ) {
          return fail(401, "LLM_CREDENTIAL_REJECTED", "invalid key");
        }
        return undefined;
      },
    );
    await click("Add platform provider");
    await setInputValue(
      container.querySelector("#platform-provider-setup-name") as HTMLInputElement,
      "Offline Provider",
    );
    await setInputValue(
      container.querySelector("#platform-provider-setup-baseurl") as HTMLInputElement,
      "https://api.offline.example/v1",
    );
    await click("Next");
    await setInputValue(
      container.querySelector("#platform-provider-setup-label") as HTMLInputElement,
      "Offline key",
    );
    await setInputValue(
      container.querySelector("#platform-provider-setup-api-key") as HTMLInputElement,
      "sk-offline-123456",
    );
    await click("Test & fetch models");
    await waitFor(
      () => container.textContent?.includes("LLM_CREDENTIAL_REJECTED: invalid key") ?? false,
    );
    await click("Continue with manual models (key not verified)");
    expect(container.querySelector("#platform-provider-setup-manual-model-id")).not.toBeNull();
    await click("Back");
    expect(container.querySelector("#platform-provider-setup-api-key")).not.toBeNull();
    expect(container.textContent).toContain(
      "Verification is skipped. The key will be saved unverified; test it or refresh models later to verify it.",
    );
    await click("Next");
    expect(container.querySelector("#platform-provider-setup-manual-model-id")).not.toBeNull();
    calls.length = 0;
    await click("Cancel");
    expect(container.querySelector("#platform-provider-setup-name")).toBeNull();
    expect(calls.filter((call) => call.method !== "GET")).toEqual([]);
  });

  it("adds a key with manual models and verification skip after a preview failure", async () => {
    const calls = await renderPlatform(undefined, (call) => {
      if (
        call.method === "POST" &&
        call.url.endsWith("/api/platform/llm/provider-setups:preview")
      ) {
        return fail(401, "LLM_CREDENTIAL_REJECTED", "invalid key");
      }
      return undefined;
    });
    await click("Add key", 0);
    await setInputValue(
      container.querySelector("#platform-provider-setup-label") as HTMLInputElement,
      "Unverified key",
    );
    await setInputValue(
      container.querySelector("#platform-provider-setup-api-key") as HTMLInputElement,
      "sk-unverified-123456",
    );
    await click("Test & fetch models");
    await waitFor(
      () => container.textContent?.includes("LLM_CREDENTIAL_REJECTED: invalid key") ?? false,
    );
    expect(container.textContent).toContain("Continue with manual models (key not verified)");
    await click("Continue with manual models (key not verified)");
    expect(container.textContent).toContain(
      "Verification is skipped. The key will be saved unverified; test it or refresh models later to verify it.",
    );
    const manualId = container.querySelector(
      "#platform-provider-setup-manual-model-id",
    ) as HTMLInputElement;
    const wizard = manualId.closest("div.space-y-3.rounded-md.border") as HTMLElement;
    expect(wizard.querySelector("[data-model-picker]")).toBeNull();
    await setInputValue(manualId, "offline-key-model");
    await setInputValue(
      container.querySelector("#platform-provider-setup-manual-display") as HTMLInputElement,
      "Offline Key Model",
    );
    const manualSection = manualId.closest("div.space-y-2") as HTMLElement;
    const addManual = [...manualSection.querySelectorAll("button")].find(
      (candidate) => candidate.textContent?.trim() === "Add manual model",
    ) as HTMLButtonElement | undefined;
    await act(async () => {
      addManual?.click();
      await Promise.resolve();
    });
    await settle();
    await click("Next");
    const defaultSelect = container.querySelector(
      "#platform-provider-setup-default-model",
    ) as HTMLSelectElement;
    const offlineOption = [...defaultSelect.options].find((option) =>
      option.textContent?.includes("Offline Key Model"),
    );
    expect(offlineOption).toBeDefined();
    await setSelectValue(defaultSelect, offlineOption?.value ?? "");
    calls.length = 0;
    await click("Save key");
    const setupCall = calls.find(
      (call) => call.method === "POST" && call.url.endsWith("/api/platform/llm/credential-setups"),
    );
    expect(setupCall?.body).toEqual({
      providerId: "prov-plat",
      credential: {
        label: "Unverified key",
        apiKey: "sk-unverified-123456",
        trial: false,
        defaultModel: { modelId: "offline-key-model" },
        modelAllowlist: null,
      },
      models: [
        { modelId: "offline-key-model", displayName: "Offline Key Model", source: "manual" },
      ],
      verification: "skip",
    });
    expect(
      calls.some(
        (call) => call.method === "POST" && call.url.endsWith("/api/platform/llm/credentials"),
      ),
    ).toBe(false);
    await waitFor(() => container.textContent?.includes("Platform API key created.") ?? false);
  });

  it("rejects a manual model id that matches a selected fetched model", async () => {
    await renderPlatform({ loaded: { providers: [], credentials: [], models: [] } });
    await click("Add platform provider");
    await setInputValue(
      container.querySelector("#platform-provider-setup-name") as HTMLInputElement,
      "Duplicate Provider",
    );
    await setInputValue(
      container.querySelector("#platform-provider-setup-baseurl") as HTMLInputElement,
      "https://api.duplicate.example/v1",
    );
    await click("Next");
    await setInputValue(
      container.querySelector("#platform-provider-setup-label") as HTMLInputElement,
      "Duplicate key",
    );
    await setInputValue(
      container.querySelector("#platform-provider-setup-api-key") as HTMLInputElement,
      "sk-duplicate-123456",
    );
    await click("Test & fetch models");
    await waitFor(
      () => container.textContent?.includes("Connection test passed — 2 models in 23 ms.") ?? false,
    );
    await click("Next");
    const wizardPicker = container.querySelector("[data-model-picker]") as HTMLElement;
    const gptNewRow = [...wizardPicker.querySelectorAll("label")].find((label) =>
      label.textContent?.includes("GPT New"),
    );
    await act(async () => {
      (gptNewRow?.querySelector("input") as HTMLInputElement | null)?.click();
    });
    await settle();
    const manualId = container.querySelector(
      "#platform-provider-setup-manual-model-id",
    ) as HTMLInputElement;
    await setInputValue(manualId, "gpt-new");
    const manualSection = manualId.closest("div.space-y-2") as HTMLElement;
    const addManual = [...manualSection.querySelectorAll("button")].find(
      (candidate) => candidate.textContent?.trim() === "Add manual model",
    ) as HTMLButtonElement | undefined;
    await act(async () => {
      addManual?.click();
      await Promise.resolve();
    });
    await settle();
    expect(container.textContent).toContain(
      "That model is already selected. Use a unique model ID.",
    );
    expect(manualSection.querySelectorAll("li")).toHaveLength(0);
  });

  it("rejects a manual model id that exists in the provider catalogue, including a disabled row", async () => {
    await renderPlatform({
      loaded: { models: [{ ...PLATFORM_MODEL, available: false }] },
    });
    await click("Add key", 0);
    await setInputValue(
      container.querySelector("#platform-provider-setup-label") as HTMLInputElement,
      "Existing key",
    );
    await setInputValue(
      container.querySelector("#platform-provider-setup-api-key") as HTMLInputElement,
      "sk-existing-123456",
    );
    await click("Test & fetch models");
    await waitFor(
      () => container.textContent?.includes("Connection test passed — 2 models in 23 ms.") ?? false,
    );
    await click("Next");
    const manualId = container.querySelector(
      "#platform-provider-setup-manual-model-id",
    ) as HTMLInputElement;
    await setInputValue(manualId, "gpt-a");
    const manualSection = manualId.closest("div.space-y-2") as HTMLElement;
    const addManual = [...manualSection.querySelectorAll("button")].find(
      (candidate) => candidate.textContent?.trim() === "Add manual model",
    ) as HTMLButtonElement | undefined;
    await act(async () => {
      addManual?.click();
      await Promise.resolve();
    });
    await settle();
    expect(container.textContent).toContain(
      "This provider already has that model ID. Enable the existing catalogue row or use a different model ID.",
    );
    expect(manualSection.querySelectorAll("li")).toHaveLength(0);
  });

  it("prunes default and allowlist when a manual model is removed", async () => {
    await renderPlatform({ loaded: { providers: [], credentials: [], models: [] } });
    await click("Add platform provider");
    await setInputValue(
      container.querySelector("#platform-provider-setup-name") as HTMLInputElement,
      "Prune Provider",
    );
    await setInputValue(
      container.querySelector("#platform-provider-setup-baseurl") as HTMLInputElement,
      "https://api.prune.example/v1",
    );
    await click("Next");
    await setInputValue(
      container.querySelector("#platform-provider-setup-label") as HTMLInputElement,
      "Prune key",
    );
    await setInputValue(
      container.querySelector("#platform-provider-setup-api-key") as HTMLInputElement,
      "sk-prune-123456",
    );
    await click("Test & fetch models");
    await waitFor(
      () => container.textContent?.includes("Connection test passed — 2 models in 23 ms.") ?? false,
    );
    await click("Next");
    const wizardPicker = container.querySelector("[data-model-picker]") as HTMLElement;
    const gptARow = [...wizardPicker.querySelectorAll("label")].find((label) =>
      label.textContent?.includes("GPT A"),
    );
    await act(async () => {
      (gptARow?.querySelector("input") as HTMLInputElement | null)?.click();
    });
    await settle();
    const manualId = container.querySelector(
      "#platform-provider-setup-manual-model-id",
    ) as HTMLInputElement;
    await setInputValue(manualId, "local-model");
    await setInputValue(
      container.querySelector("#platform-provider-setup-manual-display") as HTMLInputElement,
      "Local Model",
    );
    const manualSection = manualId.closest("div.space-y-2") as HTMLElement;
    const addManual = [...manualSection.querySelectorAll("button")].find(
      (candidate) => candidate.textContent?.trim() === "Add manual model",
    ) as HTMLButtonElement | undefined;
    await act(async () => {
      addManual?.click();
      await Promise.resolve();
    });
    await settle();
    await click("Next");
    const defaultSelect = container.querySelector(
      "#platform-provider-setup-default-model",
    ) as HTMLSelectElement;
    const localOption = [...defaultSelect.options].find((option) =>
      option.textContent?.includes("Local Model"),
    );
    await setSelectValue(defaultSelect, localOption?.value ?? "");
    const restrict = container.querySelector(
      "#platform-provider-setup-restrict",
    ) as HTMLInputElement;
    await act(async () => {
      restrict.click();
    });
    await settle();
    const allowlistPicker = container.querySelector("[data-model-picker]") as HTMLElement;
    const allowLocalRow = [...allowlistPicker.querySelectorAll("label")].find((label) =>
      label.textContent?.includes("Local Model"),
    );
    await act(async () => {
      (allowLocalRow?.querySelector("input") as HTMLInputElement | null)?.click();
    });
    await settle();
    await click("Back");
    const manualSectionAfter = (
      container.querySelector("#platform-provider-setup-manual-model-id") as HTMLElement
    ).closest("div.space-y-2") as HTMLElement;
    const removeButton = [...manualSectionAfter.querySelectorAll("button")].find(
      (candidate) => candidate.textContent?.trim() === "Remove",
    ) as HTMLButtonElement | undefined;
    await act(async () => {
      removeButton?.click();
      await Promise.resolve();
    });
    await settle();
    await click("Next");
    const defaultSelectAfter = container.querySelector(
      "#platform-provider-setup-default-model",
    ) as HTMLSelectElement;
    expect(defaultSelectAfter.value).toBe("");
    const optionTextsAfter = [...defaultSelectAfter.options].map(
      (option) => option.textContent ?? "",
    );
    expect(optionTextsAfter.some((text) => text.includes("Local Model"))).toBe(false);
    const allowlistPickerAfter = container.querySelector("[data-model-picker]") as HTMLElement;
    expect(allowlistPickerAfter.textContent).not.toContain("Local Model");
    expect(allowlistPickerAfter.textContent).toContain("0 selected");
  });

  it("imports preview-fetched and manual models when adding a key to an existing provider", async () => {
    const calls = await renderPlatform(undefined, (call) => {
      if (
        call.method === "POST" &&
        call.url.endsWith("/api/platform/llm/provider-setups:preview")
      ) {
        return ok({
          ok: true,
          credentialVerified: true,
          verificationMethod: "models-endpoint",
          baseUrl: "https://api.openai.com/v1",
          latencyMs: 19,
          models: [
            { modelId: "gpt-a", displayName: "GPT A" },
            { modelId: "gpt-new", displayName: "New Fetched" },
          ],
        });
      }
      return undefined;
    });
    await click("Add key", 0);
    await setInputValue(
      container.querySelector("#platform-provider-setup-label") as HTMLInputElement,
      "Imported key",
    );
    await setInputValue(
      container.querySelector("#platform-provider-setup-api-key") as HTMLInputElement,
      "sk-platform-123456",
    );
    await click("Test & fetch models");
    await waitFor(
      () => container.textContent?.includes("Connection test passed — 2 models in 19 ms.") ?? false,
    );
    await click("Next");
    const wizardPicker = container.querySelector("[data-model-picker]") as HTMLElement;
    const pickerTexts = [...wizardPicker.querySelectorAll("label")].map(
      (label) => label.textContent ?? "",
    );
    expect(pickerTexts.some((text) => text.includes("GPT B"))).toBe(true);
    expect(pickerTexts.some((text) => text.includes("New Fetched"))).toBe(true);
    const newFetchedRow = [...wizardPicker.querySelectorAll("label")].find((label) =>
      label.textContent?.includes("New Fetched"),
    );
    await act(async () => {
      (newFetchedRow?.querySelector("input") as HTMLInputElement | null)?.click();
    });
    await settle();
    const manualId = container.querySelector(
      "#platform-provider-setup-manual-model-id",
    ) as HTMLInputElement;
    await setInputValue(manualId, "local-key-model");
    await setInputValue(
      container.querySelector("#platform-provider-setup-manual-display") as HTMLInputElement,
      "Local Key Model",
    );
    const manualSection = manualId.closest("div.space-y-2") as HTMLElement;
    const addManual = [...manualSection.querySelectorAll("button")].find(
      (candidate) => candidate.textContent?.trim() === "Add manual model",
    ) as HTMLButtonElement | undefined;
    await act(async () => {
      addManual?.click();
      await Promise.resolve();
    });
    await settle();
    await click("Next");
    const defaultSelect = container.querySelector(
      "#platform-provider-setup-default-model",
    ) as HTMLSelectElement;
    const defaultTexts = [...defaultSelect.options].map((option) => option.textContent ?? "");
    expect(defaultTexts.some((text) => text.includes("GPT A"))).toBe(true);
    expect(defaultTexts.some((text) => text.includes("New Fetched"))).toBe(true);
    expect(defaultTexts.some((text) => text.includes("Local Key Model"))).toBe(true);
    const newFetchedOption = [...defaultSelect.options].find((option) =>
      option.textContent?.includes("New Fetched"),
    );
    await setSelectValue(defaultSelect, newFetchedOption?.value ?? "");
    calls.length = 0;
    await click("Save key");
    const setupCall = calls.find(
      (call) => call.method === "POST" && call.url.endsWith("/api/platform/llm/credential-setups"),
    );
    expect(setupCall?.body).toEqual({
      providerId: "prov-plat",
      credential: {
        label: "Imported key",
        apiKey: "sk-platform-123456",
        trial: false,
        defaultModel: { modelId: "gpt-new" },
        modelAllowlist: null,
      },
      models: [
        { modelId: "gpt-new", displayName: "New Fetched", source: "fetched" },
        { modelId: "local-key-model", displayName: "Local Key Model", source: "manual" },
      ],
      verification: "required",
    });
    expect(
      calls.some(
        (call) =>
          call.method === "POST" &&
          (call.url.endsWith("/api/platform/llm/credentials") ||
            call.url.endsWith("/api/platform/llm/provider-setups")),
      ),
    ).toBe(false);
    await waitFor(() => container.textContent?.includes("Platform API key created.") ?? false);
  });

  it("falls back to createCredential when adding a key with no selected models", async () => {
    const calls = await renderPlatform();
    await click("Add key", 0);
    await setInputValue(
      container.querySelector("#platform-provider-setup-label") as HTMLInputElement,
      "Plain key",
    );
    await setInputValue(
      container.querySelector("#platform-provider-setup-api-key") as HTMLInputElement,
      "sk-platform-123456",
    );
    await click("Test & fetch models");
    await waitFor(
      () => container.textContent?.includes("Connection test passed — 2 models in 23 ms.") ?? false,
    );
    await click("Next");
    await click("Next");
    const defaultSelect = container.querySelector(
      "#platform-provider-setup-default-model",
    ) as HTMLSelectElement;
    const gptAOption = [...defaultSelect.options].find((option) =>
      option.textContent?.includes("GPT A"),
    );
    await setSelectValue(defaultSelect, gptAOption?.value ?? "");
    calls.length = 0;
    await click("Save key");
    const post = calls.find(
      (call) => call.method === "POST" && call.url.endsWith("/api/platform/llm/credentials"),
    );
    expect(post?.body).toEqual({
      providerId: "prov-plat",
      label: "Plain key",
      apiKey: "sk-platform-123456",
      funding: "platform",
      trial: false,
      defaultModel: { providerId: "prov-plat", modelId: "gpt-a" },
    });
    expect(calls.some((call) => call.url.endsWith("/api/platform/llm/credential-setups"))).toBe(
      false,
    );
    await waitFor(() => container.textContent?.includes("Platform API key created.") ?? false);
  });

  it("invalidates the preview when the provider name or base URL changes", async () => {
    await renderPlatform({ loaded: { providers: [], credentials: [], models: [] } });
    await click("Add platform provider");
    await setInputValue(
      container.querySelector("#platform-provider-setup-name") as HTMLInputElement,
      "Invariant Provider",
    );
    await setInputValue(
      container.querySelector("#platform-provider-setup-baseurl") as HTMLInputElement,
      "https://api.one.example/v1",
    );
    await click("Next");
    await setInputValue(
      container.querySelector("#platform-provider-setup-label") as HTMLInputElement,
      "Invariant key",
    );
    await setInputValue(
      container.querySelector("#platform-provider-setup-api-key") as HTMLInputElement,
      "sk-invariant-123456",
    );
    await click("Test & fetch models");
    await waitFor(
      () => container.textContent?.includes("Connection test passed — 2 models in 23 ms.") ?? false,
    );
    await click("Next");
    await click("Back");
    await click("Back");
    await setInputValue(
      container.querySelector("#platform-provider-setup-baseurl") as HTMLInputElement,
      "https://api.two.example/v1",
    );
    await click("Next");
    expect(container.textContent).not.toContain("Connection test passed");
    await click("Next");
    expect(container.textContent).toContain("Test the key and fetch models before continuing.");
    await click("Test & fetch models");
    await waitFor(
      () => container.textContent?.includes("Connection test passed — 2 models in 23 ms.") ?? false,
    );
    await click("Next");
    await click("Back");
    await click("Back");
    await setInputValue(
      container.querySelector("#platform-provider-setup-name") as HTMLInputElement,
      "Renamed Provider",
    );
    await click("Next");
    await click("Next");
    expect(container.textContent).toContain("Test the key and fetch models before continuing.");
  });

  it("clears the wizard when Add model or Edit is opened", async () => {
    await renderPlatform();
    await click("Add platform provider");
    expect(container.querySelector("#platform-provider-setup-name")).not.toBeNull();
    await click("Add model");
    expect(container.querySelector("#platform-provider-setup-name")).toBeNull();
    expect(container.querySelector("#platform-model-add-id-prov-plat")).not.toBeNull();
    await click("Add platform provider");
    expect(container.querySelector("#platform-provider-setup-name")).not.toBeNull();
    await click("Edit");
    expect(container.querySelector("#platform-provider-setup-name")).toBeNull();
    expect(container.querySelector("#platform-provider-name")).not.toBeNull();
  });

  it("opens the manual model fallback only from a provider card with the provider fixed", async () => {
    const calls = await renderPlatform();
    expect(container.textContent).not.toContain("Add manual model");
    await click("Add model");
    expect(container.textContent).toContain("Add manual model");
    expect(container.querySelector("#platform-model-add-id-prov-plat")).not.toBeNull();
    await setInputValue(
      container.querySelector("#platform-model-add-id-prov-plat") as HTMLInputElement,
      "manual-one",
    );
    await setInputValue(
      container.querySelector("#platform-model-add-display-prov-plat") as HTMLInputElement,
      "Manual One",
    );
    const form = (
      container.querySelector("#platform-model-add-id-prov-plat") as HTMLElement
    ).closest("form") as HTMLFormElement;
    const submit = form.querySelector('button[type="submit"]') as HTMLButtonElement;
    calls.length = 0;
    await act(async () => {
      submit.click();
      await Promise.resolve();
    });
    await settle();
    const post = calls.find(
      (call) => call.method === "POST" && call.url.endsWith("/api/platform/llm/models"),
    );
    expect(post?.body).toEqual({
      providerId: "prov-plat",
      modelId: "manual-one",
      displayName: "Manual One",
    });
    await waitFor(() => container.textContent?.includes("Platform model added.") ?? false);
    expect(container.querySelector("#platform-model-add-id-prov-plat")).toBeNull();
  });

  it("D-041 platform parity: pickers/defaults exclude unoffered unavailable rows and preserve stored refs", async () => {
    const unavailable = {
      ...PLATFORM_MODEL,
      id: "model-p-unavail",
      modelId: "gpt-unavail",
      displayName: "GPT Unavailable",
      available: false,
    };
    const otherUnavailable = {
      ...PLATFORM_MODEL,
      id: "model-p-other",
      modelId: "gpt-other",
      displayName: "GPT Other Unavailable",
      available: false,
    };
    const providerTwo = { ...PLATFORM_PROVIDER, id: "prov-plat-two", name: "OpenAI Two" };
    const otherProviderAvailable = {
      ...PLATFORM_MODEL,
      id: "model-p-other-available",
      providerId: "prov-plat-two",
      modelId: "gpt-available-other",
      displayName: "Other Provider Model",
      available: true,
    };
    const modelList = [PLATFORM_MODEL, unavailable, otherUnavailable, otherProviderAvailable];
    const storedRef = { providerId: "prov-plat", modelId: "gpt-unavail" };
    const platformCredential = {
      ...PLATFORM_CREDENTIAL,
      defaultModel: storedRef,
      modelAllowlist: [storedRef],
    };
    const calls = await renderPlatform(
      {
        loaded: {
          providers: [PLATFORM_PROVIDER, providerTwo],
          models: modelList,
          credentials: [platformCredential],
          policy: {
            ...PLATFORM_POLICY,
            defaultModel: storedRef,
            allowedModels: [storedRef],
          },
        },
      },
      (call) => {
        if (call.method === "GET" && call.url.includes("/api/platform/llm/models")) {
          return ok({ models: modelList });
        }
        if (call.method === "GET" && call.url.includes("/api/platform/llm/credentials")) {
          return ok({ credentials: [platformCredential] });
        }
        return undefined;
      },
    );
    // Platform policy default + allowlist.
    const policyForm = button("Save platform policy").closest("form") as HTMLFormElement;
    const policyTexts = [...policyForm.querySelectorAll("[data-model-picker] label")].map(
      (label) => label.textContent ?? "",
    );
    expect(policyTexts.some((text) => text.includes("GPT A"))).toBe(true);
    expect(policyTexts.some((text) => text.includes("gpt-unavail"))).toBe(true);
    expect(policyTexts.some((text) => text.includes("gpt-other"))).toBe(false);
    // Platform policy pickers stay cross-provider by design.
    expect(policyTexts.some((text) => text.includes("Other Provider Model"))).toBe(true);
    const policySelect = policyForm.querySelector(
      "#platform-policy-default-model",
    ) as HTMLSelectElement;
    const policyOptions = [...policySelect.options].map((option) => option.textContent ?? "");
    expect(policyOptions.some((text) => text.includes("gpt-unavail"))).toBe(true);
    expect(policyOptions.some((text) => text.includes("gpt-other"))).toBe(false);
    expect(policyOptions.some((text) => text.includes("Other Provider Model"))).toBe(true);
    expect(policySelect.value).toBe(JSON.stringify(["prov-plat", "gpt-unavail"]));
    await click("Save platform policy");
    const policyPut = calls.find(
      (call) => call.method === "PUT" && call.url.endsWith("/api/platform/llm/policy"),
    );
    expect(policyPut?.body).toMatchObject({
      defaultModel: storedRef,
      allowedModels: [storedRef],
    });

    // Platform key edit picker/default.
    const credentialCard = [...container.querySelectorAll("li")].find((item) =>
      item.textContent?.includes("Platform key"),
    ) as HTMLLIElement;
    const edit = [...credentialCard.querySelectorAll("button")].find(
      (candidate) => candidate.textContent?.trim() === "Edit",
    );
    await act(async () => {
      edit?.click();
    });
    await settle();
    const credentialTexts = [...credentialCard.querySelectorAll("[data-model-picker] label")].map(
      (label) => label.textContent ?? "",
    );
    expect(credentialTexts.some((text) => text.includes("GPT A"))).toBe(true);
    expect(credentialTexts.some((text) => text.includes("gpt-unavail"))).toBe(true);
    expect(credentialTexts.some((text) => text.includes("gpt-other"))).toBe(false);
    // A platform key's default/allowlist pickers are provider-scoped.
    expect(credentialTexts.some((text) => text.includes("Other Provider Model"))).toBe(false);
    const credentialSelect = credentialCard.querySelector(
      "#platform-credential-default-model-cred-plat-SECRET",
    ) as HTMLSelectElement;
    const credentialOptions = [...credentialSelect.options].map(
      (option) => option.textContent ?? "",
    );
    expect(credentialOptions.some((text) => text.includes("gpt-unavail"))).toBe(true);
    expect(credentialOptions.some((text) => text.includes("gpt-other"))).toBe(false);
    expect(credentialOptions.some((text) => text.includes("Other Provider Model"))).toBe(false);
    expect(credentialSelect.value).toBe(JSON.stringify(["prov-plat", "gpt-unavail"]));
    await click("Save key settings");
    const credentialPatch = calls.find(
      (call) =>
        call.method === "PATCH" &&
        call.url.endsWith("/api/platform/llm/credentials/cred-plat-SECRET"),
    );
    expect(credentialPatch?.body).toMatchObject({
      defaultModel: storedRef,
      modelAllowlist: [storedRef],
    });
  });

  it("D-042: platform Models table searches, filters by provider and pages 25 rows at a time", async () => {
    const providerTwo = {
      ...PLATFORM_PROVIDER,
      id: "prov-plat-two",
      name: "OpenAI Two",
    };
    const orgModels = Array.from({ length: 25 }, (_, index) => ({
      ...PLATFORM_MODEL,
      id: `model-long-${index}`,
      modelId: `long-${String(index).padStart(2, "0")}`,
      displayName: `Long ${index}`,
    }));
    const secondProviderModels = Array.from({ length: 5 }, (_, index) => ({
      ...PLATFORM_MODEL,
      id: `model-plat-${index}`,
      providerId: "prov-plat-two",
      modelId: `plat-${index}`,
      displayName: `Plat ${index}`,
    }));
    let dropped = false;
    await renderPlatform(
      {
        loaded: {
          providers: [PLATFORM_PROVIDER, providerTwo],
          models: [...orgModels, ...secondProviderModels],
        },
      },
      (call) => {
        if (call.method === "GET" && call.url.includes("/api/platform/llm/models")) {
          return ok({ models: dropped ? orgModels : [...orgModels, ...secondProviderModels] });
        }
        if (call.method === "PATCH" && call.url.endsWith("/api/platform/llm/models/availability")) {
          return ok(PLATFORM_MODEL);
        }
        return undefined;
      },
    );
    const heading = [...container.querySelectorAll("h3")].find(
      (candidate) => candidate.textContent?.trim() === "Platform models",
    );
    const card = heading?.closest("div.rounded-lg") as HTMLElement;
    expect(card).toBeTruthy();
    expect(card.querySelectorAll("tbody tr")).toHaveLength(25);
    expect(card.textContent).toContain("Page 1 of 2");
    const next = [...card.querySelectorAll("button")].find(
      (candidate) => candidate.textContent?.trim() === "Next",
    );
    await act(async () => {
      next?.click();
    });
    await settle();
    expect(card.querySelectorAll("tbody tr")).toHaveLength(5);
    expect(card.textContent).toContain("Page 2 of 2");
    expect(card.textContent).toContain("plat-0");

    const providerFilter = card.querySelector('select[aria-label="Provider"]') as HTMLSelectElement;
    await setSelectValue(providerFilter, "prov-plat-two");
    expect(card.querySelectorAll("tbody tr")).toHaveLength(5);
    expect(card.textContent).toContain("plat-0");
    expect(card.textContent).not.toContain("Page 1 of 2");
    await setSelectValue(providerFilter, "");
    expect(card.querySelectorAll("tbody tr")).toHaveLength(25);

    const search = card.querySelector(
      'input[aria-label="Search models or providers"]',
    ) as HTMLInputElement;
    await setInputValue(search, "OpenAI Two");
    expect(card.querySelectorAll("tbody tr")).toHaveLength(5);
    expect(card.textContent).toContain("plat-4");
    await setInputValue(search, "long-24");
    expect(card.querySelectorAll("tbody tr")).toHaveLength(1);
    expect(card.textContent).toContain("long-24");
    await setInputValue(search, "not-a-model");
    expect(card.textContent).toContain("No models match this search.");

    // A reload that removes the selected provider's models resets the filter to All providers.
    await setInputValue(search, "");
    await setSelectValue(providerFilter, "prov-plat-two");
    expect(card.querySelectorAll("tbody tr")).toHaveLength(5);
    dropped = true;
    const disable = [...card.querySelectorAll<HTMLButtonElement>("tbody tr button")].find(
      (candidate) => candidate.textContent?.trim() === "Disable",
    );
    await act(async () => {
      disable?.click();
    });
    await waitFor(() => card.querySelectorAll("tbody tr").length === 25);
    expect((card.querySelector('select[aria-label="Provider"]') as HTMLSelectElement).value).toBe(
      "",
    );
    expect(card.textContent).toContain("long-00");
  });

  it("filters the org model picker to the platform allowlist and explains the replacement rule", async () => {
    await renderPlatform();
    const text = container.textContent ?? "";
    expect(text).toContain(
      "A per-organization allowlist replaces the platform allowlist for this organization",
    );
    expect(text).toContain(
      "A per-organization provider allowlist replaces the platform provider list",
    );
    const restrict = container.querySelector("#platform-org-restrict-models") as HTMLInputElement;
    await act(async () => {
      restrict.click();
    });
    await settle();
    const picker = restrict.closest("form")?.querySelector("[data-model-picker]");
    // Only the platform-allowed model (GPT A) is offered; GPT B is not selectable for the org.
    const pickerText = picker?.textContent ?? "";
    expect(pickerText).toContain("GPT A");
    expect(pickerText).not.toContain("GPT B");
  });

  it("sets a platform default key through the platform policy PUT", async () => {
    const calls = await renderPlatform({
      loaded: {
        credentials: [PLATFORM_CREDENTIAL, PLATFORM_CREDENTIAL_DISABLED],
      },
    });
    calls.length = 0;
    // Card 1 is already the default (button disabled); card 2's "Set default" is the enabled one.
    await click("Set default", 1);
    const put = calls.find(
      (call) => call.method === "PUT" && call.url.endsWith("/api/platform/llm/policy"),
    );
    expect(put?.body).toEqual({ defaultCredentialId: "cred-plat-disabled" });
    await waitFor(() => container.textContent?.includes("Default platform key updated.") ?? false);
  });
});
