import {
  ADMIN_ROUTE_PERMISSIONS,
  COMPONENT_PERMISSIONS,
  type PermissionRule,
  STAFF_PERMISSION_ANY,
} from "@noname/auth";
import type { AdminPanelDraft } from "@noname/contracts";
import { extensionAdminPanelEntries } from "@noname/extensions/admin-panels";
import {
  ACCESS_ROUTE_PATHS,
  AGENTS_ROUTE_PATHS,
  AI_ROUTE_PATHS,
  PLATFORM_ONBOARDING_PATH,
  PLATFORM_TENANT_LIST_PATH,
} from "@noname/layout-defaults";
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
  adminSessionsSpec,
  adminRequestsSpec,
  adminRoutesSpec,
  adminSiteDomainSpec,
  adminSiteLocalesSpec,
  adminWorkflowsEditorSpec,
  adminWorkflowsSpec,
} from "@noname/layout-defaults/specs";

/**
 * Canonical admin registry seed data.
 *
 * This module is the **seed-data** home for the old product-owned admin page definitions: the page
 * specs, labels and route metadata. It is imported only by the admin-registry seed runner
 * and its tests. The client/edge runtime no longer imports any path, title or navigation metadata
 * from here: after `pnpm seed:admin-registry` the published `admin_panel` / `admin_route` records
 * are the only source the manifest and the client router read.
 */

export type AdminPanelSeed = {
  key: string;
  seedKey: string;
  title: string;
  description: string | null;
  renderMode: "spec" | "capability";
  spec?: NonNullable<AdminPanelDraft["spec"]>;
  panelKey?: string;
  contentRefs: [];
  /**
   * Old label defaults that a newer seed revision intentionally replaced. A stored value
   * equal to `from` is migrated to the new seed value; tenant-customized copy is preserved.
   */
  labelMigrations?: readonly AdminLabelMigration[];
};

export type AdminLabelMigration = {
  elementId: string;
  prop: string;
  from: string;
};

export type AdminRouteSeed = {
  key: string;
  seedKey: string;
  path: string;
  panelKey: string;
  title: string;
  surface: "tenant" | "platform" | "both";
  requiredPermissions: string[];
  requiredAnyPermissions?: string[];
  requiredExtension?: string;
  system: boolean;
};

export const PLATFORM_ADMIN_ROUTES_MANAGER_PANEL_KEY = "platform_admin_routes_manager";
export const PLATFORM_ADMIN_ROUTES_MANAGER_PATH = "/admin/platform/admin-routes";
export const PLATFORM_ADMIN_ROUTES_MANAGER_PERMISSION = "platform:admin_routes_manage";
export const PLATFORM_LLM_PANEL_KEY = "admin_platform_llm";
export const PLATFORM_LLM_PATH = "/admin/platform/llm";
export const PLATFORM_ONBOARDING_PANEL_KEY = "admin_platform_onboarding";
export { PLATFORM_ONBOARDING_PATH };

// Personal display-language cards (M3; placement corrected 2026-12-24). The tenant card lives in
// the existing My account panel; the platform console has its own My account page that owns the
// page chrome and can host further personal account cards without new nav entries.
export const PLATFORM_ACCOUNT_PANEL_KEY = "admin_platform_account";
export const PLATFORM_ACCOUNT_PATH = "/admin/platform/account";
export const PLATFORM_ADMIN_LANGUAGE_SETTINGS_PANEL_KEY = "admin_platform_language_settings";
export const PLATFORM_ADMIN_LANGUAGE_SETTINGS_PATH = "/admin/platform/language-fallback";

type SpecElement = {
  type?: unknown;
  props?: Record<string, unknown>;
  children?: unknown;
};

/** First titled element in the root's child order — the same rule the shell uses for panel chrome. */
function panelChrome(spec: Record<string, unknown>): { title: string; description: string | null } {
  const elements = (spec.elements ?? {}) as Record<string, SpecElement>;
  const root = typeof spec.root === "string" ? spec.root : null;
  const visit = (
    id: string,
    seen: Set<string>,
  ): { title: string; description: string | null } | null => {
    if (seen.has(id)) return null;
    seen.add(id);
    const element = elements[id];
    if (!element) return null;
    const title = element.props?.title;
    if (typeof title === "string" && title.trim()) {
      const description = element.props?.description;
      return { title, description: typeof description === "string" ? description : null };
    }
    if (Array.isArray(element.children)) {
      for (const child of element.children) {
        if (typeof child !== "string") continue;
        const found = visit(child, seen);
        if (found) return found;
      }
    }
    return null;
  };
  if (!root) return { title: "Admin panel", description: null };
  return visit(root, new Set()) ?? { title: "Admin panel", description: null };
}

type AdminPanelSpec = NonNullable<AdminPanelDraft["spec"]>;

const ADMIN_SPECS: Record<string, Record<string, unknown>> = {
  admin_home: adminHomeSpec,
  admin_routes: adminRoutesSpec,
  admin_content: adminContentSpec,
  admin_forms: adminFormsSpec,
  admin_workflows: adminWorkflowsSpec,
  admin_workflows_editor: adminWorkflowsEditorSpec,
  admin_layout: adminLayoutSpec,
  admin_auth: adminAuthSpec,
  admin_integrations: adminIntegrationsSpec,
  admin_ai: adminAiSpec,
  admin_ai_limits: adminAiLimitsSpec,
  admin_ai_usage: adminAiUsageSpec,
  admin_flags: adminFlagsSpec,
  admin_site_domain: adminSiteDomainSpec,
  admin_site_locales: adminSiteLocalesSpec,
  admin_audiences: adminAudiencesSpec,
  admin_sessions: adminSessionsSpec,
  admin_errors: adminErrorsSpec,
  admin_requests: adminRequestsSpec,
  admin_analytics: adminAnalyticsSpec,
  admin_access: adminAccessSpec,
  admin_account: adminAccountSpec,
  admin_agents: adminAgentsSpec,
  admin_agents_create: adminAgentCreateSpec,
  admin_agents_review: adminAgentReviewSpec,
  admin_agents_access: adminAgentAccessSpec,
  admin_agents_runs: adminAgentRunsSpec,
  admin_agents_run: adminAgentRunSpec,
  admin_platform: adminPlatformSpec,
  admin_platform_onboarding: adminPlatformOnboardingSpec,
  admin_platform_llm: adminPlatformLlmSpec,
  admin_platform_account: adminPlatformAccountSpec,
  admin_platform_language_settings: adminPlatformLanguageSettingsSpec,
};

const LABEL_MIGRATIONS: Record<string, readonly AdminLabelMigration[]> = {
  admin_layout: [
    {
      elementId: "layoutAdmin",
      prop: "contentRefLabel",
      from: "contentRef (optional)",
    },
    {
      elementId: "layoutAdmin",
      prop: "contentRefHint",
      from: "Storefront templates only. Login/admin specs usually leave this empty.",
    },
    {
      elementId: "layoutAdmin",
      prop: "specJsonLabel",
      from: "json-render spec (JSON)",
    },
  ],
  admin_access: [
    {
      elementId: "people",
      prop: "objectAccessLabel",
      from: "Teams & folders",
    },
    {
      elementId: "people",
      prop: "objectAccessHint",
      from: "Object access is managed in Access → Folder access.",
    },
    {
      elementId: "people",
      prop: "accessEmptyLabel",
      from: "No team or folder access.",
    },
  ],
  admin_orders: [
    {
      elementId: "ordersAdmin",
      prop: "cancelConfirmLabel",
      from: "Cancel this order? This will not automatically issue a refund.",
    },
  ],
};

const extensionPanels = extensionAdminPanelEntries();
const extensionSpecs: Record<string, Record<string, unknown>> = Object.fromEntries(
  extensionPanels
    .filter(({ panel }) => panel.key === "admin_orders")
    .map(({ panel }) => [panel.key, panel.spec as AdminPanelSpec]),
);

function specPanel(key: string): AdminPanelSeed {
  const spec = (ADMIN_SPECS[key] ?? extensionSpecs[key]) as AdminPanelSpec | undefined;
  if (!spec) throw new Error(`admin registry seed: missing spec for panel ${key}`);
  const chrome = panelChrome(spec);
  return {
    key,
    seedKey: `admin_panel.${key}`,
    title: chrome.title,
    description: chrome.description,
    renderMode: "spec",
    spec,
    contentRefs: [],
    ...(LABEL_MIGRATIONS[key] ? { labelMigrations: LABEL_MIGRATIONS[key] } : {}),
  };
}

const PANEL_KEYS = [
  "admin_home",
  "admin_routes",
  "admin_content",
  "admin_forms",
  "admin_workflows",
  "admin_workflows_editor",
  "admin_layout",
  "admin_auth",
  "admin_integrations",
  "admin_ai",
  "admin_ai_limits",
  "admin_ai_usage",
  "admin_flags",
  "admin_site_domain",
  "admin_site_locales",
  "admin_audiences",
  "admin_sessions",
  "admin_errors",
  "admin_requests",
  "admin_analytics",
  "admin_access",
  "admin_account",
  "admin_agents",
  "admin_agents_create",
  "admin_agents_review",
  "admin_agents_access",
  "admin_agents_runs",
  "admin_agents_run",
  "admin_platform",
  "admin_platform_onboarding",
  "admin_platform_llm",
  "admin_platform_account",
  "admin_platform_language_settings",
  "admin_orders",
] as const;

/** All seeded panel records, including the reserved manager capability panel (UI lane owns its implementation). */
export const ADMIN_PANEL_SEEDS: readonly AdminPanelSeed[] = [
  ...PANEL_KEYS.map(specPanel),
  {
    key: PLATFORM_ADMIN_ROUTES_MANAGER_PANEL_KEY,
    seedKey: `admin_panel.${PLATFORM_ADMIN_ROUTES_MANAGER_PANEL_KEY}`,
    title: "Admin panels & routes",
    description: "Create, order, publish and archive the platform-owned admin routes and panels.",
    renderMode: "capability",
    panelKey: PLATFORM_ADMIN_ROUTES_MANAGER_PANEL_KEY,
    contentRefs: [],
  },
];

function permissionsFromRule(rule: PermissionRule | undefined): {
  requiredPermissions: string[];
  requiredAnyPermissions?: string[];
} {
  const all = [...new Set(rule?.all ?? [])].sort();
  const any = [...new Set(rule?.any ?? [])].sort();
  return {
    requiredPermissions: all,
    ...(any.length > 0 ? { requiredAnyPermissions: any } : {}),
  };
}

const ordersExtension = extensionPanels.find(({ panel }) => panel.key === "admin_orders");
if (!ordersExtension)
  throw new Error("admin registry seed: commerce orders admin panel not declared");

type RouteInput = {
  key: string;
  path: string;
  panelKey: string;
  title: string;
  surface: "tenant" | "platform" | "both";
  permissions?: string[];
  permissionsFrom?: PermissionRule;
  requiredExtension?: string;
  system?: boolean;
};

function routeFrom(input: RouteInput): AdminRouteSeed {
  const rule = input.permissionsFrom;
  const fromRule = rule ? permissionsFromRule(rule) : { requiredPermissions: [] };
  return {
    key: input.key,
    seedKey: `admin_route.${input.key}`,
    path: input.path,
    panelKey: input.panelKey,
    title: input.title,
    surface: input.surface,
    requiredPermissions: input.permissions ?? fromRule.requiredPermissions,
    ...(fromRule.requiredAnyPermissions
      ? { requiredAnyPermissions: fromRule.requiredAnyPermissions }
      : {}),
    ...(input.requiredExtension ? { requiredExtension: input.requiredExtension } : {}),
    system: input.system === true,
  };
}

const AUTH_ROUTE = ADMIN_ROUTE_PERMISSIONS.auth;
const ACCOUNT_ROUTE = ADMIN_ROUTE_PERMISSIONS.account;
const WORKFLOWS_ROUTE = ADMIN_ROUTE_PERMISSIONS.workflows;

/**
 * Every admin URL with its panel and surface, resolvable by direct URL. Menu membership is explicit
 * platform-org navigation content (see `navigation-menu-seed-data.ts`); routes carry no navigation
 * or presentation-order metadata.
 */
export const ADMIN_ROUTE_SEEDS: readonly AdminRouteSeed[] = [
  routeFrom({
    key: "home",
    path: "/admin",
    panelKey: "admin_home",
    title: "Dashboard",
    surface: "tenant",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.home,
  }),
  routeFrom({
    key: "routes",
    path: "/admin/routes",
    panelKey: "admin_routes",
    title: "Routes",
    surface: "tenant",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.pages,
  }),
  routeFrom({
    key: "routes.detail",
    path: "/admin/routes/:routeId",
    panelKey: "admin_routes",
    title: "Routes",
    surface: "tenant",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.pages,
  }),
  routeFrom({
    key: "content",
    path: "/admin/content",
    panelKey: "admin_content",
    title: "Content",
    surface: "tenant",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.content,
  }),
  routeFrom({
    key: "content.detail",
    path: "/admin/content/:contentType",
    panelKey: "admin_content",
    title: "Content",
    surface: "tenant",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.content,
  }),
  routeFrom({
    key: "forms",
    path: "/admin/forms",
    panelKey: "admin_forms",
    title: "Forms",
    surface: "tenant",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.forms,
  }),
  routeFrom({
    key: "workflows",
    path: "/admin/workflows",
    panelKey: "admin_workflows",
    title: "Workflows",
    surface: "tenant",
    permissionsFrom: WORKFLOWS_ROUTE,
  }),
  routeFrom({
    key: "workflows.editor",
    path: "/admin/workflows/:workflowId",
    panelKey: "admin_workflows_editor",
    title: "Workflows",
    surface: "tenant",
    permissionsFrom: WORKFLOWS_ROUTE,
  }),
  routeFrom({
    key: "layout",
    path: "/admin/layout",
    panelKey: "admin_layout",
    title: "Layouts",
    surface: "tenant",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.layout,
  }),
  routeFrom({
    key: "layout.detail",
    path: "/admin/layout/:templateName",
    panelKey: "admin_layout",
    title: "Layouts",
    surface: "tenant",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.layout,
  }),
  routeFrom({
    key: "orders",
    path: "/admin/orders",
    panelKey: "admin_orders",
    title: "Orders",
    surface: "tenant",
    permissionsFrom: ordersExtension.panel.permission,
    requiredExtension: "commerce",
  }),
  routeFrom({
    key: "orders.detail",
    path: "/admin/orders/:orderId",
    panelKey: "admin_orders",
    title: "Orders",
    surface: "tenant",
    permissionsFrom: ordersExtension.panel.permission,
    requiredExtension: "commerce",
  }),

  routeFrom({
    key: "auth",
    path: "/admin/settings/auth",
    panelKey: "admin_auth",
    title: "Auth settings",
    surface: "tenant",
    permissionsFrom: AUTH_ROUTE,
  }),
  routeFrom({
    key: "auth.login",
    path: "/admin/settings/login",
    panelKey: "admin_auth",
    title: "Auth settings",
    surface: "tenant",
    permissionsFrom: AUTH_ROUTE,
  }),
  routeFrom({
    key: "domain",
    path: "/admin/settings/domain",
    panelKey: "admin_site_domain",
    title: "Site domain",
    surface: "tenant",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.domain,
  }),
  routeFrom({
    key: "languages",
    path: "/admin/settings/languages",
    panelKey: "admin_site_locales",
    title: "Languages",
    surface: "tenant",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.languages,
  }),
  routeFrom({
    key: "integrations",
    path: "/admin/settings/integrations",
    panelKey: "admin_integrations",
    title: "Integrations",
    surface: "tenant",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.integrations,
  }),
  routeFrom({
    key: "ai",
    path: AI_ROUTE_PATHS.models,
    panelKey: "admin_ai",
    title: "Models",
    surface: "tenant",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.ai,
  }),
  routeFrom({
    key: "ai.limits",
    path: AI_ROUTE_PATHS.limits,
    panelKey: "admin_ai_limits",
    title: "Limits",
    surface: "tenant",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS["ai.limits"],
  }),
  routeFrom({
    key: "ai.usage",
    path: AI_ROUTE_PATHS.usage,
    panelKey: "admin_ai_usage",
    title: "AI usage",
    surface: "tenant",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS["ai.usage"],
  }),
  routeFrom({
    key: "access",
    path: ACCESS_ROUTE_PATHS.people,
    panelKey: "admin_access",
    title: "Access",
    surface: "tenant",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.access,
  }),
  routeFrom({
    key: "access.teams",
    path: ACCESS_ROUTE_PATHS.teams,
    panelKey: "admin_access",
    title: "Access",
    surface: "tenant",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.access,
  }),
  routeFrom({
    key: "access.folder",
    path: ACCESS_ROUTE_PATHS.folderAccess,
    panelKey: "admin_access",
    title: "Access",
    surface: "tenant",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.access,
  }),
  routeFrom({
    key: "users",
    path: ACCESS_ROUTE_PATHS.legacyPeople,
    panelKey: "admin_access",
    title: "Access",
    surface: "tenant",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.access,
  }),
  routeFrom({
    key: "scope",
    path: ACCESS_ROUTE_PATHS.legacyFolderAccess,
    panelKey: "admin_access",
    title: "Access",
    surface: "tenant",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.access,
  }),
  routeFrom({
    key: "agents",
    path: AGENTS_ROUTE_PATHS.agents,
    panelKey: "admin_agents",
    title: "Agents",
    surface: "tenant",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.agents,
  }),
  routeFrom({
    key: "agents.review",
    path: AGENTS_ROUTE_PATHS.review,
    panelKey: "admin_agents_review",
    title: "Draft reviews",
    surface: "tenant",
    permissionsFrom: COMPONENT_PERMISSIONS.AgentReviewQueue,
  }),
  routeFrom({
    key: "agents.access",
    path: AGENTS_ROUTE_PATHS.access,
    panelKey: "admin_agents_access",
    title: "Access",
    surface: "tenant",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.agents_access,
  }),
  routeFrom({
    key: "agents.runs",
    path: AGENTS_ROUTE_PATHS.runs,
    panelKey: "admin_agents_runs",
    title: "Run history",
    surface: "tenant",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.agents_runs,
  }),
  routeFrom({
    key: "agents.create",
    path: AGENTS_ROUTE_PATHS.create,
    panelKey: "admin_agents_create",
    title: "Create",
    surface: "tenant",
    permissionsFrom: COMPONENT_PERMISSIONS.AgentCreateComposer,
  }),
  routeFrom({
    key: "agents.run",
    path: AGENTS_ROUTE_PATHS.run,
    panelKey: "admin_agents_run",
    title: "Agent run",
    surface: "tenant",
    permissionsFrom: COMPONENT_PERMISSIONS.AgentRunWorkspace,
  }),
  routeFrom({
    key: "audiences",
    path: "/admin/settings/audiences",
    panelKey: "admin_audiences",
    title: "Audiences",
    surface: "tenant",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.audiences,
  }),

  routeFrom({
    key: "analytics",
    path: "/admin/settings/analytics",
    panelKey: "admin_analytics",
    title: "Analytics",
    surface: "tenant",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.analytics,
  }),
  routeFrom({
    key: "errors",
    path: "/admin/settings/errors",
    panelKey: "admin_errors",
    title: "Errors",
    surface: "tenant",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.errors,
  }),
  routeFrom({
    key: "flags",
    path: "/admin/settings/flags",
    panelKey: "admin_flags",
    title: "Feature flags",
    surface: "tenant",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.flags,
  }),
  routeFrom({
    key: "sessions",
    path: "/admin/settings/sessions",
    panelKey: "admin_sessions",
    title: "Sessions",
    surface: "tenant",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.sessions,
  }),
  routeFrom({
    key: "requests",
    path: "/admin/settings/requests",
    panelKey: "admin_requests",
    title: "Requests",
    surface: "tenant",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.requests,
  }),

  routeFrom({
    key: "account",
    path: "/admin/settings/account",
    panelKey: "admin_account",
    title: "My account",
    surface: "tenant",
    permissionsFrom: ACCOUNT_ROUTE,
  }),
  routeFrom({
    key: "account.security",
    path: "/admin/settings/security",
    panelKey: "admin_account",
    title: "My account",
    surface: "tenant",
    permissionsFrom: ACCOUNT_ROUTE,
  }),
  routeFrom({
    key: "platform.home",
    path: "/admin",
    panelKey: "admin_platform",
    title: "Admin platform console",
    surface: "platform",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.platform,
    system: true,
  }),
  routeFrom({
    key: "platform.legacy",
    path: PLATFORM_TENANT_LIST_PATH,
    panelKey: "admin_platform",
    title: "Tenants",
    surface: "platform",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.platform,
    system: true,
  }),
  routeFrom({
    key: "platform.onboarding",
    path: PLATFORM_ONBOARDING_PATH,
    panelKey: PLATFORM_ONBOARDING_PANEL_KEY,
    title: "Onboard a tenant",
    surface: "platform",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.platform_onboarding,
    system: true,
  }),
  routeFrom({
    key: "platform.admin-routes",
    path: PLATFORM_ADMIN_ROUTES_MANAGER_PATH,
    panelKey: PLATFORM_ADMIN_ROUTES_MANAGER_PANEL_KEY,
    title: "Admin panels & routes",
    surface: "platform",
    permissions: [PLATFORM_ADMIN_ROUTES_MANAGER_PERMISSION],
    system: true,
  }),
  routeFrom({
    key: "platform.llm",
    path: PLATFORM_LLM_PATH,
    panelKey: PLATFORM_LLM_PANEL_KEY,
    title: "Platform LLM",
    surface: "platform",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.platform_llm,
    system: true,
  }),
  routeFrom({
    key: "platform.account",
    path: PLATFORM_ACCOUNT_PATH,
    panelKey: PLATFORM_ACCOUNT_PANEL_KEY,
    title: "My account",
    surface: "platform",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.platform_account,
    system: true,
  }),
  routeFrom({
    key: "platform.language-fallback",
    path: PLATFORM_ADMIN_LANGUAGE_SETTINGS_PATH,
    panelKey: PLATFORM_ADMIN_LANGUAGE_SETTINGS_PANEL_KEY,
    title: "Admin fallback language",
    surface: "platform",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.platform_language_settings,
    system: true,
  }),
];

/**
 * Seed records retired in place by L165 (Sessions/Requests replace standalone Replay/Traces).
 * `seedAdminRegistry` archives these explicit seed keys in every organization it reconciles; a
 * re-seed therefore removes old routes, their navigation nodes and the now-unreferenced panels
 * instead of leaving dead definitions behind.
 */
export const RETIRED_ADMIN_ROUTE_SEED_KEYS = ["admin_route.replay", "admin_route.traces"] as const;
export const RETIRED_ADMIN_PANEL_SEED_KEYS = [
  "admin_panel.admin_replay",
  "admin_panel.admin_traces",
] as const;

/** The STAFF_PERMISSION_ANY fallback is re-exported here so a test can assert the home rule stayed intact. */
export const ADMIN_HOME_STAFF_ANY = STAFF_PERMISSION_ANY;
