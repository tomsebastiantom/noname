/**
 * Registered admin panel capabilities.
 *
 * This is the platform-admin domain's own explicit vocabulary: a `renderMode: "capability"` panel
 * names one of these server-reviewed panel implementations, which renders a component/action set
 * that already exists in code. It is deliberately **not** derived from `LAYOUT_CATALOGUE` (whose
 * static admin route entries are removed in the client cutover). A deployment may register extra
 * capabilities through `PlatformAdminServiceDeps.isKnownPanelKey`; names are never executable code.
 */
export const ADMIN_PANEL_CAPABILITIES = Object.freeze({
  admin_home: "Admin landing panel",
  admin_routes: "Tenant routing manager",
  admin_platform: "Platform tenant console",
  admin_auth: "Tenant authentication settings",
  admin_integrations: "Tenant integrations settings",
  admin_flags: "Feature flag manager",
  admin_forms: "Forms manager",
  admin_site_domain: "Tenant site-domain settings",
  admin_workflows: "Workflow manager",
  admin_workflows_editor: "Workflow editor",
  admin_audiences: "Audience manager",
  admin_replay: "Session replay viewer",
  admin_traces: "Trace viewer",
  admin_analytics: "Analytics overview",
  admin_scope: "Scope and team manager",
  admin_users: "Team users manager",
  admin_account: "Caller account settings",
  admin_agents: "Agents manager",
  admin_agents_review: "Agent draft review",
  admin_agents_policy: "Agent policy settings",
  admin_content: "Tenant content manager",
  admin_layout: "Layout manager",
  platform_admin_routes_manager: "Platform admin routes and panels manager",
} satisfies Record<string, string>);

export type AdminPanelCapabilityKey = keyof typeof ADMIN_PANEL_CAPABILITIES;

export function isRegisteredAdminPanelCapability(
  key: string,
): key is AdminPanelCapabilityKey {
  return Object.hasOwn(ADMIN_PANEL_CAPABILITIES, key);
}
