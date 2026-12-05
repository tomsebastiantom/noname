import { registerVerticalManifest } from "@noname/auth";
import { commerceManifest } from "@noname/verticals/commerce/manifest";

/**
 * The vertical declarations the edge must know before it can assert a role key (D-001c).
 *
 * The edge asserts **role keys**, not permissions, and `verticalRoleKeysFromJwt` carries only keys a
 * registered vertical manifest declares (`isVerticalRole`). Registration is per process, so the edge —
 * not only the origin — registers the verticals whose roles it is allowed to carry. Without this the
 * filter has no declarations to match and a vertical grant is dropped at exactly the boundary
 * D-001c fixes, which is what happened while only the origin registered (`composition/
 * vertical-permissions.ts`): the origin could project a vertical surface from a key that never
 * arrived.
 *
 * The manifest is imported through its own subpath so the edge bundle carries a *declaration*, not a
 * vertical's capability code. Adding a vertical is one import and one line here, the same shape as the
 * origin's `registerVerticalPermissions`; keeping both lists in code (not env) means a rename is a
 * diff and an unreviewed key cannot be asserted by configuration.
 *
 * Called once at module load from `app.ts`; `registerVerticalManifest` rejects an invalid declaration
 * (and two different manifests claiming one vertical id) at that point, so a broken declaration fails
 * the isolate's start instead of becoming a silent deny.
 */
export function registerEdgeVerticalManifests(): void {
  registerVerticalManifest(commerceManifest);
}
