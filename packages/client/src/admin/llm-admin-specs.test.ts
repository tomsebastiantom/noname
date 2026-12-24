import {
  ACTION_PERMISSIONS,
  ADMIN_ROUTE_PERMISSIONS,
  COMPONENT_PERMISSIONS,
  PERMISSIONS,
} from "@noname/auth";
import { adminActionSchemas, adminComponentSchemas, validateCatalogElement } from "@noname/catalog";
import {
  adminAgentCreateSpec,
  adminIntegrationsSpec,
  adminPlatformLlmSpec,
} from "@noname/layout-defaults/specs";
import { describe, expect, it } from "vitest";
import { coreActionHandlers } from "../core/actions";
import { llmActions } from "../core/actions/llm";
import { platformLlmActions } from "../core/actions/platform-llm";

/**
 * The LLM UI surfaces are spec-driven: a label key missing from the props schema or a label the
 * layout does not pass is invisible until the page renders. These assertions hold the layout seed,
 * the catalogue schemas, the handlers and the capability tables together.
 */
function specElements(spec: unknown): Array<{
  id: string;
  type?: string;
  props?: Record<string, unknown>;
  children?: unknown[];
}> {
  const elements = (
    spec as {
      elements?: Record<
        string,
        { type?: string; props?: Record<string, unknown>; children?: unknown[] }
      >;
    }
  ).elements;
  return Object.entries(elements ?? {}).map(([id, element]) => ({ id, ...element }));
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

describe("LLM admin specs", () => {
  it("validates the AI & LLM, Platform LLM and composer panels against the catalogue", () => {
    const failures: string[] = [];
    for (const [key, spec] of [
      ["admin_integrations", adminIntegrationsSpec],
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

  it("replaces the single-key form with the new LLM components", () => {
    expect(adminComponentSchemas).not.toHaveProperty("IntegrationsLlmForm");
    expect(COMPONENT_PERMISSIONS).not.toHaveProperty("IntegrationsLlmForm");
    expect(adminComponentSchemas).toHaveProperty("LlmSettingsAdmin");
    expect(adminComponentSchemas).toHaveProperty("PlatformLlmAdmin");

    const integrations = specElements(adminIntegrationsSpec).map((element) => element.type);
    expect(integrations).toContain("LlmSettingsAdmin");
    expect(integrations).not.toContain("IntegrationsLlmForm");
    const llmSection = specElements(adminIntegrationsSpec).find(
      (element) =>
        element.type === "AdminCollapsibleSection" && element.props?.title === "AI & LLM",
    );
    expect(llmSection?.props?.title).toBe("AI & LLM");
    expect(llmSection?.children).toEqual(["loadLlmSettings", "llmSettings"]);

    const platform = specElements(adminPlatformLlmSpec);
    expect(platform.map((element) => element.type)).toContain("PlatformLlmAdmin");
    expect(platform.find((element) => element.id === "platformLlm")?.props?.title).toBe(
      "Platform LLM",
    );
    // Platform panel copy carries the new sections without the old single-key form's copy.
    const platformProps = platform.find((element) => element.id === "platformLlm")?.props ?? {};
    expect(platformProps.providersTitle).toBe("Platform providers");
    expect(platformProps.orgPolicyTitle).toBe("Organization overrides");
    expect(platformProps).not.toHaveProperty("allowPlatformFallbackLabel");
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
  });

  it("gates the platform console on platform:llm_manage (platform-only) and the tenant console on its readers", () => {
    expect(COMPONENT_PERMISSIONS.PlatformLlmAdmin).toEqual({
      all: [PERMISSIONS.PLATFORM_LLM_MANAGE],
    });
    expect(ADMIN_ROUTE_PERMISSIONS.platform_llm).toEqual({
      all: [PERMISSIONS.PLATFORM_LLM_MANAGE],
    });
    expect(COMPONENT_PERMISSIONS.LlmSettingsAdmin).toEqual({
      any: [PERMISSIONS.INTEGRATIONS_MANAGE, PERMISSIONS.AGENT_MANAGE, PERMISSIONS.AUTH_MANAGE],
    });
    // Credential/provider/model writes need integrations:manage; policy writes need an agent-policy permission.
    expect(ACTION_PERMISSIONS.createLlmCredential).toEqual({
      all: [PERMISSIONS.INTEGRATIONS_MANAGE],
    });
    expect(ACTION_PERMISSIONS.saveLlmOrgPolicy).toEqual({
      any: [PERMISSIONS.AGENT_MANAGE, PERMISSIONS.AUTH_MANAGE],
    });
    for (const name of [
      "createPlatformLlmProvider",
      "createPlatformLlmCredential",
      "savePlatformLlmPolicy",
      "savePlatformOrgLlmPolicy",
      "deletePlatformOrgLlmPolicy",
    ]) {
      expect(ACTION_PERMISSIONS[name], name).toEqual({ all: [PERMISSIONS.PLATFORM_LLM_MANAGE] });
    }
  });

  it("keeps the composer picker copy in the layout seed", () => {
    const composer = specElements(adminAgentCreateSpec).find(
      (element) => element.type === "AgentCreateComposer",
    );
    const props = composer?.props ?? {};
    expect(props.modelLabel).toBe("Model");
    expect(String(props.credentialOptionTemplate)).toContain("{remaining}");
    expect(String(props.eligibilityBlockedTemplate)).toContain("{code}");
    expect(props).not.toHaveProperty("budgetSectionTitle");
  });
});
