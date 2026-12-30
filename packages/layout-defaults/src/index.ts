/**
 * Layout catalogue — the required layout keys, their owner, and their default specs.
 *
 * Product-owned keys are resolved from this module (one shared definition, never copied into an org).
 * Tenant-owned keys are materialized into an org as documents by provisioning / reconcile.
 *
 * The catalogue is exactly the required set. A key that is not listed here is treated as tenant-owned
 * and resolves from the org's documents (tenant-created layouts).
 *
 * Admin panels/routes are NOT in this catalogue: they are platform-owned `admin_panel` / `admin_route`
 * documents, resolved from the signed-in caller's server manifest (`GET /api/admin/manifest`). What
 * remains here is bootstrap/auth protocol, public storefront/account pages and the renderer shells
 * (`admin_shell`, `no_access`). There is deliberately no static admin path/nav fallback.
 */

import {
  COLLECTION_LAYOUT_KEY,
  HOME_LAYOUT_KEY,
  PRODUCT_DETAIL_LAYOUT_KEY,
  SEARCH_LAYOUT_KEY,
} from "./keys";

export {
  ACCESS_ROUTE_PATHS,
  AGENTS_ROUTE_PATHS,
  AI_ROUTE_PATHS,
  type AccessTabId,
  type AgentsTabId,
  activeAccessTab,
  activeAgentsTab,
} from "./routes";
export { COLLECTION_LAYOUT_KEY, HOME_LAYOUT_KEY, PRODUCT_DETAIL_LAYOUT_KEY, SEARCH_LAYOUT_KEY };

import {
  accountCommunicationPrefsSpec,
  accountNotificationsSpec,
  accountSecuritySpec,
  adminShellSpec,
  formPageSpec,
  homeDefaultSpec,
  loginSpec,
  noAccessSpec,
  signupSpec,
  visualEditorShellSpec,
} from "./specs";

export {
  type AdminShellLabelKey,
  accessAdminLabels,
  adminShellLabels,
  audiencesAdminLabels,
  authBarLabels,
  authCallbackLabels,
  authFlowLabels,
  contentAdminLabels,
  contentFieldLabels,
  displayLanguageLabels,
  editorComponentOverrideLabels,
  editorGateLabels,
  featureFlagsAdminLabels,
  formAiLabels,
  formPageLabels,
  formPasswordGateLabels,
  formRetentionLabels,
  formSharePanelLabels,
  hostShellLabels,
  layoutDocumentLabels,
  llmAiUsageAdminLabels,
  llmLimitsAdminLabels,
  llmSettingsLabels,
  logicEditorLabels,
  PLATFORM_INVITE_FAILED_NOTICE_TEMPLATE,
  PLATFORM_ONBOARDING_PATH,
  PLATFORM_REPAIR_TEMPLATES_FAILED_MESSAGE,
  PLATFORM_REPAIR_TEMPLATES_LABEL,
  PLATFORM_REPAIR_TEMPLATES_NOTICE_TEMPLATE,
  PLATFORM_TENANT_LANGUAGES_HREF_TEMPLATE,
  PLATFORM_TENANT_LIST_PATH,
  platformAdminFallbackLabels,
  platformLlmAdminLabels,
  platformOnboardingLabels,
  richTextEditorLabels,
  sessionsAdminLabels,
  siteDomainLabels,
  siteLocalesLabels,
  submissionBulkBarLabels,
  surfaceBoundaryLabels,
  visualEditorShellLabels,
  requestsAdminLabels,
} from "./labels";
export {
  type LayoutSpecValidation,
  type LayoutSpecValidationOptions,
  validateLayoutSpec,
} from "./validate-spec";

export type LayoutOwner = "product" | "tenant";
export type LayoutSurface = "tenant" | "platform";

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
   * URLs this layout answers. Only non-admin protocol/public pages declare paths here; admin URLs
   * come from published `admin_route` records and are matched on the client against the server
   * manifest. A layout with no paths is reached without a URL of its own (shells, the storefront
   * default and the no-access fallback) or belongs to an org's documents.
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
    /**
     * Admin chrome. Its nav items/labels are injected at render from the caller's server manifest;
     * this product shell only carries chrome copy and the renderer seam.
     */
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
    key: "form_page",
    owner: "product",
    spec: formPageSpec,
    renderAs: "standalone",
    surfaces: ["tenant"],
    // Canonical shareable URL for a published form: /f/<slug>. Public, standalone (no admin shell).
    paths: [{ path: "/f", prefix: true, requiresAuth: false }],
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

export const LAYOUT_CATALOGUE: readonly LayoutDefault[] = PLATFORM_CATALOGUE;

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
