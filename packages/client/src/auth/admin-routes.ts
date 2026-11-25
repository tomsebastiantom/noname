import { ROUTE_TABLE } from "../platform-routes";

/**
 * Admin navigation ids and paths.
 *
 * Authorization is **not** here: the server projects the layout (docs/2026-11-16/PERMISSION-PROJECTION-RFC.md), so the
 * nav a shell receives already excludes routes the session may not use. This module only answers navigation questions —
 * which id a path is, and which path an id is — for highlighting and link handling.
 */

/** Admin sidebar / settings route ids — must match seed nav `item.id` values. */
export type AdminRouteId =
  | "home"
  | "pages"
  | "content"
  | "forms"
  | "orders"
  | "layout"
  | "auth"
  | "integrations"
  | "login"
  | "users"
  | "scope"
  | "analytics"
  | "flags"
  | "audiences"
  | "replay"
  | "traces"
  | "agents"
  | "platform";

/** Derived from ROUTE_TABLE — add the route there, not here. Shortest path wins. */
export const ADMIN_ROUTE_PATHS: Record<AdminRouteId, string> = (() => {
  const paths = {} as Record<AdminRouteId, string>;
  const byShortest = [...ROUTE_TABLE].sort((a, b) => a.path.length - b.path.length);
  for (const entry of byShortest) {
    if (entry.adminRouteId && !(entry.adminRouteId in paths)) {
      paths[entry.adminRouteId] = entry.path;
    }
  }
  return paths;
})();

export const OBSERVABILITY_ROUTE_IDS: readonly AdminRouteId[] = [
  "analytics",
  "flags",
  "replay",
  "traces",
];

const PATH_ENTRIES = (Object.entries(ADMIN_ROUTE_PATHS) as [AdminRouteId, string][]).sort(
  (a, b) => b[1].length - a[1].length,
);

export function isAdminRouteId(value: string): value is AdminRouteId {
  return value in ADMIN_ROUTE_PATHS;
}

/** Map an admin href to a route id (longest path match). */
export function adminRouteIdFromHref(href: string): AdminRouteId | null {
  for (const [id, path] of PATH_ENTRIES) {
    if (path === "/admin") {
      if (href === "/admin" || href === "/admin/") return "home";
      continue;
    }
    if (href === path || href.startsWith(`${path}/`)) return id;
  }
  return null;
}
