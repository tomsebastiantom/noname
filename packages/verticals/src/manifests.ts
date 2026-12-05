import { registerVerticalManifest, type VerticalManifest } from "@noname/auth";
import { commerceManifest } from "./commerce/manifest";

/**
 * Every vertical manifest this repository ships, in **one** list (D-001c).
 *
 * The registry that `isVerticalRole` and `verticalPermissionsForRoleKeys` read is per process, and every
 * process that names a vertical's vocabulary has to populate it: the origin (projection), the edge (which
 * may only assert a role key a manifest declares), the eval contract validator. Three hand-written
 * `registerVerticalManifest(commerceManifest)` calls were three lists, and missing the edge's list is
 * exactly the failure mode D-001c fixes — the filter finds no declaration and silently drops the key.
 * The declarations are therefore enumerated here once, next to the manifests they name, and every
 * consumer calls this function.
 *
 * Adding a vertical: one import and one array entry. A new manifest that is not listed is caught by
 * `manifests.test.ts`, which asserts the list covers the package's exports and that registering it makes
 * every declared role key `isVerticalRole`.
 */
export const ALL_VERTICAL_MANIFESTS: readonly VerticalManifest[] = Object.freeze([
  commerceManifest,
]);

/**
 * Register every vertical manifest, once, before the process accepts traffic.
 *
 * `corePermissions` is the collision fence (a vertical may not shadow a core permission); the default is
 * `@noname/auth`'s own `Object.values(PERMISSIONS)`, so passing it is only for callers that already hold
 * the constant. Registration is idempotent per manifest object, so a re-entered composition or a test
 * that registers and then imports a consumer cannot fail spuriously.
 *
 * Fails closed: an invalid manifest (or two different manifests claiming one vertical id) throws here,
 * which is a deployment error rather than a silent deny at request time.
 */
export function registerAllVerticalManifests(
  corePermissions?: Iterable<string>,
): readonly VerticalManifest[] {
  return ALL_VERTICAL_MANIFESTS.map((manifest) =>
    corePermissions === undefined
      ? registerVerticalManifest(manifest)
      : registerVerticalManifest(manifest, corePermissions),
  );
}
