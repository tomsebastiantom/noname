/**
 * Layout catalogue — the required layout keys, their owner, and their default specs.
 *
 * Product-owned keys are resolved from this module (one shared definition, never copied into an org).
 * Tenant-owned keys are materialized into an org as documents by provisioning / reconcile.
 *
 * The catalogue is exactly the required set. A key that is not listed here is treated as tenant-owned
 * and resolves from the org's documents (tenant-created layouts).
 */

import {
  COLLECTION_LAYOUT_KEY,
  HOME_LAYOUT_KEY,
  PRODUCT_DETAIL_LAYOUT_KEY,
  SEARCH_LAYOUT_KEY,
} from "./keys";

export { COLLECTION_LAYOUT_KEY, HOME_LAYOUT_KEY, PRODUCT_DETAIL_LAYOUT_KEY, SEARCH_LAYOUT_KEY };

import {
  accountCommunicationPrefsSpec,
  accountNotificationsSpec,
  accountSecuritySpec,
  adminAccountSecuritySpec,
  adminAccountSpec,
  adminAgentPolicySpec,
  adminAgentReviewSpec,
  adminAgentsSpec,
  adminAnalyticsSpec,
  adminAudiencesSpec,
  adminAuthSpec,
  adminContentSpec,
  adminFlagsSpec,
  adminFormsSpec,
  adminHomeSpec,
  adminIntegrationsSpec,
  adminLayoutSpec,
  adminLoginBrandingSpec,
  adminPagesSpec,
  adminPagesTreeSpec,
  adminPlatformSpec,
  adminReplaySpec,
  adminScopeSpec,
  adminShellSpec,
  adminSiteDomainSpec,
  adminTracesSpec,
  adminUsersSpec,
  adminWorkflowsSpec,
  formPageSpec,
  homeDefaultSpec,
  loginSpec,
  noAccessSpec,
  signupSpec,
  visualEditorShellSpec,
} from "./specs";

export {
  audiencesAdminLabels,
  authBarLabels,
  authCallbackLabels,
  authFlowLabels,
  contentAdminLabels,
  contentFieldLabels,
  editorComponentOverrideLabels,
  editorGateLabels,
  formAiLabels,
  formPageLabels,
  formPasswordGateLabels,
  formRetentionLabels,
  formSharePanelLabels,
  hostShellLabels,
  layoutDocumentLabels,
  logicEditorLabels,
  richTextEditorLabels,
  sessionReplayAdminLabels,
  siteDomainLabels,
  submissionBulkBarLabels,
  surfaceBoundaryLabels,
  visualEditorShellLabels,
} from "./labels";
export { type LayoutSpecValidation, validateLayoutSpec } from "./validate-spec";

export type LayoutOwner = "product" | "tenant";
export type LayoutSurface = "tenant" | "platform";

import { extensionAdminPanelEntries } from "@noname/extensions/admin-panels";
import type { LayoutPath } from "./routes";

/** Route identity and ids live with the catalogue that declares them, so `@noname/client` can derive its table. */
export type { AccountRouteId, AdminRouteId, LayoutPath } from "./routes";

// One home (CON-05): the union is the contract's. Imported for local use and re-exported so callers keep the same import path.
import type { LayoutRenderAs } from "@noname/contracts";

export type { LayoutRenderAs };

export interface LayoutDefault {
  key: string;
  owner: LayoutOwner;
  spec: Record<string, unknown>;
  renderAs: LayoutRenderAs;
  shellRef?: string;
  surfaces: readonly LayoutSurface[];
  /**
   * URLs this layout answers. The client's route table is derived from these, so a path and the layout that renders it
   * are declared once. A layout with no paths is reached without a URL of its own (shells, the storefront default and
   * the no-access fallback) or belongs to an org's documents.
   */
  paths?: readonly LayoutPath[];
  /**
   * Nav id these URLs light up in the shell (`ROUTE_TABLE` entries carry it as `navId`). Absent means the route's
   * admin/account id is the highlight — the common case, since an admin surface and its sidebar item share an id.
   */
  nav?: string;
  /**
   * The extension that supplies this panel. Absent for platform panels. The origin checks the org's installs before
   * serving the panel and the client hides its nav item when the extension is not installed.
   */
  requiresExtension?: string;
}

/** Bumped when the shared product UI changes in a way that matters to a running process. */
export const LAYOUT_CATALOGUE_VERSION = 2;

const shellRef = "admin_shell";

const PLATFORM_CATALOGUE: LayoutDefault[] = [
  {
    key: "login",
    owner: "product",
    spec: loginSpec,
    renderAs: "standalone",
    surfaces: ["tenant", "platform"],
    paths: [
      { path: "/login", requiresAuth: false },
      { path: "/auth/callback", requiresAuth: false },
    ],
  },
  {
    /**
     * Self-serve signup (G3).
     *
     * A **platform** surface only: it is where a person with no tenant becomes one, so it must not appear on a
     * customer's storefront host (where it would read as "create a second site from this one"). Product-owned
     * like `login`: every tenant's provisioning starts from the same page.
     */
    key: "signup",
    owner: "product",
    spec: signupSpec,
    renderAs: "standalone",
    surfaces: ["platform"],
    paths: [{ path: "/signup", requiresAuth: false }],
  },
  {
    key: HOME_LAYOUT_KEY,
    owner: "tenant",
    spec: homeDefaultSpec,
    renderAs: "standalone",
    surfaces: ["tenant"],
  },
  {
    key: "admin_shell",
    owner: "product",
    spec: adminShellSpec,
    renderAs: "shell",
    surfaces: ["tenant", "platform"],
  },
  {
    key: "visual_editor",
    owner: "product",
    spec: visualEditorShellSpec,
    renderAs: "shell",
    surfaces: ["tenant"],
  },
  {
    key: "no_access",
    owner: "product",
    spec: noAccessSpec,
    renderAs: "panel",
    shellRef,
    surfaces: ["tenant", "platform"],
  },
  {
    key: "admin_platform",
    owner: "product",
    spec: adminPlatformSpec,
    renderAs: "panel",
    shellRef,
    surfaces: ["platform"],
    paths: [{ path: "/admin/platform", requiresAuth: true, adminRouteId: "platform" }],
  },
  {
    key: "admin_auth",
    owner: "product",
    spec: adminAuthSpec,
    renderAs: "panel",
    shellRef,
    surfaces: ["tenant"],
    paths: [{ path: "/admin/settings/auth", requiresAuth: true, adminRouteId: "auth" }],
  },
  {
    key: "admin_integrations",
    owner: "product",
    spec: adminIntegrationsSpec,
    renderAs: "panel",
    shellRef,
    surfaces: ["tenant"],
    paths: [
      { path: "/admin/settings/integrations", requiresAuth: true, adminRouteId: "integrations" },
    ],
  },
  {
    key: "admin_flags",
    owner: "product",
    spec: adminFlagsSpec,
    renderAs: "panel",
    shellRef,
    surfaces: ["tenant"],
    paths: [{ path: "/admin/settings/flags", requiresAuth: true, adminRouteId: "flags" }],
  },
  {
    key: "form_page",
    owner: "product",
    spec: formPageSpec,
    renderAs: "standalone",
    surfaces: ["tenant"],
    // Canonical shareable URL for a published form: /f/<slug>. Public, standalone (no admin shell).
    paths: [{ path: "/f", prefix: true, requiresAuth: false }],
  },
  {
    key: "admin_forms",
    owner: "product",
    spec: adminFormsSpec,
    renderAs: "panel",
    shellRef,
    surfaces: ["tenant"],
    paths: [{ path: "/admin/forms", requiresAuth: true, adminRouteId: "forms" }],
  },
  {
    key: "admin_site_domain",
    owner: "product",
    spec: adminSiteDomainSpec,
    renderAs: "panel",
    shellRef,
    surfaces: ["tenant"],
    paths: [{ path: "/admin/settings/domain", requiresAuth: true, adminRouteId: "domain" }],
  },
  {
    key: "admin_workflows",
    owner: "product",
    spec: adminWorkflowsSpec,
    renderAs: "panel",
    shellRef,
    surfaces: ["tenant"],
    paths: [{ path: "/admin/workflows", requiresAuth: true, adminRouteId: "workflows" }],
  },
  {
    key: "admin_audiences",
    owner: "product",
    spec: adminAudiencesSpec,
    renderAs: "panel",
    shellRef,
    surfaces: ["tenant"],
    paths: [{ path: "/admin/settings/audiences", requiresAuth: true, adminRouteId: "audiences" }],
  },
  {
    key: "admin_replay",
    owner: "product",
    spec: adminReplaySpec,
    renderAs: "panel",
    shellRef,
    surfaces: ["tenant"],
    paths: [{ path: "/admin/settings/replay", requiresAuth: true, adminRouteId: "replay" }],
  },
  {
    key: "admin_traces",
    owner: "product",
    spec: adminTracesSpec,
    renderAs: "panel",
    shellRef,
    surfaces: ["tenant"],
    paths: [{ path: "/admin/settings/traces", requiresAuth: true, adminRouteId: "traces" }],
  },
  {
    key: "admin_analytics",
    owner: "product",
    spec: adminAnalyticsSpec,
    renderAs: "panel",
    shellRef,
    surfaces: ["tenant"],
    paths: [{ path: "/admin/settings/analytics", requiresAuth: true, adminRouteId: "analytics" }],
  },
  {
    key: "admin_scope",
    owner: "product",
    spec: adminScopeSpec,
    renderAs: "panel",
    shellRef,
    surfaces: ["tenant"],
    paths: [{ path: "/admin/settings/scope", requiresAuth: true, adminRouteId: "scope" }],
  },
  {
    key: "admin_users",
    owner: "product",
    spec: adminUsersSpec,
    renderAs: "panel",
    shellRef,
    surfaces: ["tenant"],
    paths: [{ path: "/admin/settings/users", requiresAuth: true, adminRouteId: "users" }],
  },
  {
    /**
     * The caller's own account page (L59, ADMIN-ACCESS §5.3): identity, role, openable areas, MFA state and the
     * self-service actions. Self-service, so it has its own admin route id and an explicit `{}` rule; the shell's
     * Account section links to it and to Account security.
     */
    key: "admin_account",
    owner: "product",
    spec: adminAccountSpec,
    renderAs: "panel",
    shellRef,
    surfaces: ["tenant"],
    paths: [{ path: "/admin/settings/account", requiresAuth: true, adminRouteId: "account" }],
  },
  {
    key: "admin_agents",
    owner: "product",
    spec: adminAgentsSpec,
    renderAs: "panel",
    shellRef,
    surfaces: ["tenant"],
    paths: [{ path: "/admin/settings/agents", requiresAuth: true, adminRouteId: "agents" }],
  },
  {
    /**
     * F4 G7 (L37): the draft review surface. A sibling of `/admin/settings/agents` rather than a bespoke route — D6: the
     * panel is a catalogue entry + spec. `nav: "agents"` keeps the sidebar item lit (the URL has no nav id of its own,
     * like `/admin/settings/security`).
     */
    key: "admin_agents_review",
    owner: "product",
    spec: adminAgentReviewSpec,
    renderAs: "panel",
    shellRef,
    surfaces: ["tenant"],
    nav: "agents",
    paths: [{ path: "/admin/settings/agents/review", requiresAuth: true }],
  },
  {
    /** F4 G5/G7 (L37): the per-agent policy and kill-switch surface, the review panel's sibling. */
    key: "admin_agents_policy",
    owner: "product",
    spec: adminAgentPolicySpec,
    renderAs: "panel",
    shellRef,
    surfaces: ["tenant"],
    nav: "agents",
    paths: [{ path: "/admin/settings/agents/policy", requiresAuth: true }],
  },
  {
    key: "admin_login",
    owner: "product",
    spec: adminLoginBrandingSpec,
    renderAs: "panel",
    shellRef,
    surfaces: ["tenant"],
    paths: [{ path: "/admin/settings/login", requiresAuth: true, adminRouteId: "login" }],
  },
  {
    key: "admin_account_security",
    owner: "product",
    spec: adminAccountSecuritySpec,
    renderAs: "panel",
    shellRef,
    surfaces: ["tenant"],
    // The shell's "Account security" link is its own nav id, not a settings-section item.
    nav: "account_security",
    paths: [{ path: "/admin/settings/security", requiresAuth: true }],
  },
  {
    key: "admin_content",
    owner: "product",
    spec: adminContentSpec,
    renderAs: "panel",
    shellRef,
    surfaces: ["tenant"],
    paths: [{ path: "/admin/content", prefix: true, requiresAuth: true, adminRouteId: "content" }],
  },
  {
    key: "admin_layout",
    owner: "product",
    spec: adminLayoutSpec,
    renderAs: "panel",
    shellRef,
    surfaces: ["tenant"],
    paths: [{ path: "/admin/layout", prefix: true, requiresAuth: true, adminRouteId: "layout" }],
  },
  {
    key: "admin_home",
    owner: "product",
    spec: adminHomeSpec,
    renderAs: "panel",
    shellRef,
    surfaces: ["tenant"],
    paths: [
      // The exact pair covers the bare home URL; the prefix entry keeps the long-standing startsWith("/admin")
      // behaviour for paths no route names (see `matchRoute` in the client).
      { path: "/admin", requiresAuth: true, adminRouteId: "home" },
      { path: "/admin/", requiresAuth: true, adminRouteId: "home" },
      { path: "/admin", prefix: true, requiresAuth: true, adminRouteId: "home" },
      // /account with no account page below it falls back to the admin home panel.
      { path: "/account", prefix: true, requiresAuth: true },
    ],
  },
  {
    key: "admin_pages",
    owner: "product",
    spec: adminPagesSpec,
    renderAs: "panel",
    shellRef,
    surfaces: ["tenant"],
    paths: [{ path: "/admin/pages", prefix: true, requiresAuth: true, adminRouteId: "pages" }],
  },
  {
    key: "admin_pages_tree",
    owner: "product",
    spec: adminPagesTreeSpec,
    renderAs: "panel",
    shellRef,
    surfaces: ["tenant"],
    paths: [{ path: "/admin/pages/tree", prefix: true, requiresAuth: true, adminRouteId: "pages" }],
  },
  {
    key: "account_security",
    owner: "product",
    spec: accountSecuritySpec,
    renderAs: "standalone",
    surfaces: ["tenant"],
    nav: "account_security",
    paths: [
      { path: "/account/security", prefix: true, requiresAuth: true, accountRouteId: "security" },
    ],
  },
  {
    key: "account_notifications",
    owner: "product",
    spec: accountNotificationsSpec,
    renderAs: "standalone",
    surfaces: ["tenant"],
    nav: "account_notifications",
    paths: [
      {
        path: "/account/notifications",
        prefix: true,
        requiresAuth: true,
        accountRouteId: "notifications",
      },
    ],
  },
  {
    key: "account_communication_preferences",
    owner: "product",
    spec: accountCommunicationPrefsSpec,
    renderAs: "standalone",
    surfaces: ["tenant"],
    nav: "account_communication_preferences",
    paths: [
      {
        path: "/account/communication-preferences",
        prefix: true,
        requiresAuth: true,
        accountRouteId: "preferences",
      },
    ],
  },
];

// Extension-owned admin panels join the catalogue from their own declarations. The panel owns its spec, labels,
// route, nav item and permission; adding one to an extension no longer edits this package.
const EXTENSION_CATALOGUE: LayoutDefault[] = extensionAdminPanelEntries().map(
  ({ extension, panel }) => ({
    key: panel.key,
    owner: "product",
    spec: panel.spec,
    renderAs: "panel",
    shellRef,
    surfaces: ["tenant"],
    paths: [
      {
        path: panel.path,
        ...(panel.prefix ? { prefix: true } : {}),
        requiresAuth: true,
        adminRouteId: panel.adminRouteId,
      },
    ],
    ...(panel.nav ? { nav: panel.nav.id } : {}),
    requiresExtension: extension,
  }),
);

export const LAYOUT_CATALOGUE: readonly LayoutDefault[] = [
  ...PLATFORM_CATALOGUE,
  ...EXTENSION_CATALOGUE,
];

const BY_KEY = new Map(LAYOUT_CATALOGUE.map((entry) => [entry.key, entry]));

export function layoutEntry(key: string): LayoutDefault | undefined {
  return BY_KEY.get(key);
}

/**
 * May an **org** own a layout document with this template name?
 *
 * One rule, three callers that used to answer separately: the reader (`layouts.resolve`), the writer (layout
 * service) and the housekeeping (`ensureLayoutDefaults`). Today the answer is yes only for keys that are not
 * build-owned — the tenant-owned catalogue keys (`home`) and tenant-created keys. A build-owned page (admin panels,
 * login, shells) ships with the app; an org row for one is a legacy leftover that reads ignore and writes refuse.
 *
 * A future "a store customises a built-in page" feature changes THIS answer (and the catalogue mark it reads), not
 * the three call sites.
 */
export function orgMayOwnLayout(templateName: string): boolean {
  return layoutEntry(templateName)?.owner !== "product";
}

export function entriesForSurface(surface: LayoutSurface): readonly LayoutDefault[] {
  return LAYOUT_CATALOGUE.filter((entry) => entry.surfaces.includes(surface));
}

export function tenantEntriesForSurface(surface: LayoutSurface): readonly LayoutDefault[] {
  return entriesForSurface(surface).filter((entry) => entry.owner === "tenant");
}
