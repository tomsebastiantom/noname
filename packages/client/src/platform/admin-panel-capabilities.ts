import type { Spec } from "@json-render/core";
import type { AdminManifestPanel, AdminManifestRoute } from "@noname/contracts";

/** Same access shape the finalized UI-lane capability resolver consumes. */
export type AdminPanelCapabilityAccess = {
  route: Pick<AdminManifestRoute, "surface">;
  grantedPermissions: readonly string[] | ReadonlySet<string>;
};

/**
 * Client-side capability-panel seam.
 *
 * The UI lane owns the concrete capability registry/resolver (shared `@noname/contracts` keys,
 * renderable capability map, surface + permission checks). This lane only consumes that seam for
 * `renderMode:"capability"` records. This branch carries no renderable capability, so it returns
 * null; the UI lane's finalized file with the same exported signature replaces this body at merge.
 * Pure seeded pages use `renderMode:"spec"` and never pass here.
 */
export function adminPanelCapabilitySpec(
  panel: AdminManifestPanel,
  access: AdminPanelCapabilityAccess,
): Spec | null {
  void panel;
  void access;
  return null;
}
