import type { Spec } from "@json-render/core";
import type { AdminManifestPanel } from "@noname/contracts";

/**
 * Client-side capability-panel seam.
 *
 * The UI lane owns the concrete capability registry and manager-panel renderer. This lane only
 * consumes that seam for `renderMode:"capability"` records: a capability the client build can
 * render returns its JSON-render `Spec`; anything else returns null so the caller shows an
 * explicit unavailable state. Pure seeded pages use `renderMode:"spec"` and never pass here.
 *
 * This branch carries no renderable capability. When the manager UI lands, its
 * `adminPanelCapabilities.ts` implementation replaces this body with the same
 * `adminPanelCapabilitySpec(panel)` signature (and registers `platform_admin_routes_manager`).
 */
export function adminPanelCapabilitySpec(panel: AdminManifestPanel): Spec | null {
  void panel;
  return null;
}
