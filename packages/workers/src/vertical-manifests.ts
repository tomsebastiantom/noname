import { registerAllVerticalManifests } from "@noname/verticals/manifests";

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
 * The list lives in `@noname/verticals/manifests` (`registerAllVerticalManifests`), not in this file:
 * the origin, the eval contract validator and the edge all name a vertical's vocabulary, and three
 * copies of that list is how the edge's copy went missing. Importing the manifests entrypoint keeps a
 * *declaration* in the edge bundle rather than a vertical's capability code.
 *
 * Called once at module load from `app.ts`; registration rejects an invalid declaration (and two
 * different manifests claiming one vertical id) at that point, so a broken declaration fails the
 * isolate's start instead of becoming a silent deny.
 */
export function registerEdgeVerticalManifests(): void {
  registerAllVerticalManifests();
}
