import { readFileSync } from "node:fs";
import path from "node:path";
import { isTransparent } from "@noname/catalog/capabilities";
import {
  adminAccessSpec,
  adminAccountSpec,
  adminAgentAccessSpec,
  adminAgentCreateSpec,
  adminAgentReviewSpec,
  adminAgentRunsSpec,
  adminAgentRunSpec,
  adminAgentsSpec,
  adminAiLimitsSpec,
  adminAiSpec,
  adminAiUsageSpec,
  adminAnalyticsSpec,
  adminAudiencesSpec,
  adminAuthSpec,
  adminContentSpec,
  adminErrorsSpec,
  adminFlagsSpec,
  adminFormsSpec,
  adminHomeSpec,
  adminIntegrationsSpec,
  adminLayoutSpec,
  adminPlatformAccountSpec,
  adminPlatformLanguageSettingsSpec,
  adminPlatformLlmSpec,
  adminPlatformOnboardingSpec,
  adminPlatformSpec,
  adminRequestsSpec,
  adminRoutesSpec,
  adminSessionsSpec,
  adminSiteDomainSpec,
  adminSiteLocalesSpec,
  adminWorkflowsEditorSpec,
  adminWorkflowsSpec,
  noAccessSpec,
} from "@noname/layout-defaults/specs";
import type { Spec } from "@json-render/core";
import { describe, expect, it } from "vitest";

/**
 * Page chrome belongs to the panel spec and is rendered once by AdminShell (`panelChromeFromSpec`).
 * A page-level component that renders the same `title` / `description` again produces the duplicate
 * heading users see above its card. Components that are a section inside another panel (tabs, cards
 * under a page) keep their own headings; only the component that supplies the panel chrome is listed.
 */
const ADMIN_PANEL_SPECS: Array<[string, unknown]> = [
  ["adminAccessSpec", adminAccessSpec],
  ["adminAccountSpec", adminAccountSpec],
  ["adminAgentCreateSpec", adminAgentCreateSpec],
  ["adminAgentAccessSpec", adminAgentAccessSpec],
  ["adminAiLimitsSpec", adminAiLimitsSpec],
  ["adminAiUsageSpec", adminAiUsageSpec],
  ["adminAgentReviewSpec", adminAgentReviewSpec],
  ["adminAgentRunsSpec", adminAgentRunsSpec],
  ["adminAgentRunSpec", adminAgentRunSpec],
  ["adminAgentsSpec", adminAgentsSpec],
  ["adminAiSpec", adminAiSpec],
  ["adminAnalyticsSpec", adminAnalyticsSpec],
  ["adminAudiencesSpec", adminAudiencesSpec],
  ["adminAuthSpec", adminAuthSpec],
  ["adminContentSpec", adminContentSpec],
  ["adminErrorsSpec", adminErrorsSpec],
  ["adminFlagsSpec", adminFlagsSpec],
  ["adminFormsSpec", adminFormsSpec],
  ["adminHomeSpec", adminHomeSpec],
  ["adminIntegrationsSpec", adminIntegrationsSpec],
  ["adminLayoutSpec", adminLayoutSpec],
  ["adminPlatformAccountSpec", adminPlatformAccountSpec],
  ["adminPlatformLanguageSettingsSpec", adminPlatformLanguageSettingsSpec],
  ["adminPlatformLlmSpec", adminPlatformLlmSpec],
  ["adminPlatformOnboardingSpec", adminPlatformOnboardingSpec],
  ["adminPlatformSpec", adminPlatformSpec],
  ["adminRequestsSpec", adminRequestsSpec],
  ["adminRoutesSpec", adminRoutesSpec],
  ["adminSessionsSpec", adminSessionsSpec],
  ["adminSiteDomainSpec", adminSiteDomainSpec],
  ["adminSiteLocalesSpec", adminSiteLocalesSpec],
  ["adminWorkflowsEditorSpec", adminWorkflowsEditorSpec],
  ["adminWorkflowsSpec", adminWorkflowsSpec],
  ["noAccessSpec", noAccessSpec],
];

/** Source file of every component that supplies a panel's page chrome. */
const PAGE_COMPONENT_SOURCES: Record<string, string> = {
  AccountAdminForm: "packages/client/src/admin/components/account/AccountAdminForm.tsx",
  AccountPage: "packages/client/src/admin/components/account/AccountPage.tsx",
  AccessAdmin: "packages/client/src/admin/components/team/AccessAdmin.tsx",
  AdminHome: "packages/client/src/admin/components/shell/AdminHome.tsx",
  AdminRoutesManager: "packages/client/src/admin/components/platform/AdminRoutesManager.tsx",
  AgentCreateComposer: "packages/client/src/admin/components/agents/AgentCreateComposer.tsx",
  AgentPolicyForm: "packages/client/src/admin/components/agents/AgentPolicyForm.tsx",
  AgentReviewQueue: "packages/client/src/admin/components/agents/AgentReviewQueue.tsx",
  AgentRunWorkspace: "packages/client/src/admin/components/agents/AgentRunWorkspace.tsx",
  AgentsAdmin: "packages/client/src/admin/components/agents/AgentsAdmin.tsx",
  AgentsAdminForm: "packages/client/src/admin/components/agents/AgentsAdminForm.tsx",
  AnalyticsEventsAdmin: "packages/client/src/admin/components/analytics/AnalyticsEventsAdmin.tsx",
  AudiencesAdmin: "packages/client/src/admin/components/audiences/AudiencesAdmin.tsx",
  AuthSettingsForm: "packages/client/src/admin/components/auth-settings/AuthSettingsForm.tsx",
  ContentEntryAdmin: "packages/client/src/admin/components/content/ContentEntryAdmin.tsx",
  ErrorsAdmin: "packages/client/src/admin/components/errors/ErrorsAdmin.tsx",
  FeatureFlagsAdmin: "packages/client/src/admin/components/flags/FeatureFlagsAdmin.tsx",
  FormsAdmin: "packages/client/src/admin/components/forms/FormsAdmin.tsx",
  IntegrationsTabs: "packages/client/src/admin/components/shared/IntegrationsTabs.tsx",
  LayoutEntryAdmin: "packages/client/src/admin/components/layout/LayoutEntryAdmin.tsx",
  LlmSettingsAdmin: "packages/client/src/admin/components/integrations/LlmSettingsAdmin.tsx",
  LlmLimitsTabs: "packages/client/src/admin/components/integrations/LlmLimitsTabs.tsx",
  NoAccessPanel: "packages/client/src/admin/components/shared/NoAccessPanel.tsx",
  OrdersAdmin: "packages/extensions/src/commerce/orders-admin.tsx",
  PageEntryAdmin: "packages/client/src/admin/components/pages/PageEntryAdmin.tsx",
  PlatformAdminFallbackForm:
    "packages/client/src/admin/components/platform/PlatformAdminFallbackForm.tsx",
  PlatformLlmAdmin: "packages/client/src/admin/components/platform/PlatformLlmAdmin.tsx",
  PlatformTenantOnboarding:
    "packages/client/src/admin/components/platform/PlatformTenantOnboarding.tsx",
  PlatformTenantsAdmin: "packages/client/src/admin/components/platform/PlatformTenantsAdmin.tsx",
  SessionsAdmin: "packages/client/src/admin/components/sessions/SessionsAdmin.tsx",
  SiteDomainForm: "packages/client/src/admin/components/settings/SiteDomainForm.tsx",
  SiteLocalesForm: "packages/client/src/admin/components/settings/SiteLocalesForm.tsx",
  RequestsAdmin: "packages/client/src/admin/components/requests/RequestsAdmin.tsx",
  WorkflowEditorAdmin: "packages/client/src/admin/components/workflows/WorkflowEditorAdmin.tsx",
  WorkflowsAdmin: "packages/client/src/admin/components/workflows/WorkflowsAdmin.tsx",
};

function firstTitledType(spec: Spec): string | null {
  function visit(key: string): string | null {
    const element = spec.elements[key];
    if (!element) return null;
    const type = typeof element.type === "string" ? element.type : null;
    if (isTransparent(type)) {
      for (const child of element.children ?? []) {
        const found = visit(child);
        if (found) return found;
      }
      return null;
    }
    const props = (element.props ?? {}) as { title?: string };
    return props.title ? type : null;
  }
  return visit(spec.root);
}

function sourceOf(type: string): string {
  const file = PAGE_COMPONENT_SOURCES[type];
  if (!file) throw new Error(`no source mapped for page-chrome component ${type}`);
  return readFileSync(path.join(process.cwd(), file), "utf8");
}

describe("admin page chrome is rendered once by AdminShell", () => {
  it("maps every panel's first titled element to a component source", () => {
    for (const [name, raw] of ADMIN_PANEL_SPECS) {
      const type = firstTitledType(raw as Spec);
      if (!type) throw new Error(`${name} has no first titled element`);
      expect(PAGE_COMPONENT_SOURCES[type], `${name} -> ${type}`).toBeTruthy();
    }
    for (const type of ["OrdersAdmin", "AdminRoutesManager"]) {
      expect(PAGE_COMPONENT_SOURCES[type]).toBeTruthy();
    }
  });

  it("never re-renders the shell-owned title or description inside a page component", () => {
    for (const type of Object.keys(PAGE_COMPONENT_SOURCES)) {
      const source = sourceOf(type);
      expect(
        /<(?:h1|h2|h3|h4|h5|h6|CardTitle)\b[^>]*>\s*\{(?:props|labels)\.title\b/.test(source),
        `${type} renders its own page title`,
      ).toBe(false);
      expect(
        /<(?:p|CardDescription)\b[^>]*>\s*\{(?:props|labels)\.description\b/.test(source),
        `${type} renders its own page description`,
      ).toBe(false);
    }
  });

  it("renders only the hint inside the no-access fallback panel", () => {
    const source = readFileSync(
      path.join(process.cwd(), "packages/client/src/admin/components/shared/NoAccessPanel.tsx"),
      "utf8",
    );
    expect(/<(?:h1|h2|h3|h4|h5|h6)[^>]*>\s*\{title\s*\}/.test(source)).toBe(false);
    expect(/<(?:p|CardDescription)[^>]*>\s*\{description\s*\}/.test(source)).toBe(false);
    expect(source).toContain("{hint}");
  });

  it("does not let page components choose a page-level width", () => {
    const allowedInnerWidths: Record<string, readonly string[]> = {
      // Help prose length cap, not a page frame.
      LayoutEntryAdmin: ["max-w-3xl", "max-w-3xl"],
      // Confirmation dialog, not a page frame.
      OrdersAdmin: ["max-w-2xl"],
    };
    const pageWidthPattern = /max-w-(?:lg|xl|2xl|3xl|4xl|5xl|6xl|7xl)\b/g;
    for (const type of Object.keys(PAGE_COMPONENT_SOURCES)) {
      const allowed = [...(allowedInnerWidths[type] ?? [])];
      const remaining = (sourceOf(type).match(pageWidthPattern) ?? []).filter((width) => {
        const index = allowed.indexOf(width);
        if (index < 0) return true;
        allowed.splice(index, 1);
        return false;
      });
      expect(remaining, `${type} sets a page-level max-width`).toEqual([]);
    }
  });

  it("keeps the one page frame full-width in the shell and AdminPage", () => {
    const adminPageSource = readFileSync(
      path.join(process.cwd(), "packages/client/src/admin/components/shared/AdminPage.tsx"),
      "utf8",
    );
    expect(adminPageSource).toContain("w-full");
    expect(adminPageSource).not.toMatch(/max-w-(?:xl|2xl|3xl|4xl|5xl|6xl|7xl|\[1600px\])/);

    const shellSource = readFileSync(
      path.join(process.cwd(), "packages/client/src/admin/components/shell/AdminShell.tsx"),
      "utf8",
    );
    expect(shellSource).toContain('data-admin-page-frame="full"');
  });
});
