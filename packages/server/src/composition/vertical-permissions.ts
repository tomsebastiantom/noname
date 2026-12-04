import {
  assertCapabilityPermissionReferences,
  PERMISSIONS,
  registerVerticalManifest,
} from "@noname/auth";
import { commerceManifest } from "@noname/verticals/commerce";

/**
 * Register every vertical's permission manifest at boot (VER-03 item 7, RFC-VERTICAL-PERMISSIONS).
 *
 * This is the one call that turns a vertical's declaration into the authoritative vocabulary: the
 * validator rejects a key outside the vertical's namespace, a key that shadows a core permission, a
 * key another vertical owns, a role granting an undeclared permission, a role key that is not
 * namespaced, a declared permission no role grants, and a duplicate key. It fails closed, so an invalid
 * manifest is a deployment error rather than a silent deny at request time.
 *
 * The second half is the projection check: `@noname/auth`'s capability tables reference
 * `commerce:orders_view` statically, and until this runs that reference owns nothing. Order matters —
 * register first, then assert.
 *
 * Called from `createCommerceStaticManifest()` in `composition/commerce.ts`, which `bootstrap.ts` invokes
 * while it is still mounting routes, so every declaration is validated before the server accepts traffic.
 * A second vertical adds one line here; no kernel file changes for its vocabulary.
 */
export function registerVerticalPermissions(): void {
  // The kernel union is the collision fence: a vertical may not shadow a core permission.
  registerVerticalManifest(commerceManifest, Object.values(PERMISSIONS));
  assertCapabilityPermissionReferences();
}
