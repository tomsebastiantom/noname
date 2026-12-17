import type { AdminRouteSurface } from "./platform-admin";

/**
 * Registered platform-admin panel capabilities: the single vocabulary shared by the server
 * validator and the client renderer registry.
 *
 * A capability is code-owned infrastructure (unlike admin routes/panels, which are platform data).
 * Only capabilities with a real renderer belong here. Deployments cannot add names through a
 * service override: a route/panel may only use one of these keys, and the client maps every key to
 * an implementation (`ADMIN_PANEL_CAPABILITY_COMPONENTS` in the client).
 *
 * `surfaces` is the compatibility guard: a platform-only capability cannot be routed on a
 * `tenant` or `both` route. `requiredPermissions` is the capability's own permission requirement;
 * the client resolver evaluates it against the signed-in session's effective permissions.
 */
export const ADMIN_PANEL_CAPABILITIES = {
  platform_admin_routes_manager: {
    description: "Platform admin routes and panels manager",
    surfaces: ["platform"],
    requiredPermissions: ["platform:admin_routes_manage"],
  },
} as const satisfies Record<
  string,
  {
    description: string;
    surfaces: readonly AdminRouteSurface[];
    requiredPermissions: readonly string[];
  }
>;

export type AdminPanelCapabilityKey = keyof typeof ADMIN_PANEL_CAPABILITIES;

export const ADMIN_PANEL_CAPABILITY_KEYS = Object.keys(
  ADMIN_PANEL_CAPABILITIES,
) as AdminPanelCapabilityKey[];

export function isRegisteredAdminPanelCapability(
  key: string,
): key is AdminPanelCapabilityKey {
  return Object.hasOwn(ADMIN_PANEL_CAPABILITIES, key);
}

/** Whether the capability's declared route-surface family allows this route surface. */
export function isAdminPanelCapabilityAllowedOnSurface(
  key: string,
  surface: AdminRouteSurface,
): boolean {
  if (!isRegisteredAdminPanelCapability(key)) return false;
  return (ADMIN_PANEL_CAPABILITIES[key].surfaces as readonly AdminRouteSurface[]).includes(
    surface,
  );
}

/** The capability's own required permission keys; empty for an unknown capability. */
export function adminPanelCapabilityRequiredPermissions(key: string): readonly string[] {
  return isRegisteredAdminPanelCapability(key)
    ? ADMIN_PANEL_CAPABILITIES[key].requiredPermissions
    : [];
}
