import fs from "node:fs";
import path from "node:path";
import {
  ACTION_PERMISSIONS,
  ADMIN_ROUTE_PERMISSIONS,
  COMPONENT_PERMISSIONS,
  expandPermissions,
  matchesPermissionRule,
  PERMISSIONS,
  PLATFORM_ONLY_PERMISSIONS,
  permissionsForServiceRoles,
  ROLE_PERMISSIONS,
  SERVICE_ROLE_PERMISSIONS,
  STAFF_ROLES,
} from "@noname/auth";
import { adminActionSchemas, adminComponentSchemas, validateCatalogElement } from "@noname/catalog";
import {
  adminAgentCreateSpec,
  adminAiLimitsSpec,
  adminAiSpec,
  adminAiUsageSpec,
  adminIntegrationsSpec,
  adminPlatformLlmSpec,
} from "@noname/layout-defaults/specs";
import { describe, expect, it } from "vitest";
import { coreActionHandlers } from "../core/actions";
import { llmActions } from "../core/actions/llm";
import { platformLlmActions } from "../core/actions/platform-llm";
import type { AgentCreateComposerLabels } from "./components/agents/agent-create-labels";
import type { LlmSettingsAdminLabels } from "./components/integrations/LlmSettingsAdmin";
import type { PlatformLlmAdminLabels } from "./components/platform/PlatformLlmAdmin";

/**
 * The LLM UI surfaces are spec-driven: a label key missing from the props schema or a label the
 * layout does not pass is invisible until the page renders. These assertions hold the layout seed,
 * the catalog schemas, the component sources, the handlers and the capability tables together.
 *
 * Label types are derived from the catalog schemas (`AdminComponentProps<…>`), so component↔schema
 * drift is a compile error; the runtime checks below close the seed↔schema and source↔schema gaps.
 */
type SpecElement = {
  id: string;
  type?: string;
  props?: Record<string, unknown>;
  children?: unknown[];
};

function specElements(spec: unknown): SpecElement[] {
  const elements = (spec as { elements?: Record<string, Omit<SpecElement, "id">> }).elements;
  return Object.entries(elements ?? {}).map(([id, element]) => ({ id, ...element }));
}

function specElement(spec: unknown, type: string): SpecElement | undefined {
  return specElements(spec).find((element) => element.type === type);
}

const READ_ONLY_LLM_ACTIONS = new Set([
  "loadLlmSettings",
  "loadLlmMemberPolicy",
  "loadLlmUsage",
  "nextLlmUsagePage",
  "previousLlmUsagePage",
  "loadPlatformLlm",
  "loadPlatformOrgLlm",
  "reloadPlatformOrgUsage",
  "nextPlatformOrgUsagePage",
  "previousPlatformOrgUsagePage",
]);

const WRITE_LLM_ACTIONS = [
  "createLlmProvider",
  "updateLlmProvider",
  "createLlmCredential",
  "updateLlmCredential",
  "rotateLlmCredential",
  "disableLlmCredential",
  "enableLlmCredential",
  "revokeLlmCredential",
  "testLlmCredential",
  "previewLlmProviderModels",
  "importLlmProviderModels",
  "refreshLlmCredentialModels",
  "addLlmModel",
  "setLlmModelAvailability",
  "saveLlmOrgPolicy",
  "saveLlmMemberPolicy",
];

const PARITY: Array<{
  name: string;
  component: keyof typeof adminComponentSchemas;
  spec: unknown;
  files: string[];
  /** The panel's title/description are page chrome; AdminShell renders them, not the component. */
  pageChrome?: boolean;
}> = [
  {
    name: "LlmSettingsAdmin",
    component: "LlmSettingsAdmin",
    spec: adminAiSpec,
    pageChrome: true,
    files: [
      "packages/client/src/admin/components/integrations/LlmSettingsAdmin.tsx",
      "packages/client/src/admin/components/integrations/llm-admin-model.ts",
      "packages/client/src/admin/components/integrations/llm-admin-widgets.tsx",
    ],
  },
  {
    name: "LlmLimitsTabs",
    component: "LlmLimitsTabs",
    spec: adminAiLimitsSpec,
    pageChrome: true,
    files: [
      "packages/client/src/admin/components/integrations/LlmLimitsTabs.tsx",
      "packages/client/src/admin/components/shared/TabList.tsx",
    ],
  },
  {
    name: "PlatformLlmAdmin",
    component: "PlatformLlmAdmin",
    spec: adminPlatformLlmSpec,
    pageChrome: true,
    files: [
      "packages/client/src/admin/components/platform/PlatformLlmAdmin.tsx",
      "packages/client/src/admin/components/integrations/llm-admin-model.ts",
      "packages/client/src/admin/components/integrations/llm-admin-widgets.tsx",
    ],
  },
  {
    name: "AgentCreateComposer",
    component: "AgentCreateComposer",
    spec: adminAgentCreateSpec,
    pageChrome: true,
    files: [
      "packages/client/src/admin/components/agents/AgentCreateComposer.tsx",
      "packages/client/src/admin/components/agents/agent-workspace-model.ts",
    ],
  },
];

function sourceOf(files: string[]): string {
  return files.map((file) => fs.readFileSync(path.join(process.cwd(), file), "utf8")).join("\n");
}

describe("LLM admin specs", () => {
  it("validates the Models, Limits, AI usage, Platform LLM and composer panels against the catalogue", () => {
    const failures: string[] = [];
    for (const [key, spec] of [
      ["admin_integrations", adminIntegrationsSpec],
      ["admin_ai", adminAiSpec],
      ["admin_ai_limits", adminAiLimitsSpec],
      ["admin_ai_usage", adminAiUsageSpec],
      ["admin_platform_llm", adminPlatformLlmSpec],
      ["admin_agents_create", adminAgentCreateSpec],
    ] as const) {
      for (const element of specElements(spec)) {
        if (!element.type || element.type === "StackBase" || element.type === "MountAction")
          continue;
        const validation = validateCatalogElement({ type: element.type, props: element.props });
        if (!validation.ok) failures.push(`${key}.${element.id}: ${validation.reason}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it("refuses an Integrations tab gate whose id has no tab", () => {
    const validation = validateCatalogElement({ type: "AdminTab", props: { tab: "typo" } });
    expect(validation.ok).toBe(false);
  });

  it("requires the current flattened LLM label props (pre-prod current specs only)", () => {
    const tenantProps = { ...(specElement(adminAiSpec, "LlmSettingsAdmin")?.props ?? {}) };
    expect(validateCatalogElement({ type: "LlmSettingsAdmin", props: tenantProps }).ok).toBe(true);
    for (const prop of [
      "noticeModelsImported",
      "providerKindOpenaiCompatibleLabel",
      "providerKindAnthropicLabel",
      "providerScopePlatformLabel",
      "providerScopeOrgLabel",
      "providerStatusActiveLabel",
      "providerStatusDisabledLabel",
      "fundingPlatformLabel",
      "fundingTenantLabel",
      "credentialStatusActiveLabel",
      "credentialStatusDisabledLabel",
      "credentialStatusRevokedLabel",
      "modelSourceFetchedLabel",
      "modelSourceManualLabel",
      "overrideStateNoneLabel",
      "overrideStateActiveLabel",
      "overrideStateDisabledLabel",
      "overrideStateExpiredLabel",
      "overrideStateTrialExpiredLabel",
      "usageScopeOrgLabel",
      "usageScopeOwnLabel",
      "modelFilterAllProvidersLabel",
    ]) {
      const missing = { ...tenantProps };
      delete missing[prop];
      expect(
        validateCatalogElement({ type: "LlmSettingsAdmin", props: missing }).ok,
        `LlmSettingsAdmin without ${prop}`,
      ).toBe(false);
      expect(
        validateCatalogElement({
          type: "LlmSettingsAdmin",
          props: { ...tenantProps, [prop]: "   " },
        }).ok,
        `LlmSettingsAdmin blank ${prop}`,
      ).toBe(false);
    }

    const platformProps = {
      ...(specElement(adminPlatformLlmSpec, "PlatformLlmAdmin")?.props ?? {}),
    };
    expect(validateCatalogElement({ type: "PlatformLlmAdmin", props: platformProps }).ok).toBe(
      true,
    );
    for (const prop of [
      "providerKindOpenaiCompatibleLabel",
      "providerKindAnthropicLabel",
      "providerStatusActiveLabel",
      "providerStatusDisabledLabel",
      "fundingPlatformLabel",
      "fundingTenantLabel",
      "credentialStatusActiveLabel",
      "credentialStatusDisabledLabel",
      "credentialStatusRevokedLabel",
      "modelSourceFetchedLabel",
      "modelSourceManualLabel",
      "overrideStateNoneLabel",
      "overrideStateActiveLabel",
      "overrideStateDisabledLabel",
      "overrideStateExpiredLabel",
      "overrideStateTrialExpiredLabel",
      "modelFilterAllProvidersLabel",
      "providerAddProviderLabel",
      "providerAddKeyLabel",
      "providerAddModelLabel",
      "providerSetupStepOfTemplate",
      "providerSetupStepProviderLabel",
      "providerSetupStepKeyLabel",
      "providerSetupStepModelsLabel",
      "providerSetupStepDefaultsLabel",
      "providerSetupNextLabel",
      "providerSetupBackLabel",
      "providerSetupCancelLabel",
      "providerSetupTestLabel",
      "providerSetupTestingLabel",
      "providerSetupSaveLabel",
      "providerSetupSaveKeyLabel",
      "providerSetupSavingLabel",
      "providerSetupDraftKeyHelper",
      "providerSetupModelsHelper",
      "providerSetupAddKeyModelsHelper",
      "providerSetupModelsEmptyLabel",
      "providerSetupManualModelTitle",
      "providerSetupManualModelHelper",
      "providerSetupManualModelAddLabel",
      "providerSetupManualModelRemoveLabel",
      "providerSetupManualModelDuplicateLabel",
      "providerSetupManualModelExistsLabel",
      "providerSetupSkipVerificationLabel",
      "providerSetupSkipVerificationWarning",
      "providerSetupDefaultsHelper",
      "providerSetupAddKeyDefaultsHelper",
      "providerSetupSelectAllLabel",
      "providerSetupPreviewRequiredLabel",
      "providerSetupProviderNameRequiredLabel",
      "providerSetupKeyLabelRequiredLabel",
      "providerSetupModelsRequiredLabel",
      "providerSetupDefaultOutsideAllowlistLabel",
    ]) {
      const missing = { ...platformProps };
      delete missing[prop];
      expect(
        validateCatalogElement({ type: "PlatformLlmAdmin", props: missing }).ok,
        `PlatformLlmAdmin without ${prop}`,
      ).toBe(false);
      expect(
        validateCatalogElement({
          type: "PlatformLlmAdmin",
          props: { ...platformProps, [prop]: "   " },
        }).ok,
        `PlatformLlmAdmin blank ${prop}`,
      ).toBe(false);
    }
  });

  it("requires the composer funding labels (pre-prod current specs only)", () => {
    const composerProps = {
      ...(specElement(adminAgentCreateSpec, "AgentCreateComposer")?.props ?? {}),
    };
    expect(validateCatalogElement({ type: "AgentCreateComposer", props: composerProps }).ok).toBe(
      true,
    );
    const { fundingLabels: _fundingLabels, ...withoutFunding } = composerProps;
    expect(validateCatalogElement({ type: "AgentCreateComposer", props: withoutFunding }).ok).toBe(
      false,
    );
    for (const fundingLabels of [
      { platform: "Platform-funded" },
      { platform: "", tenant: "Organization-funded (BYOK)" },
      { platform: "Platform-funded", tenant: "   " },
    ]) {
      expect(
        validateCatalogElement({
          type: "AgentCreateComposer",
          props: { ...composerProps, fundingLabels },
        }).ok,
        `AgentCreateComposer fundingLabels ${JSON.stringify(fundingLabels)}`,
      ).toBe(false);
    }
  });

  it("keeps the layout seed, catalog schema and component sources in exact label parity", () => {
    // Compile-time: the component label types are the schema's own output types (derived, not
    // hand-copied). Runtime: schema keys == seed keys, and every schema key is referenced by the
    // component/helper sources — no stale label prop, no undeclared label.
    const tenant: LlmSettingsAdminLabels =
      {} as import("@noname/catalog").AdminComponentProps<"LlmSettingsAdmin">;
    const platform: PlatformLlmAdminLabels =
      {} as import("@noname/catalog").AdminComponentProps<"PlatformLlmAdmin">;
    const composer: AgentCreateComposerLabels =
      {} as import("@noname/catalog").AdminComponentProps<"AgentCreateComposer">;
    void [tenant, platform, composer];

    for (const entry of PARITY) {
      const schema = adminComponentSchemas[entry.component] as unknown as {
        props: { shape: Record<string, unknown> };
      };
      const schemaKeys = Object.keys(schema.props.shape).sort();
      const seedProps = specElement(entry.spec, entry.component)?.props ?? {};
      const seedKeys = Object.keys(seedProps).sort();
      expect(seedKeys, `${entry.name} seed↔schema`).toEqual(schemaKeys);

      const source = sourceOf(entry.files);
      const pageChrome = entry.pageChrome ? new Set(["title", "description"]) : new Set<string>();
      const unreferenced = schemaKeys.filter(
        (key) => !pageChrome.has(key) && !new RegExp(`\\b${key}\\b`).test(source),
      );
      expect(unreferenced, `${entry.name} unreferenced schema labels`).toEqual([]);
    }
  });

  it("replaces the single-key form with the new LLM components", () => {
    expect(adminComponentSchemas).not.toHaveProperty("IntegrationsLlmForm");
    expect(COMPONENT_PERMISSIONS).not.toHaveProperty("IntegrationsLlmForm");
    expect(adminComponentSchemas).toHaveProperty("LlmSettingsAdmin");
    expect(adminComponentSchemas).toHaveProperty("PlatformLlmAdmin");

    const ai = specElements(adminAiSpec).map((element) => element.type);
    expect(ai).toContain("LlmSettingsAdmin");
    // The Integration panel keeps only email/comms, inbox, webhooks and OAuth; the AI console moved
    // out and Agents is its own AI-section route (seeded outside this spec).
    const integrations = specElements(adminIntegrationsSpec).map((element) => element.type);
    expect(integrations).toContain("IntegrationsTabs");
    expect(integrations).not.toContain("CommsInboxAdmin");
    expect(integrations).not.toContain("LlmSettingsAdmin");
    expect(integrations).not.toContain("IntegrationsLlmForm");
    const tabs = specElements(adminIntegrationsSpec).find(
      (element) => element.type === "IntegrationsTabs",
    );
    // The first titled element owns the page chrome, so the Integrations header no longer says
    // the old AI section title. Tab copy is flat string props so the
    // admin language-pack vocabulary can translate it.
    expect(tabs?.props?.title).toBe("Integrations");
    expect(tabs?.props).toMatchObject({
      emailTabLabel: "Email & delivery",
      webhooksTabLabel: "Webhooks",
      oauthTabLabel: "External OAuth",
    });
    expect(tabs?.props).not.toHaveProperty("inboxTabLabel");
    expect(tabs?.props).not.toHaveProperty("inboxTabDescription");
    expect(
      specElements(adminIntegrationsSpec)
        .filter((element) => element.type === "AdminTab")
        .map((element) => element.props?.tab),
    ).toEqual(["email", "webhooks", "oauth"]);
    const aiElement = specElements(adminAiSpec).find(
      (element) => element.type === "LlmSettingsAdmin",
    );
    expect(aiElement?.props?.title).toBe("Models");
    expect(aiElement?.props?.surface).toBe("models");
    expect(aiElement?.props?.modelsTitle).toBe("Catalogue");
    expect(aiElement?.props?.tabsAriaLabel).toBe("Models sections");
    expect(
      specElements(adminAiSpec).find((element) => element.id === "loadLlmSettings")?.props,
    ).toMatchObject({
      action: "loadLlmSettings",
    });

    const limits = specElements(adminAiLimitsSpec);
    const limitsTabs = limits.find((element) => element.type === "LlmLimitsTabs");
    expect(limitsTabs?.props?.title).toBe("Limits");
    expect(limitsTabs?.props).toMatchObject({
      actionsTabLabel: "Actions per run",
      tokensTabLabel: "Tokens & spend",
    });
    expect(
      limits
        .filter((element) => element.type === "LlmLimitTab")
        .map((element) => element.props?.tab),
    ).toEqual(["actions", "tokens"]);
    expect(limits.map((element) => element.type)).toContain("AgentPolicyForm");
    const tokens = limits.find(
      (element) => element.type === "LlmSettingsAdmin" && element.props?.surface === "tokens",
    );
    expect(tokens?.props?.surface).toBe("tokens");
    expect(tokens?.props?.title).toBe("Limits");
    expect(tokens?.props?.description).toBe(limitsTabs?.props?.tokensTabDescription);
    expect(limits.map((element) => element.id)).toContain("loadAgentPolicy");

    const usage = specElements(adminAiUsageSpec);
    const usageElement = usage.find((element) => element.type === "LlmSettingsAdmin");
    expect(usageElement?.props).toMatchObject({
      title: "AI usage",
      surface: "usage",
    });
    expect(usageElement?.props?.description).toContain("Tokens and runs");
    expect(usage.map((element) => element.id)).toContain("loadLlmSettings");

    const platform = specElements(adminPlatformLlmSpec);
    expect(platform.map((element) => element.type)).toContain("PlatformLlmAdmin");
    expect(platform.find((element) => element.id === "platformLlm")?.props?.title).toBe(
      "Platform LLM",
    );
    const platformProps = platform.find((element) => element.id === "platformLlm")?.props ?? {};
    expect(platformProps.providersTitle).toBe("Platform providers");
    expect(platformProps.orgPolicyTitle).toBe("Organization overrides");
    expect(platformProps).not.toHaveProperty("allowPlatformFallbackLabel");
    // The stale seed never required the removed single-key form copy.
    expect(platformProps).not.toHaveProperty("providerLabels");
  });

  it("declares every LLM console action in the catalog and gives every write a capability", () => {
    const names = [...Object.keys(llmActions), ...Object.keys(platformLlmActions)];
    for (const name of names) {
      expect(adminActionSchemas, name).toHaveProperty(name);
      expect(coreActionHandlers, name).toHaveProperty(name);
      if (!READ_ONLY_LLM_ACTIONS.has(name)) {
        expect(ACTION_PERMISSIONS, name).toHaveProperty(name);
      }
    }
    const platformWrites = [
      "previewPlatformLlmProviderSetup",
      "createPlatformLlmProviderSetup",
      "createPlatformLlmCredentialSetup",
      "updatePlatformLlmProvider",
      "setPlatformLlmProviderStatus",
      "createPlatformLlmCredential",
      "updatePlatformLlmCredential",
      "governPlatformLlmCredential",
      "setPlatformLlmCredentialStatus",
      "rotatePlatformLlmCredential",
      "revokePlatformLlmCredential",
      "testPlatformLlmCredential",
      "refreshPlatformLlmCredentialModels",
      "addPlatformLlmModel",
      "setPlatformLlmModelAvailability",
      "setPlatformLlmDefaultCredential",
      "savePlatformLlmPolicy",
      "savePlatformOrgLlmPolicy",
      "deletePlatformOrgLlmPolicy",
    ];
    for (const name of platformWrites) {
      expect(ACTION_PERMISSIONS[name], name).toEqual({ all: [PERMISSIONS.PLATFORM_LLM_MANAGE] });
    }
    // The guided setup actions validate their L116 bodies and the old provider-only create action is gone.
    expect(adminActionSchemas).not.toHaveProperty("createPlatformLlmProvider");
    expect(
      adminActionSchemas.previewPlatformLlmProviderSetup.params.safeParse({
        providerId: "prov-plat",
        apiKey: "sk-draft-12345",
      }).success,
    ).toBe(true);
    expect(
      adminActionSchemas.previewPlatformLlmProviderSetup.params.safeParse({
        provider: {
          name: "OpenAI",
          kind: "openai_compatible",
          baseUrl: "https://api.openai.com/v1",
        },
        apiKey: "sk-draft-12345",
      }).success,
    ).toBe(true);
    expect(
      adminActionSchemas.previewPlatformLlmProviderSetup.params.safeParse({
        providerId: "prov-plat",
        apiKey: "short",
      }).success,
    ).toBe(false);
    expect(
      adminActionSchemas.createPlatformLlmProviderSetup.params.safeParse({
        provider: { name: "OpenAI Two", kind: "openai_compatible" },
        credential: {
          label: "Primary key",
          apiKey: "sk-new-platform-123456",
          trial: false,
          defaultModel: { modelId: "gpt-a" },
          modelAllowlist: [{ modelId: "gpt-a" }],
        },
        models: [
          { modelId: "gpt-a", displayName: "GPT A" },
          { modelId: "local-model", source: "manual" },
        ],
        verification: "skip",
      }).success,
    ).toBe(true);
    expect(
      adminActionSchemas.createPlatformLlmProviderSetup.params.safeParse({
        provider: { name: "OpenAI Two", kind: "openai_compatible" },
        credential: {
          label: "Primary key",
          apiKey: "sk-new-platform-123456",
          trial: false,
          defaultModel: null,
          modelAllowlist: null,
        },
        models: [],
      }).success,
    ).toBe(false);
    expect(
      adminActionSchemas.createPlatformLlmCredentialSetup.params.safeParse({
        providerId: "prov-plat",
        credential: {
          label: "Key two",
          apiKey: "sk-platform-123456",
          trial: false,
          defaultModel: { modelId: "gpt-a" },
          modelAllowlist: [{ modelId: "gpt-a" }],
        },
        models: [
          { modelId: "gpt-a", displayName: "GPT A", source: "fetched" },
          { modelId: "local-model", source: "manual" },
        ],
        verification: "skip",
      }).success,
    ).toBe(true);
    expect(
      adminActionSchemas.createPlatformLlmCredentialSetup.params.safeParse({
        providerId: "prov-plat",
        credential: {
          label: "Key two",
          apiKey: "sk-platform-123456",
          trial: false,
          defaultModel: null,
          modelAllowlist: null,
        },
        models: [],
      }).success,
    ).toBe(false);
  });

  it("keeps the tenant console rule coherent with its route and the L2 write split", () => {
    // The console lives on the `ai` route: one coherent rule for route, nav and component.
    expect(COMPONENT_PERMISSIONS.LlmSettingsAdmin).toEqual({
      all: [PERMISSIONS.INTEGRATIONS_MANAGE],
    });
    expect(ADMIN_ROUTE_PERMISSIONS.ai).toEqual(COMPONENT_PERMISSIONS.LlmSettingsAdmin);
    for (const id of ["ai.limits", "ai.usage"] as const) {
      expect(ADMIN_ROUTE_PERMISSIONS[id], id).toEqual({
        all: [PERMISSIONS.INTEGRATIONS_MANAGE],
      });
    }
    expect(COMPONENT_PERMISSIONS.LlmLimitsTabs).toEqual({});
    expect(COMPONENT_PERMISSIONS.LlmLimitTab).toEqual({});

    // The reads L2 allows are wider than the console mount, but no standard tenant role holds
    // agent:manage/auth:manage without integrations:manage: admin is the only tenant role with any
    // of the three, and it holds all three. So every role that can open the console can perform every
    // write the console shows, and no other role can open it.
    const canOpen = (permissions: ReadonlySet<string>) =>
      matchesPermissionRule(COMPONENT_PERMISSIONS.LlmSettingsAdmin, permissions);
    for (const role of Object.keys(ROLE_PERMISSIONS) as Array<keyof typeof ROLE_PERMISSIONS>) {
      const permissions = new Set<string>(expandPermissions([role]));
      const open = canOpen(permissions);
      expect(open, `${role} opens the AI console`).toBe(role === "admin");
      if (!open) continue;
      for (const action of WRITE_LLM_ACTIONS) {
        expect(
          matchesPermissionRule(ACTION_PERMISSIONS[action], permissions),
          `${role} ${action}`,
        ).toBe(true);
      }
    }
    // A hypothetical integrations-only holder is not shown policy/member-policy writes: the
    // component gates those forms on agent:manage/auth:manage (policyReadOnlyLabel).
    const integrationsOnly = new Set<string>([PERMISSIONS.INTEGRATIONS_MANAGE]);
    expect(canOpen(integrationsOnly)).toBe(true);
    expect(matchesPermissionRule(ACTION_PERMISSIONS.saveLlmOrgPolicy, integrationsOnly)).toBe(
      false,
    );
    expect(matchesPermissionRule(ACTION_PERMISSIONS.saveLlmMemberPolicy, integrationsOnly)).toBe(
      false,
    );
    expect(matchesPermissionRule(ACTION_PERMISSIONS.createLlmCredential, integrationsOnly)).toBe(
      true,
    );
    expect(ACTION_PERMISSIONS.previewLlmProviderModels).toEqual({
      all: [PERMISSIONS.INTEGRATIONS_MANAGE],
    });
  });

  it("gates the platform console on platform:llm_manage, platform-only by construction", () => {
    expect(COMPONENT_PERMISSIONS.PlatformLlmAdmin).toEqual({
      all: [PERMISSIONS.PLATFORM_LLM_MANAGE],
    });
    expect(ADMIN_ROUTE_PERMISSIONS.platform_llm).toEqual({
      all: [PERMISSIONS.PLATFORM_LLM_MANAGE],
    });
    expect(PLATFORM_ONLY_PERMISSIONS).toContain(PERMISSIONS.PLATFORM_LLM_MANAGE);
    expect(SERVICE_ROLE_PERMISSIONS.platform_operator).toContain(PERMISSIONS.PLATFORM_LLM_MANAGE);
    expect(
      matchesPermissionRule(
        COMPONENT_PERMISSIONS.PlatformLlmAdmin,
        new Set<string>(expandPermissions(["admin"])),
      ),
    ).toBe(false);
    expect(
      matchesPermissionRule(
        COMPONENT_PERMISSIONS.PlatformLlmAdmin,
        new Set<string>(permissionsForServiceRoles(["platform_operator"])),
      ),
    ).toBe(true);
    for (const role of STAFF_ROLES) {
      expect(
        matchesPermissionRule(
          ADMIN_ROUTE_PERMISSIONS.platform_llm,
          new Set<string>(expandPermissions([role])),
        ),
        role,
      ).toBe(false);
    }
  });

  it("keeps the composer picker copy in the layout seed (funding labels, explicit defaultIssue)", () => {
    const composer = specElement(adminAgentCreateSpec, "AgentCreateComposer");
    const props = composer?.props ?? {};
    expect(props.modelLabel).toBe("Model");
    expect(String(props.credentialOptionTemplate)).toContain("{remaining}");
    expect(String(props.eligibilityBlockedTemplate)).toContain("{code}");
    expect(String(props.eligibilityDefaultIssueTemplate)).toContain("Choose a model explicitly");
    expect(props.fundingLabels).toEqual({
      platform: "Platform-funded",
      tenant: "Organization-funded (BYOK)",
    });
    expect(props).not.toHaveProperty("budgetSectionTitle");
    expect(props).not.toHaveProperty("createHref");
  });
});
