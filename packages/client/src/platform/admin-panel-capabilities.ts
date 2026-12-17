import type { Spec } from "@json-render/core";
import type { AdminManifestPanel } from "@noname/contracts";
import { platformAdminManagerLabels } from "@noname/layout-defaults/platform-admin-manager-labels";

/**
 * Client-side panel-capability vocabulary and renderer mapping.
 *
 * The canonical capability registry is the server's
 * `packages/server/src/domains/platform-admin/panel-capabilities.ts`; this list mirrors its keys so the
 * manager's "capability" panel form can offer only registered capabilities. A test keeps them in sync.
 *
 * Only capabilities with a client implementation appear in `ADMIN_PANEL_CAPABILITY_COMPONENTS`. A manifest
 * panel naming anything else resolves to `null` — the loader must show its explicit unavailable state and
 * must not fall back to a static route catalogue.
 */
export const ADMIN_PANEL_CAPABILITY_KEYS = [
  "admin_home",
  "admin_routes",
  "admin_platform",
  "admin_auth",
  "admin_integrations",
  "admin_flags",
  "admin_forms",
  "admin_site_domain",
  "admin_workflows",
  "admin_workflows_editor",
  "admin_audiences",
  "admin_replay",
  "admin_traces",
  "admin_analytics",
  "admin_scope",
  "admin_users",
  "admin_account",
  "admin_agents",
  "admin_agents_review",
  "admin_agents_policy",
  "admin_content",
  "admin_layout",
  "platform_admin_routes_manager",
] as const;

export type AdminPanelCapabilityKey = (typeof ADMIN_PANEL_CAPABILITY_KEYS)[number];

export function isRegisteredAdminPanelCapability(
  key: string,
): key is AdminPanelCapabilityKey {
  return (ADMIN_PANEL_CAPABILITY_KEYS as readonly string[]).includes(key);
}

/** Capability key → json-render component type implemented in `admin/registry.ts`. */
export const ADMIN_PANEL_CAPABILITY_COMPONENTS = {
  platform_admin_routes_manager: "AdminRoutesManager",
} as const satisfies Record<string, string>;

export type AdminPanelCapabilityComponentType =
  (typeof ADMIN_PANEL_CAPABILITY_COMPONENTS)[keyof typeof ADMIN_PANEL_CAPABILITY_COMPONENTS];

export function adminPanelCapabilityComponent(key: string): string | null {
  return Object.hasOwn(ADMIN_PANEL_CAPABILITY_COMPONENTS, key)
    ? ADMIN_PANEL_CAPABILITY_COMPONENTS[key as keyof typeof ADMIN_PANEL_CAPABILITY_COMPONENTS]
    : null;
}

/**
 * Build the renderer `Spec` for a manifest panel whose `renderMode` is `capability`.
 *
 * The manifest carries only the panel's title/description and capability key; flat copy comes from the
 * dedicated layout-defaults label module. Returns `null` for unknown capability keys or non-capability
 * panels so the caller can show an explicit unavailable state instead of guessing a component.
 */
export function adminPanelCapabilitySpec(panel: AdminManifestPanel): Spec | null {
  if (panel.renderMode !== "capability" || panel.panelKey === undefined) return null;
  const type = adminPanelCapabilityComponent(panel.panelKey);
  if (!type) return null;
  return {
    root: "panel",
    elements: {
      panel: {
        type,
        props: {
          ...platformAdminManagerLabels,
          title: panel.title,
          description: panel.description,
        },
      },
    },
  };
}
