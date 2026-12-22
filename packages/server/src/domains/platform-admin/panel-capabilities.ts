/**
 * Server-facing view of the shared admin-panel capability registry.
 *
 * The definition moved to `@noname/contracts` so the server validator and the client renderer
 * registry consume the same keys, surface compatibility and permission metadata. This module is
 * the platform-admin domain's import seam; it deliberately owns no second list.
 */
export {
  ADMIN_PANEL_CAPABILITIES,
  ADMIN_PANEL_CAPABILITY_KEYS,
  type AdminPanelCapabilityKey,
  adminPanelCapabilityRequiredPermissions,
  isAdminPanelCapabilityAllowedOnSurface,
  isRegisteredAdminPanelCapability,
} from "@noname/contracts";
