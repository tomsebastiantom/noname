/**
 * Presentation fallback for admin routes whose stored record predates the icon column being filled.
 * Route metadata wins; this map only keeps an older seeded deployment from rendering every item
 * with the same generic glyph until the next seed.
 */
const ICON_BY_HREF: Readonly<Record<string, string>> = {
  "/admin": "home",
  "/admin/routes": "route",
  "/admin/content": "content",
  "/admin/forms": "form",
  "/admin/workflows": "workflow",
  "/admin/layout": "layout",
  "/admin/orders": "order",
  "/admin/settings/auth": "auth",
  "/admin/settings/domain": "domain",
  "/admin/settings/languages": "language",
  "/admin/settings/integrations": "integration",
  "/admin/settings/ai": "ai",
  "/admin/settings/access": "access",
  "/admin/settings/agents": "agent",
  "/admin/settings/audiences": "audience",
  "/admin/settings/analytics": "analytics",
  "/admin/settings/flags": "flag",
  "/admin/settings/replay": "replay",
  "/admin/settings/traces": "trace",
  "/admin/settings/account": "account",
  "/admin/platform/admin-routes": "panels",
  "/admin/platform/llm": "ai",
  "/admin/platform/account": "account",
  "/admin/platform/language-fallback": "language",
};

export function adminRouteIcon(icon: string | null | undefined, href: string): string {
  return icon ?? ICON_BY_HREF[href] ?? "panels";
}
