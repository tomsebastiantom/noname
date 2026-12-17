import type { Spec } from "@json-render/core";
import {
  ADMIN_PANEL_CAPABILITIES,
  ADMIN_PANEL_CAPABILITY_KEYS,
  adminPanelCapabilityRequiredPermissions,
  type AdminManifestPanel,
  type AdminManifestRoute,
  isAdminPanelCapabilityAllowedOnSurface,
  isRegisteredAdminPanelCapability,
  type AdminPanelCapabilityKey,
} from "@noname/contracts";
import { platformAdminManagerLabels } from "@noname/layout-defaults/platform-admin-manager-labels";

export {
  ADMIN_PANEL_CAPABILITIES,
  ADMIN_PANEL_CAPABILITY_KEYS,
  adminPanelCapabilityRequiredPermissions,
  isAdminPanelCapabilityAllowedOnSurface,
  isRegisteredAdminPanelCapability,
  type AdminPanelCapabilityKey,
} from "@noname/contracts";

/**
 * Client-side capability registry and renderer mapping.
 *
 * The vocabulary comes from the shared `@noname/contracts` registry — the same object the server
 * validates — so the manager picker and the server cannot drift to a fake list. Every registered
 * capability must have a renderer here (`satisfies Record<AdminPanelCapabilityKey, string>`); a new
 * capability without a client implementation fails typecheck instead of becoming an unrenderable option.
 *
 * A manifest panel naming an unregistered capability, an incompatible route surface, or a capability
 * the signed-in caller lacks permission for resolves to `null` — the loader must show its explicit
 * unavailable state and must not fall back to a static route catalogue.
 */
export const ADMIN_PANEL_CAPABILITY_COMPONENTS = {
  platform_admin_routes_manager: "AdminRoutesManager",
} as const satisfies Record<AdminPanelCapabilityKey, string>;

export type AdminPanelCapabilityComponentType =
  (typeof ADMIN_PANEL_CAPABILITY_COMPONENTS)[AdminPanelCapabilityKey];

export function adminPanelCapabilityComponent(key: string): string | null {
  return Object.hasOwn(ADMIN_PANEL_CAPABILITY_COMPONENTS, key)
    ? ADMIN_PANEL_CAPABILITY_COMPONENTS[key as AdminPanelCapabilityKey]
    : null;
}

/** Route + effective session permissions needed to resolve a capability safely. */
export type AdminPanelCapabilityAccess = {
  /** The manifest route that references the panel (its surface gates platform-only capabilities). */
  route: Pick<AdminManifestRoute, "surface">;
  /** Effective permissions from the signed-in session; a capability's own permission is enforced here. */
  grantedPermissions: readonly string[] | ReadonlySet<string>;
};

/**
 * Build the renderer `Spec` for a manifest panel whose `renderMode` is `capability`.
 *
 * The manifest carries only the panel's title/description and capability key; flat copy comes from the
 * dedicated layout-defaults label module. Returns `null` for non-capability panels, unknown capability
 * keys, an incompatible route surface, or a caller who lacks the capability's required permission.
 */
export function adminPanelCapabilitySpec(
  panel: AdminManifestPanel,
  access: AdminPanelCapabilityAccess,
): Spec | null {
  if (panel.renderMode !== "capability" || panel.panelKey === undefined) return null;
  if (!isRegisteredAdminPanelCapability(panel.panelKey)) return null;
  const type = ADMIN_PANEL_CAPABILITY_COMPONENTS[panel.panelKey];
  if (!isAdminPanelCapabilityAllowedOnSurface(panel.panelKey, access.route.surface)) {
    return null;
  }
  const granted = new Set(access.grantedPermissions);
  if (
    !adminPanelCapabilityRequiredPermissions(panel.panelKey).every((permission) =>
      granted.has(permission),
    )
  ) {
    return null;
  }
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
