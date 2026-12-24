// @vitest-environment happy-dom
import {
  type ComponentRegistry,
  createStateStore,
  JSONUIProvider,
  type SetState,
} from "@json-render/react";
import { adminIntegrationsSpec, adminPlatformLlmSpec } from "@noname/layout-defaults/specs";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_STATE } from "../../../core/admin-state";
import { handlers } from "../../../platform/handlers";
import type { PlatformLlmAdminLabels } from "../platform/PlatformLlmAdmin";
import { PlatformLlmAdmin } from "../platform/PlatformLlmAdmin";
import type { LlmSettingsAdminLabels } from "./LlmSettingsAdmin";
import { LlmSettingsAdmin } from "./LlmSettingsAdmin";

vi.mock("../../../auth/admin-access", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../auth/admin-access")>();
  return {
    ...actual,
    useAdminRouteState: () => ({
      state: "allowed",
      allowed: true,
      session: null,
      retry: () => undefined,
    }),
  };
});

/**
 * Render smoke tests for the two LLM consoles against realistic state, in the real JSON-UI
 * provider (the same wiring the admin shell uses). No interaction is clicked: the point is that
 * every section renders from the wire shapes without throwing and shows the server's values.
 */
const AT = "2026-12-23T10:00:00.000Z";
const LIMITS = { monthlyTokens: null, runTokens: null, ratePerMinute: null, concurrency: null };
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
    present: false,
    active: false,
    state: "none",
    expiresAt: null,
    trialEnd: null,
    reason: null,
  },
  alertThresholds: null,
};

const USAGE_PAGE = {
  items: [
    {
      id: "u1",
      orgId: "org-1",
      userId: "user-1",
      agentType: "site_builder",
      runId: "run-1",
      taskId: null,
      credentialId: null,
      providerId: "prov-org",
      funding: "platform",
      model: "gpt-x",
      tokensIn: 10,
      tokensOut: 5,
      tokensTotal: 15,
      period: "2026-12",
      createdAt: AT,
    },
  ],
  nextCursor: null,
  summary: {
    orgId: "org-1",
    period: "2026-12",
    total: { tokensIn: 10, tokensOut: 5, tokensTotal: 15, runs: 1 },
    byCredential: [{ key: "platform", tokensIn: 10, tokensOut: 5, tokensTotal: 15, runs: 1 }],
    byUser: [{ key: "user-1", tokensIn: 10, tokensOut: 5, tokensTotal: 15, runs: 1 }],
    byModel: [{ key: "gpt-x", tokensIn: 10, tokensOut: 5, tokensTotal: 15, runs: 1 }],
    byFunding: [{ key: "platform", tokensIn: 10, tokensOut: 5, tokensTotal: 15, runs: 1 }],
  },
};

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

const ORG_PROVIDER = {
  ...PLATFORM_PROVIDER,
  id: "prov-org",
  scope: "org" as const,
  orgId: "org-1",
  name: "Acme gateway",
  baseUrl: "https://llm.acme.example/v1",
  createdBy: "user-1",
};

const ORG_CREDENTIAL = {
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
    notes: {},
  },
  createdBy: "user-1",
  updatedBy: "user-1",
  createdAt: AT,
  updatedAt: AT,
};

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
  defaultCredentialId: null,
  defaultCredentialPerProvider: {},
  userDefaults: LIMITS,
  agentTypeOverrides: {},
  channelOverrides: {},
  allowPlatformFallback: true,
  alertThresholds: null,
  updatedBy: null,
  updatedAt: null,
};

const TENANT_LABELS = (
  Object.values(adminIntegrationsSpec.elements ?? {}).find(
    (element) => element.type === "LlmSettingsAdmin",
  ) as { props: LlmSettingsAdminLabels }
).props;
const PLATFORM_LABELS = (
  Object.values(adminPlatformLlmSpec.elements ?? {}).find(
    (element) => element.type === "PlatformLlmAdmin",
  ) as { props: PlatformLlmAdminLabels }
).props;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function renderElement(
  element: React.ReactElement,
  seed: (store: ReturnType<typeof createStateStore>) => void,
) {
  const store = createStateStore({});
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

describe("LLM admin components", () => {
  it("renders the tenant AI & LLM console from loaded state", async () => {
    await renderElement(
      <LlmSettingsAdmin props={TENANT_LABELS} emit={() => undefined} />,
      (store) => {
        store.set(ADMIN_STATE.integrations.llm.loaded, {
          providers: [PLATFORM_PROVIDER, ORG_PROVIDER],
          credentials: [ORG_CREDENTIAL],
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
          loadedAt: 1,
        });
        store.set(ADMIN_STATE.integrations.llm.loading, false);
        store.set(ADMIN_STATE.integrations.llm.error, null);
        store.set(ADMIN_STATE.integrations.llm.notice, null);
        store.set(ADMIN_STATE.integrations.llm.testResult, null);
        store.set(ADMIN_STATE.integrations.llm.memberPolicy, null);
        store.set(ADMIN_STATE.integrations.llm.memberPolicyError, null);
        store.set(ADMIN_STATE.integrations.llm.memberPolicyLoading, false);
        store.set(ADMIN_STATE.integrations.llm.usage, {
          ...USAGE_PAGE,
          period: "2026-12",
          scope: "org",
          credentialId: null,
          cursors: [null],
          index: 0,
          loadedAt: 1,
        });
        store.set(ADMIN_STATE.integrations.llm.usageLoading, false);
        store.set(ADMIN_STATE.integrations.llm.usageError, null);
      },
    );

    const text = container.textContent ?? "";
    expect(text).toContain("AI & LLM");
    expect(text).toContain("Providers");
    expect(text).toContain("OpenAI");
    expect(text).toContain("Acme gateway");
    expect(text).toContain("Managed by the platform");
    expect(text).toContain("Production key");
    expect(text).toContain("••••1234");
    expect(text).toContain("100000 tokens remaining");
    expect(text).toContain("GPT X");
    expect(text).toContain("Organization policy");
    expect(text).toContain("Allow platform-funded fallback");
    expect(text).toContain("Effective policy");
    expect(text).toContain("Organization BYOK path");
    expect(text).toContain("Period 2026-12");
    expect(text).toContain("15 tokens across 1 runs (10 in / 5 out)");
    expect(text).toContain("Platform: 15 tokens, 1 runs");
    // Never a secret or a platform credential id in the DOM.
    expect(text).not.toContain("cred-plat");
    expect(text).not.toContain("sk-");
  });

  it("renders the platform LLM console, including the selected organization's override preview and usage", async () => {
    await renderElement(
      <PlatformLlmAdmin props={PLATFORM_LABELS} emit={() => undefined} />,
      (store) => {
        store.set(ADMIN_STATE.platformLlm.loaded, {
          providers: [PLATFORM_PROVIDER],
          credentials: [
            {
              ...ORG_CREDENTIAL,
              id: "cred-plat",
              providerId: "prov-plat",
              providerName: "OpenAI",
              scope: "platform",
              orgId: null,
              label: "Platform key",
              funding: "platform",
              last4: "9999",
              limits: {},
            },
          ],
          models: [
            {
              ...ORG_MODEL,
              id: "model-p",
              providerId: "prov-plat",
              modelId: "gpt-a",
              displayName: "GPT A",
            },
          ],
          policy: {
            defaultModel: { providerId: "prov-plat", modelId: "gpt-a" },
            defaultCredentialId: "cred-plat",
            allowedModels: null,
            allowedProviders: null,
            limitDefaults: LIMITS,
            hardCaps: { monthlyTokens: 100_000 },
            userDefaults: LIMITS,
            alertThresholds: null,
            updatedBy: null,
            updatedAt: null,
          },
          orgs: [
            {
              orgId: "org-1",
              slug: "acme",
              status: "active",
              plan: null,
              region: null,
              excludedReason: null,
              provisioningState: "ready",
              isPlatform: false,
              purgeState: null,
              createdAt: AT,
              updatedAt: AT,
            },
          ],
          loadedAt: 1,
        });
        store.set(ADMIN_STATE.platformLlm.loading, false);
        store.set(ADMIN_STATE.platformLlm.error, null);
        store.set(ADMIN_STATE.platformLlm.notice, null);
        store.set(ADMIN_STATE.platformLlm.testResult, null);
        store.set(ADMIN_STATE.platformLlm.org, {
          orgId: "org-1",
          policy: null,
          effective: EFFECTIVE,
          loadedAt: 1,
        });
        store.set(ADMIN_STATE.platformLlm.orgLoading, false);
        store.set(ADMIN_STATE.platformLlm.orgError, null);
        store.set(ADMIN_STATE.platformLlm.orgUsage, {
          ...USAGE_PAGE,
          period: "2026-12",
          orgId: "org-1",
          credentialId: null,
          cursors: [null],
          index: 0,
          loadedAt: 1,
        });
        store.set(ADMIN_STATE.platformLlm.orgUsageLoading, false);
        store.set(ADMIN_STATE.platformLlm.orgUsageError, null);
      },
    );

    const text = container.textContent ?? "";
    expect(text).toContain("Platform LLM");
    expect(text).toContain("Platform providers");
    expect(text).toContain("Platform API keys");
    expect(text).toContain("Platform key");
    expect(text).toContain("Default key");
    expect(text).toContain("GPT A");
    expect(text).toContain("Platform policy");
    expect(text).toContain("Organization overrides");
    expect(text).toContain("acme (org-1)");
    expect(text).toContain("Effective policy preview");
    expect(text).toContain("Organization usage");
    expect(text).toContain("Period 2026-12");
    expect(text).toContain("Platform: 15 tokens, 1 runs");
    expect(text).not.toContain("sk-");
  });

  it("shows the policy error inline when a save is refused", async () => {
    await renderElement(
      <LlmSettingsAdmin props={TENANT_LABELS} emit={() => undefined} />,
      (store) => {
        store.set(ADMIN_STATE.integrations.llm.loaded, {
          providers: [PLATFORM_PROVIDER, ORG_PROVIDER],
          credentials: [ORG_CREDENTIAL],
          models: [ORG_MODEL],
          policy: ORG_POLICY,
          effective: EFFECTIVE,
          members: [],
          loadedAt: 1,
        });
        store.set(ADMIN_STATE.integrations.llm.loading, false);
        store.set(ADMIN_STATE.integrations.llm.error, null);
        store.set(ADMIN_STATE.integrations.llm.notice, null);
        store.set(ADMIN_STATE.integrations.llm.testResult, null);
        store.set(ADMIN_STATE.integrations.llm.memberPolicy, null);
        store.set(ADMIN_STATE.integrations.llm.memberPolicyError, null);
        store.set(ADMIN_STATE.integrations.llm.memberPolicyLoading, false);
        store.set(ADMIN_STATE.integrations.llm.usage, null);
        store.set(ADMIN_STATE.integrations.llm.usageLoading, false);
        store.set(ADMIN_STATE.integrations.llm.usageError, null);
      },
    );
    // An invalid JSON override is refused client-side before any request; the form reports it.
    const textarea = container.querySelector("#llm-agent-overrides") as HTMLTextAreaElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    await act(async () => {
      setter?.call(textarea, "[not json");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const save = [...container.querySelectorAll("button")].find(
      (candidate) => candidate.textContent === "Save policy",
    );
    await act(async () => {
      save?.click();
      await Promise.resolve();
    });
    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 20));
    });
    expect(container.textContent).toContain("One of the override blocks is not a JSON object.");
  });
});
