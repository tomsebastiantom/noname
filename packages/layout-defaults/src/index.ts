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
  adminAgentsSpec,
  adminAnalyticsSpec,
  adminAudiencesSpec,
  adminContentSpec,
  adminDashboardSpec,
  adminFlagsSpec,
  adminFormsSpec,
  adminHomeSpec,
  adminIntegrationsSpec,
  adminLayoutSpec,
  adminLoginBrandingSpec,
  adminOrdersSpec,
  adminPagesSpec,
  adminPagesTreeSpec,
  adminPlatformSpec,
  adminReplaySpec,
  adminScopeSpec,
  adminShellSpec,
  adminTracesSpec,
  adminUsersSpec,
  formPageSpec,
  homeDefaultSpec,
  loginSpec,
  noAccessSpec,
  visualEditorShellSpec,
} from "./specs";

export { type LayoutSpecValidation, validateLayoutSpec } from "./validate-spec";

export type LayoutOwner = "product" | "tenant";
export type LayoutSurface = "tenant" | "platform";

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
}

/** Bumped when the shared product UI changes in a way that matters to a running process. */
export const LAYOUT_CATALOGUE_VERSION = 1;

const shellRef = "admin_shell";

export const LAYOUT_CATALOGUE: readonly LayoutDefault[] = [
  {
    key: "login",
    owner: "product",
    spec: loginSpec,
    renderAs: "standalone",
    surfaces: ["tenant", "platform"],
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
  },
  {
    key: "admin_dashboard",
    owner: "product",
    spec: adminDashboardSpec,
    renderAs: "panel",
    shellRef,
    surfaces: ["tenant"],
  },
  {
    key: "admin_integrations",
    owner: "product",
    spec: adminIntegrationsSpec,
    renderAs: "panel",
    shellRef,
    surfaces: ["tenant"],
  },
  {
    key: "admin_flags",
    owner: "product",
    spec: adminFlagsSpec,
    renderAs: "panel",
    shellRef,
    surfaces: ["tenant"],
  },
  {
    key: "form_page",
    owner: "product",
    spec: formPageSpec,
    renderAs: "standalone",
    surfaces: ["tenant"],
  },
  {
    key: "admin_forms",
    owner: "product",
    spec: adminFormsSpec,
    renderAs: "panel",
    shellRef,
    surfaces: ["tenant"],
  },
  {
    key: "admin_audiences",
    owner: "product",
    spec: adminAudiencesSpec,
    renderAs: "panel",
    shellRef,
    surfaces: ["tenant"],
  },
  {
    key: "admin_replay",
    owner: "product",
    spec: adminReplaySpec,
    renderAs: "panel",
    shellRef,
    surfaces: ["tenant"],
  },
  {
    key: "admin_traces",
    owner: "product",
    spec: adminTracesSpec,
    renderAs: "panel",
    shellRef,
    surfaces: ["tenant"],
  },
  {
    key: "admin_analytics",
    owner: "product",
    spec: adminAnalyticsSpec,
    renderAs: "panel",
    shellRef,
    surfaces: ["tenant"],
  },
  {
    key: "admin_orders",
    owner: "product",
    spec: adminOrdersSpec,
    renderAs: "panel",
    shellRef,
    surfaces: ["tenant"],
  },
  {
    key: "admin_scope",
    owner: "product",
    spec: adminScopeSpec,
    renderAs: "panel",
    shellRef,
    surfaces: ["tenant"],
  },
  {
    key: "admin_users",
    owner: "product",
    spec: adminUsersSpec,
    renderAs: "panel",
    shellRef,
    surfaces: ["tenant"],
  },
  {
    key: "admin_agents",
    owner: "product",
    spec: adminAgentsSpec,
    renderAs: "panel",
    shellRef,
    surfaces: ["tenant"],
  },
  {
    key: "admin_login",
    owner: "product",
    spec: adminLoginBrandingSpec,
    renderAs: "panel",
    shellRef,
    surfaces: ["tenant"],
  },
  {
    key: "admin_account_security",
    owner: "product",
    spec: adminAccountSecuritySpec,
    renderAs: "panel",
    shellRef,
    surfaces: ["tenant"],
  },
  {
    key: "admin_content",
    owner: "product",
    spec: adminContentSpec,
    renderAs: "panel",
    shellRef,
    surfaces: ["tenant"],
  },
  {
    key: "admin_layout",
    owner: "product",
    spec: adminLayoutSpec,
    renderAs: "panel",
    shellRef,
    surfaces: ["tenant"],
  },
  {
    key: "admin_home",
    owner: "product",
    spec: adminHomeSpec,
    renderAs: "panel",
    shellRef,
    surfaces: ["tenant"],
  },
  {
    key: "admin_pages",
    owner: "product",
    spec: adminPagesSpec,
    renderAs: "panel",
    shellRef,
    surfaces: ["tenant"],
  },
  {
    key: "admin_pages_tree",
    owner: "product",
    spec: adminPagesTreeSpec,
    renderAs: "panel",
    shellRef,
    surfaces: ["tenant"],
  },
  {
    key: "account_security",
    owner: "product",
    spec: accountSecuritySpec,
    renderAs: "standalone",
    surfaces: ["tenant"],
  },
  {
    key: "account_notifications",
    owner: "product",
    spec: accountNotificationsSpec,
    renderAs: "standalone",
    surfaces: ["tenant"],
  },
  {
    key: "account_communication_preferences",
    owner: "product",
    spec: accountCommunicationPrefsSpec,
    renderAs: "standalone",
    surfaces: ["tenant"],
  },
];

const BY_KEY = new Map(LAYOUT_CATALOGUE.map((entry) => [entry.key, entry]));

export function layoutEntry(key: string): LayoutDefault | undefined {
  return BY_KEY.get(key);
}

export function entriesForSurface(surface: LayoutSurface): readonly LayoutDefault[] {
  return LAYOUT_CATALOGUE.filter((entry) => entry.surfaces.includes(surface));
}

export function tenantEntriesForSurface(surface: LayoutSurface): readonly LayoutDefault[] {
  return entriesForSurface(surface).filter((entry) => entry.owner === "tenant");
}
