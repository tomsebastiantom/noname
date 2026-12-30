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
  | "ai"
  | "login"
  | "access"
  | "users"
  | "scope"
  | "account"
  | "analytics"
  | "errors"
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

export type AccessTabId = "people" | "teams" | "folder-access";

/**
 * The five URLs the Access workspace answers. The canonical path is the one nav route; the two
 * tab URLs are non-nav routes, and the two legacy URLs stay as aliases for old deep links. The
 * spec, client tab resolver and route seeds all read this one table.
 */
export const ACCESS_ROUTE_PATHS = {
  people: "/admin/settings/access",
  teams: "/admin/settings/access/teams",
  folderAccess: "/admin/settings/access/folder-access",
  legacyPeople: "/admin/settings/users",
  legacyFolderAccess: "/admin/settings/scope",
} as const satisfies Record<string, string>;

/** Which Access tab a route URL opens; unknown paths fall back to People for the default URL. */
export function activeAccessTab(pathname: string): AccessTabId {
  const path = pathname.replace(/\/+$/, "") || "/";
  if (path === ACCESS_ROUTE_PATHS.legacyFolderAccess) return "folder-access";
  if (path === ACCESS_ROUTE_PATHS.folderAccess) return "folder-access";
  if (path === ACCESS_ROUTE_PATHS.teams) return "teams";
  return "people";
}

export type AgentsTabId = "agents" | "access" | "runs";

/**
 * The Agents workspace URL table. The default Agents route is the sidebar target; the other tab URLs are
 * non-nav destinations that share the workspace tab strip. The spec, client wrapper, route seeds and tests
 * read one table so a tab's href and its active state cannot drift.
 */
export const AGENTS_ROUTE_PATHS = {
  agents: "/admin/settings/agents",
  access: "/admin/settings/agents/access",
  runs: "/admin/settings/agents/runs",
  review: "/admin/settings/agents/review",
  create: "/admin/agents/create",
  run: "/admin/agents/runs/:runId",
} as const satisfies Record<string, string>;

/** Which Agents tab a route URL opens; unknown paths fall back to the default Agents tab. */
export function activeAgentsTab(pathname: string): AgentsTabId {
  const path = pathname.replace(/\/+$/, "") || "/";
  if (path === AGENTS_ROUTE_PATHS.access) return "access";
  if (path === AGENTS_ROUTE_PATHS.runs) return "runs";
  return "agents";
}

/**
 * The AI surfaces: Models is the model supply console, Limits holds the two distinct guards
 * (tool-call actions per run and token/spend caps), and AI usage is the reporting page under
 * Observability. Models keeps the historical `/admin/settings/ai` URL so existing deep links still
 * land on the AI configuration page.
 */
export const AI_ROUTE_PATHS = {
  models: "/admin/settings/ai",
  limits: "/admin/settings/ai/limits",
  usage: "/admin/settings/ai-usage",
} as const satisfies Record<string, string>;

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
