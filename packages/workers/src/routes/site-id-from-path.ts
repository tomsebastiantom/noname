import { policyFor, type RoutePolicy, siteIdFromPolicy } from "./route-manifest";

/**
 * `/api/edge/schema/:siteId`, `/api/tenants/:siteId/…`, `/api/auth/:siteId/…` — the tenant segment.
 *
 * Derived from the route manifest instead of three hand-split shapes, so a path that declares its org comes from
 * the path cannot be missed here (WRK-05).
 */
export function siteIdFromPath(pathname: string): string {
  for (const method of ["GET", "POST"] as const) {
    const policy: RoutePolicy | null = policyFor(method, pathname);
    if (policy?.orgFrom === "path") return siteIdFromPolicy(policy, pathname);
  }
  return "";
}
