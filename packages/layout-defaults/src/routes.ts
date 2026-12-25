/**
 * Route identity declared by the layout catalogue.
 *
 * A layout that answers a URL declares it in its `paths`; `@noname/client` derives `ROUTE_TABLE` from those entries, so
 * a URL and the layout it renders are one registration rather than two lists that drift (CLI-01). The ids below name
 * what a URL *is* for navigation — the admin sidebar id and the storefront account id — and live with the catalogue
 * because that is where the declaration now happens.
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
  | "access"
  | "users"
  | "scope"
  | "account"
  | "analytics"
  | "flags"
  | "audiences"
  | "replay"
  | "traces"
  | "agents"
  | "domain"
  | "workflows"
  | "platform"
  // Extension panels declare their own route ids; the platform must not enumerate them.
  | (string & {});

/** Storefront account page ids — personal user settings, not org admin. */
export type AccountRouteId = "preferences" | "notifications" | "security";

/** One URL a catalogue layout answers. */
export interface LayoutPath {
  /** Exact pathname, or the base of a prefix match when `prefix` is true. */
  path: string;
  /** True when this path also matches every path below it (`/admin/orders/42`). */
  prefix?: boolean;
  /** Whether the URL needs a session. */
  requiresAuth: boolean;
  /** Admin route id this URL is, for nav and access metadata. */
  adminRouteId?: AdminRouteId;
  /** Storefront account route id this URL is. */
  accountRouteId?: AccountRouteId;
}
