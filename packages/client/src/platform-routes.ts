/** Fixed non-admin platform URLs — not merchant page_tree. See docs/2026-07-25/PAGE-ROUTING.md */
import { LAYOUT_CATALOGUE, type LayoutPath } from "@noname/layout-defaults";

export type PlatformRoute = {
  kind: "platform";
  template: string;
  requiresAuth: boolean;
};

/** An `/admin` URL: its template/panel comes from the signed-in caller's server manifest. */
export type AdminManifestRoute = {
  kind: "admin";
  requiresAuth: true;
};

export type StorefrontRoute = {
  kind: "storefront";
};

export type AppRoute = PlatformRoute | AdminManifestRoute | StorefrontRoute;

export interface PlatformRouteEntry extends LayoutPath {
  template: string;
  /** Sidebar/nav highlight id — defaults to adminRouteId. */
  navId?: string;
}

/**
 * Non-admin route table derived from the layout catalogue (CLI-01). The catalogue now contains
 * only bootstrap/auth protocol, public/storefront and account pages, plus renderer shells. Admin
 * panels/routes are platform-owned `admin_route` records matched against the server manifest in
 * `admin-manifest.ts`; there is no static admin entry here and no code fallback.
 */
export const ROUTE_TABLE: readonly PlatformRouteEntry[] = LAYOUT_CATALOGUE.flatMap((layout) =>
  (layout.paths ?? []).map((declared) => ({
    ...declared,
    template: layout.key,
    navId: layout.nav,
  })),
);

const SORTED_ROUTES = [...ROUTE_TABLE].sort((a, b) => b.path.length - a.path.length);

/**
 * A declared path with one `:name` segment matches that one URL segment (e.g. `/admin/workflows/:workflowId`).
 * A literal path matches exactly, as before.
 */
function pathPattern(path: string): RegExp {
  const source = path
    .split("/")
    .map((segment) =>
      segment.startsWith(":") ? "[^/]+" : segment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
    )
    .join("/");
  return new RegExp(`^${source}$`);
}

const SEGMENT_PATTERNS = new Map(
  SORTED_ROUTES.filter((entry) => entry.path.includes(":")).map(
    (entry) => [entry, pathPattern(entry.path)] as const,
  ),
);

function matchRoute(pathname: string): PlatformRouteEntry | null {
  for (const entry of SORTED_ROUTES) {
    if (entry.prefix) {
      if (pathname === entry.path || pathname.startsWith(`${entry.path}/`)) return entry;
      if (entry.path === "/account" && pathname.startsWith("/account")) return entry;
    } else if (entry.path.includes(":")) {
      if (SEGMENT_PATTERNS.get(entry)?.test(pathname)) return entry;
    } else if (pathname === entry.path) {
      return entry;
    }
  }
  return null;
}

/**
 * Whether a URL is in the admin namespace whose route/panel/nav must be resolved from the server
 * manifest. This is a bootstrap namespace check, not a route: `/admin` and everything under it is
 * only resolvable by a manifest record, and an unmatched path is an explicit "not available".
 */
export function isAdminCandidatePath(pathname: string): boolean {
  const path = pathname.split("?")[0]?.split("#")[0] ?? "/";
  return path === "/admin" || path === "/admin/" || path.startsWith("/admin/");
}

export function isPlatformPath(pathname: string): boolean {
  return isAdminCandidatePath(pathname) || matchRoute(pathname) !== null;
}

/** Map a non-admin platform pathname → layout template; null when the path is not in the table. */
export function platformTemplateFromPath(pathname: string): string | null {
  return matchRoute(pathname)?.template ?? null;
}

export function isLoginTemplate(template: string): boolean {
  return template === "login";
}

export function requiresAuthPath(pathname: string): boolean {
  if (isAdminCandidatePath(pathname)) return true;
  return matchRoute(pathname)?.requiresAuth ?? false;
}

export function resolveRoute(pathname: string): AppRoute {
  if (isAdminCandidatePath(pathname)) {
    return { kind: "admin", requiresAuth: true };
  }
  const entry = matchRoute(pathname);
  if (!entry) {
    return { kind: "storefront" };
  }
  return {
    kind: "platform",
    template: entry.template,
    requiresAuth: entry.requiresAuth,
  };
}

/** Sidebar highlight for non-admin account pages only; admin highlighting comes from the manifest. */
export function adminActiveNavFromPath(pathname: string): string {
  const entry = matchRoute(pathname);
  if (!entry) return "";
  return entry.navId ?? entry.adminRouteId ?? "";
}
