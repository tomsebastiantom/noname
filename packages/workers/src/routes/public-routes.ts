import { isPublicRoute } from "./route-manifest";

/**
 * Public route predicates.
 *
 * The table that used to live here (`PUBLIC_ROUTES` plus `isPublicGet`/`isPublicPost` aliases) is now part of the
 * single route manifest: one place decides whether a path skips the JWT requirement, whether it takes an optional
 * credential, where its org comes from and whether a client `orgId` is stripped (WRK-05).
 */
export { isPublicRoute };

/** Kept as a named predicate because the proxy reads as English with it. */
export function routeIsPublic(method: string, pathname: string): boolean {
  return isPublicRoute(method, pathname);
}
