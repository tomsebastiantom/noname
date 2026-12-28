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
  PLATFORM_ONBOARDING_PATH,
  PLATFORM_TENANT_LIST_PATH,
} from "@noname/layout-defaults";
import {
  adminAccessSpec,
  adminAccountSpec,
  adminAgentCreateSpec,
  adminAgentPolicySpec,
  adminAgentReviewSpec,
  adminAgentRunSpec,
  adminAgentsSpec,
  adminAiSpec,
  adminAnalyticsSpec,
  adminAudiencesSpec,
  adminAuthSpec,
  adminContentSpec,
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
  adminReplaySpec,
  adminRoutesSpec,
  adminSiteDomainSpec,
  adminSiteLocalesSpec,
  adminTracesSpec,
  adminWorkflowsEditorSpec,
  adminWorkflowsSpec,
} from "@noname/layout-defaults/specs";

/**
 * Canonical admin registry seed data.
 *
 * This module is the **seed-data** home for the old product-owned admin page definitions: the page
 * specs, labels and the route/nav metadata. It is imported only by the admin-registry seed runner
 * and its tests. The client/edge runtime no longer imports any path, title, section or nav list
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
  section: string;
  order: number;
  surface: "tenant" | "platform" | "both";
  requiredPermissions: string[];
  requiredAnyPermissions?: string[];
  requiredExtension?: string;
  nav: boolean;
  /** Route lives in the top-bar profile menu, not the sidebar. */
  profileMenu?: boolean;
  icon: string | null;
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
  admin_flags: adminFlagsSpec,
  admin_site_domain: adminSiteDomainSpec,
  admin_site_locales: adminSiteLocalesSpec,
  admin_audiences: adminAudiencesSpec,
  admin_replay: adminReplaySpec,
  admin_traces: adminTracesSpec,
  admin_analytics: adminAnalyticsSpec,
  admin_access: adminAccessSpec,
  admin_account: adminAccountSpec,
  admin_agents: adminAgentsSpec,
  admin_agents_create: adminAgentCreateSpec,
  admin_agents_review: adminAgentReviewSpec,
  admin_agents_policy: adminAgentPolicySpec,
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
  admin_agents_policy: [
    {
      elementId: "agentPolicyForm",
      prop: "killSwitchUpdatedColumnHeader",
      from: "Changed",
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
  "admin_flags",
  "admin_site_domain",
  "admin_site_locales",
  "admin_audiences",
  "admin_replay",
  "admin_traces",
  "admin_analytics",
  "admin_access",
  "admin_account",
  "admin_agents",
  "admin_agents_create",
  "admin_agents_review",
  "admin_agents_policy",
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
  section: string;
  order: number;
  surface: "tenant" | "platform" | "both";
  permissions?: string[];
  permissionsFrom?: PermissionRule;
  requiredExtension?: string;
  nav?: boolean;
  profileMenu?: boolean;
  system?: boolean;
  icon?: string;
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
    section: input.section,
    order: input.order,
    surface: input.surface,
    requiredPermissions: input.permissions ?? fromRule.requiredPermissions,
    ...(fromRule.requiredAnyPermissions
      ? { requiredAnyPermissions: fromRule.requiredAnyPermissions }
      : {}),
    ...(input.requiredExtension ? { requiredExtension: input.requiredExtension } : {}),
    nav: input.nav !== false,
    ...(input.profileMenu ? { profileMenu: true } : {}),
    icon: input.icon ?? null,
    system: input.system === true,
  };
}

const AUTH_ROUTE = ADMIN_ROUTE_PERMISSIONS.auth;
const ACCOUNT_ROUTE = ADMIN_ROUTE_PERMISSIONS.account;
const WORKFLOWS_ROUTE = ADMIN_ROUTE_PERMISSIONS.workflows;

/**
 * Every legacy admin URL, with the same panel/spec it rendered before the cutover. `nav:false`
 * records keep detail URLs and aliases resolvable without adding duplicate sidebar items.
 */
export const ADMIN_ROUTE_SEEDS: readonly AdminRouteSeed[] = [
  routeFrom({
    key: "home",
    path: "/admin",
    panelKey: "admin_home",
    title: "Dashboard",
    section: "Navigation",
    icon: "home",
    order: 10,
    surface: "tenant",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.home,
  }),
  routeFrom({
    key: "routes",
    path: "/admin/routes",
    panelKey: "admin_routes",
    title: "Routes",
    section: "Navigation",
    icon: "route",
    order: 20,
    surface: "tenant",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.pages,
  }),
  routeFrom({
    key: "routes.detail",
    path: "/admin/routes/:routeId",
    panelKey: "admin_routes",
    title: "Routes",
    section: "Navigation",
    order: 21,
    surface: "tenant",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.pages,
    nav: false,
  }),
  routeFrom({
    key: "content",
    path: "/admin/content",
    panelKey: "admin_content",
    title: "Content",
    section: "Navigation",
    icon: "content",
    order: 30,
    surface: "tenant",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.content,
  }),
  routeFrom({
    key: "content.detail",
    path: "/admin/content/:contentType",
    panelKey: "admin_content",
    title: "Content",
    section: "Navigation",
    order: 31,
    surface: "tenant",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.content,
    nav: false,
  }),
  routeFrom({
    key: "forms",
    path: "/admin/forms",
    panelKey: "admin_forms",
    title: "Forms",
    section: "Navigation",
    icon: "form",
    order: 40,
    surface: "tenant",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.forms,
  }),
  routeFrom({
    key: "workflows",
    path: "/admin/workflows",
    panelKey: "admin_workflows",
    title: "Workflows",
    section: "Navigation",
    icon: "workflow",
    order: 50,
    surface: "tenant",
    permissionsFrom: WORKFLOWS_ROUTE,
  }),
  routeFrom({
    key: "workflows.editor",
    path: "/admin/workflows/:workflowId",
    panelKey: "admin_workflows_editor",
    title: "Workflows",
    section: "Navigation",
    order: 51,
    surface: "tenant",
    permissionsFrom: WORKFLOWS_ROUTE,
    nav: false,
  }),
  routeFrom({
    key: "layout",
    path: "/admin/layout",
    panelKey: "admin_layout",
    title: "Layouts",
    section: "Navigation",
    icon: "layout",
    order: 60,
    surface: "tenant",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.layout,
  }),
  routeFrom({
    key: "layout.detail",
    path: "/admin/layout/:templateName",
    panelKey: "admin_layout",
    title: "Layouts",
    section: "Navigation",
    order: 61,
    surface: "tenant",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.layout,
    nav: false,
  }),
  routeFrom({
    key: "orders",
    path: "/admin/orders",
    panelKey: "admin_orders",
    title: "Orders",
    section: "Navigation",
    icon: "order",
    order: 70,
    surface: "tenant",
    permissionsFrom: ordersExtension.panel.permission,
    requiredExtension: "commerce",
  }),
  routeFrom({
    key: "orders.detail",
    path: "/admin/orders/:orderId",
    panelKey: "admin_orders",
    title: "Orders",
    section: "Navigation",
    order: 71,
    surface: "tenant",
    permissionsFrom: ordersExtension.panel.permission,
    requiredExtension: "commerce",
    nav: false,
  }),

  routeFrom({
    key: "auth",
    path: "/admin/settings/auth",
    panelKey: "admin_auth",
    title: "Auth settings",
    section: "Settings",
    icon: "auth",
    order: 100,
    surface: "tenant",
    permissionsFrom: AUTH_ROUTE,
  }),
  routeFrom({
    key: "auth.login",
    path: "/admin/settings/login",
    panelKey: "admin_auth",
    title: "Auth settings",
    section: "Settings",
    order: 101,
    surface: "tenant",
    permissionsFrom: AUTH_ROUTE,
    nav: false,
  }),
  routeFrom({
    key: "domain",
    path: "/admin/settings/domain",
    panelKey: "admin_site_domain",
    title: "Site domain",
    section: "Settings",
    icon: "domain",
    order: 110,
    surface: "tenant",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.domain,
  }),
  routeFrom({
    key: "languages",
    path: "/admin/settings/languages",
    panelKey: "admin_site_locales",
    title: "Languages",
    section: "Settings",
    icon: "language",
    order: 105,
    surface: "tenant",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.languages,
  }),
  routeFrom({
    key: "integrations",
    path: "/admin/settings/integrations",
    panelKey: "admin_integrations",
    title: "Integrations",
    section: "Settings",
    icon: "integration",
    order: 120,
    surface: "tenant",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.integrations,
  }),
  routeFrom({
    key: "ai",
    path: "/admin/settings/ai",
    panelKey: "admin_ai",
    title: "AI & LLM",
    section: "AI",
    icon: "ai",
    order: 170,
    surface: "tenant",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.ai,
  }),
  routeFrom({
    key: "access",
    path: ACCESS_ROUTE_PATHS.people,
    panelKey: "admin_access",
    title: "Access",
    section: "Settings",
    icon: "access",
    order: 130,
    surface: "tenant",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.access,
  }),
  routeFrom({
    key: "access.teams",
    path: ACCESS_ROUTE_PATHS.teams,
    panelKey: "admin_access",
    title: "Access",
    section: "Settings",
    order: 131,
    surface: "tenant",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.access,
    nav: false,
  }),
  routeFrom({
    key: "access.folder",
    path: ACCESS_ROUTE_PATHS.folderAccess,
    panelKey: "admin_access",
    title: "Access",
    section: "Settings",
    order: 132,
    surface: "tenant",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.access,
    nav: false,
  }),
  routeFrom({
    key: "users",
    path: ACCESS_ROUTE_PATHS.legacyPeople,
    panelKey: "admin_access",
    title: "Access",
    section: "Settings",
    order: 133,
    surface: "tenant",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.access,
    nav: false,
  }),
  routeFrom({
    key: "scope",
    path: ACCESS_ROUTE_PATHS.legacyFolderAccess,
    panelKey: "admin_access",
    title: "Access",
    section: "Settings",
    order: 134,
    surface: "tenant",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.access,
    nav: false,
  }),
  routeFrom({
    key: "agents",
    path: "/admin/settings/agents",
    panelKey: "admin_agents",
    title: "Agents",
    section: "AI",
    icon: "agent",
    order: 180,
    surface: "tenant",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.agents,
  }),
  routeFrom({
    key: "agents.review",
    path: "/admin/settings/agents/review",
    panelKey: "admin_agents_review",
    title: "Agents",
    section: "AI",
    order: 181,
    surface: "tenant",
    permissionsFrom: COMPONENT_PERMISSIONS.AgentReviewQueue,
    nav: false,
  }),
  routeFrom({
    key: "agents.policy",
    path: "/admin/settings/agents/policy",
    panelKey: "admin_agents_policy",
    title: "Agents",
    section: "AI",
    order: 182,
    surface: "tenant",
    permissionsFrom: COMPONENT_PERMISSIONS.AgentPolicyForm,
    nav: false,
  }),
  routeFrom({
    key: "agents.create",
    path: "/admin/agents/create",
    panelKey: "admin_agents_create",
    title: "Create with AI",
    section: "AI",
    order: 183,
    surface: "tenant",
    permissionsFrom: COMPONENT_PERMISSIONS.AgentCreateComposer,
    nav: false,
  }),
  routeFrom({
    key: "agents.run",
    path: "/admin/agents/runs/:runId",
    panelKey: "admin_agents_run",
    title: "Agent run",
    section: "AI",
    order: 184,
    surface: "tenant",
    permissionsFrom: COMPONENT_PERMISSIONS.AgentRunWorkspace,
    nav: false,
  }),
  routeFrom({
    key: "audiences",
    path: "/admin/settings/audiences",
    panelKey: "admin_audiences",
    title: "Audiences",
    section: "Settings",
    icon: "audience",
    order: 160,
    surface: "tenant",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.audiences,
  }),

  routeFrom({
    key: "analytics",
    path: "/admin/settings/analytics",
    panelKey: "admin_analytics",
    title: "Analytics",
    section: "Observability",
    icon: "analytics",
    order: 200,
    surface: "tenant",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.analytics,
  }),
  routeFrom({
    key: "flags",
    path: "/admin/settings/flags",
    panelKey: "admin_flags",
    title: "Feature flags",
    section: "Observability",
    icon: "flag",
    order: 210,
    surface: "tenant",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.flags,
  }),
  routeFrom({
    key: "replay",
    path: "/admin/settings/replay",
    panelKey: "admin_replay",
    title: "Session replay",
    section: "Observability",
    icon: "replay",
    order: 220,
    surface: "tenant",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.replay,
  }),
  routeFrom({
    key: "traces",
    path: "/admin/settings/traces",
    panelKey: "admin_traces",
    title: "Traces",
    section: "Observability",
    icon: "trace",
    order: 230,
    surface: "tenant",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.traces,
  }),

  routeFrom({
    key: "account",
    path: "/admin/settings/account",
    panelKey: "admin_account",
    title: "My account",
    section: "Account",
    icon: "account",
    order: 300,
    surface: "tenant",
    permissionsFrom: ACCOUNT_ROUTE,
    profileMenu: true,
  }),
  routeFrom({
    key: "account.security",
    path: "/admin/settings/security",
    panelKey: "admin_account",
    title: "My account",
    section: "Account",
    order: 301,
    surface: "tenant",
    permissionsFrom: ACCOUNT_ROUTE,
    nav: false,
  }),
  routeFrom({
    key: "platform.home",
    path: "/admin",
    panelKey: "admin_platform",
    title: "Admin platform console",
    section: "Platform",
    icon: "platform",
    order: 10,
    surface: "platform",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.platform,
    system: true,
  }),
  routeFrom({
    key: "platform.legacy",
    path: PLATFORM_TENANT_LIST_PATH,
    panelKey: "admin_platform",
    title: "Tenants",
    section: "Platform",
    order: 11,
    surface: "platform",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.platform,
    nav: false,
    system: true,
  }),
  routeFrom({
    key: "platform.onboarding",
    path: PLATFORM_ONBOARDING_PATH,
    panelKey: PLATFORM_ONBOARDING_PANEL_KEY,
    title: "Onboard a tenant",
    section: "Platform",
    order: 15,
    surface: "platform",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.platform_onboarding,
    nav: false,
    system: true,
  }),
  routeFrom({
    key: "platform.admin-routes",
    path: PLATFORM_ADMIN_ROUTES_MANAGER_PATH,
    panelKey: PLATFORM_ADMIN_ROUTES_MANAGER_PANEL_KEY,
    title: "Admin panels & routes",
    section: "Platform",
    icon: "panels",
    order: 20,
    surface: "platform",
    permissions: [PLATFORM_ADMIN_ROUTES_MANAGER_PERMISSION],
    system: true,
  }),
  routeFrom({
    key: "platform.llm",
    path: PLATFORM_LLM_PATH,
    panelKey: PLATFORM_LLM_PANEL_KEY,
    title: "Platform LLM",
    section: "Platform",
    icon: "ai",
    order: 30,
    surface: "platform",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.platform_llm,
    system: true,
  }),
  routeFrom({
    key: "platform.account",
    path: PLATFORM_ACCOUNT_PATH,
    panelKey: PLATFORM_ACCOUNT_PANEL_KEY,
    title: "My account",
    section: "Account",
    icon: "account",
    order: 60,
    surface: "platform",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.platform_account,
    system: true,
    profileMenu: true,
  }),
  routeFrom({
    key: "platform.language-fallback",
    path: PLATFORM_ADMIN_LANGUAGE_SETTINGS_PATH,
    panelKey: PLATFORM_ADMIN_LANGUAGE_SETTINGS_PANEL_KEY,
    title: "Admin fallback language",
    section: "Platform",
    icon: "language",
    order: 50,
    surface: "platform",
    permissionsFrom: ADMIN_ROUTE_PERMISSIONS.platform_language_settings,
    system: true,
  }),
];

/** The STAFF_PERMISSION_ANY fallback is re-exported here so a test can assert the home rule stayed intact. */
export const ADMIN_HOME_STAFF_ANY = STAFF_PERMISSION_ANY;
