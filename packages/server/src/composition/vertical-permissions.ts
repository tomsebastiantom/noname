import { assertCapabilityPermissionReferences, PERMISSIONS } from "@noname/auth";
import { registerAllVerticalManifests } from "@noname/verticals/manifests";

/**
 * Register every vertical's permission manifest at boot (VER-03 item 7, RFC-VERTICAL-PERMISSIONS).
 *
 * This is the one call that turns each vertical's declaration into the authoritative vocabulary: the
 * validator rejects a key outside the vertical's namespace, a key that shadows a core permission, a
 * key another vertical owns, a role granting an undeclared permission, a role key that is not
 * namespaced, a declared permission no role grants, and a duplicate key. It fails closed, so an invalid
 * manifest is a deployment error rather than a silent deny at request time.
 *
 * `assertCapabilityPermissionReferences` is the second half: `@noname/auth`'s capability tables
 * reference `commerce:orders_view` statically, and until registration runs that reference owns nothing.
 * Order matters — register first, then assert.
 *
 * The list itself is `@noname/verticals/manifests` (`ALL_VERTICAL_MANIFESTS`), shared with the edge
 * (which may only assert declared role keys, D-001c) and the eval contract validator. One list, so a
 * vertical cannot be registered in one process and silently missing in another.
 *
 * Called from `createCommerceStaticManifest()` in `composition/commerce.ts`, which `bootstrap.ts`
 * invokes while it is still mounting routes, so every declaration is validated before the server
 * accepts traffic. A second vertical adds one line to the shared list; no kernel file changes.
 */
export function registerVerticalPermissions(): void {
  // The kernel union is the collision fence: a vertical may not shadow a core permission.
  registerAllVerticalManifests(Object.values(PERMISSIONS));
  assertCapabilityPermissionReferences();
}
