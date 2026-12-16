/** Fixed platform URLs — not merchant page_tree. See docs/2026-07-25/PAGE-ROUTING.md */
import { LAYOUT_CATALOGUE, type LayoutPath } from "@noname/layout-defaults";

export type PlatformRoute = {
  kind: "platform";
  template: string;
  requiresAuth: boolean;
};

export type StorefrontRoute = {
  kind: "storefront";
};

export type AppRoute = PlatformRoute | StorefrontRoute;

export interface PlatformRouteEntry extends LayoutPath {
  template: string;
  /** Sidebar/nav highlight id — defaults to adminRouteId. */
  navId?: string;
}

/**
 * Single route table, derived from the layout catalogue (CLI-01). A layout declares the URLs it answers in `paths`, so
 * the URL and the layout that renders it are one registration: a panel that moves or retires is edited there, and this
 * table cannot disagree with the catalogue.
 *
 * All matchers below scan longest-path-first, replacing the four hand-maintained prefix chains that drifted apart.
 * Admin access rules stay in `auth/admin-routes.ts`, account nav in `auth/account-routes.ts` — their PATHS records
 * derive from this table.
 */
export const ROUTE_TABLE: readonly PlatformRouteEntry[] = LAYOUT_CATALOGUE.flatMap((layout) =>
  (layout.paths ?? []).map((declared) => ({
    ...declared,
    template: layout.key,
    // The nav a URL lights up belongs to the layout, not to the URL: the settings route and the account panel both
    // highlight the shell's "Account security" item.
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
      // Preserve legacy startsWith semantics for prefix entries (e.g. /admin/*).
      if (entry.path === "/admin" && pathname.startsWith("/admin")) return entry;
      if (entry.path === "/account" && pathname.startsWith("/account")) return entry;
    } else if (entry.path.includes(":")) {
      if (SEGMENT_PATTERNS.get(entry)?.test(pathname)) return entry;
    } else if (pathname === entry.path) {
      return entry;
    }
  }
  return null;
}

export function isPlatformPath(pathname: string): boolean {
  return matchRoute(pathname) !== null;
}

/** Map platform pathname → layout template. Call only when isPlatformPath is true. */
export function platformTemplateFromPath(pathname: string): string {
  return matchRoute(pathname)?.template ?? "admin_home";
}

export function isAdminTemplate(template: string): boolean {
  return template.startsWith("admin_") && template !== "admin_shell";
}

export function isLoginTemplate(template: string): boolean {
  return template === "login";
}

export function requiresAuthPath(pathname: string): boolean {
  return matchRoute(pathname)?.requiresAuth ?? false;
}

export function resolveRoute(pathname: string): AppRoute {
  if (!isPlatformPath(pathname)) {
    return { kind: "storefront" };
  }
  const template = platformTemplateFromPath(pathname);
  return {
    kind: "platform",
    template,
    requiresAuth: requiresAuthPath(pathname),
  };
}

/** Sidebar highlight for AdminNav — derived from URL so SPA nav stays correct between spec swaps. */
export function adminActiveNavFromPath(pathname: string): string {
  const entry = matchRoute(pathname);
  if (!entry) return "";
  return entry.navId ?? entry.adminRouteId ?? "";
}
