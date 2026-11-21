import { ADMIN_ROUTE_PERMISSIONS, matchesPermissionRule } from "@noname/auth";
import { useEffect, useState } from "react";
import { ADMIN_ROUTE_PATHS, type AdminRouteId } from "./admin-routes";
import { isLoggedIn } from "./session";
import { type AuthSessionStatus, fetchAuthSessionStatus } from "./team-users";

/**
 * Admin session and **affordance** helpers.
 *
 * Authorization lives on the server: the edge projects every layout per session
 * (docs/2026-11-16/PERMISSION-PROJECTION-RFC.md), so a panel a caller may not use is not in the document at all.
 * What remains here decides whether a panel the caller *can* open should be editable — read-only vs. write controls —
 * by evaluating the same capability table the server uses. The client owns no rules of its own.
 */
export type { AdminRouteId } from "./admin-routes";
export {
  ADMIN_ROUTE_PATHS,
  adminRouteIdFromHref,
  isAdminRouteId,
  OBSERVABILITY_ROUTE_IDS,
} from "./admin-routes";

export const ANALYTICS_ADMIN_PATH = ADMIN_ROUTE_PATHS.analytics;
export const REPLAY_ADMIN_PATH = ADMIN_ROUTE_PATHS.replay;
export const FLAGS_ADMIN_PATH = ADMIN_ROUTE_PATHS.flags;

/** Session for admin affordances. */
export function useAdminSession(): {
  loading: boolean;
  session: AuthSessionStatus | null;
} {
  const loggedIn = isLoggedIn();
  const [loading, setLoading] = useState(true);
  const [session, setSession] = useState<AuthSessionStatus | null>(null);

  useEffect(() => {
    if (!loggedIn) {
      setSession(null);
      setLoading(false);
      return;
    }

    let cancelled = false;

    const load = () => {
      setLoading(true);
      void fetchAuthSessionStatus()
        .then((data) => {
          if (cancelled) return;
          setSession(data);
          setLoading(false);
        })
        .catch(() => {
          if (cancelled) return;
          setSession(null);
          setLoading(false);
        });
    };

    load();

    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        load();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [loggedIn]);

  return { loading, session };
}

/**
 * Whether the session may *use* a route's controls — `null` while the session is still loading.
 *
 * This is an affordance, not a gate: reaching a panel already required the projection to include it. A route with no
 * rule in the shared table is treated as public (the server's default for core surfaces).
 */
export function useAdminRouteAccess(routeId: AdminRouteId): boolean | null {
  const { loading, session } = useAdminSession();
  if (loading) return null;
  return matchesPermissionRule(
    ADMIN_ROUTE_PERMISSIONS[routeId],
    new Set(session?.permissions ?? []),
  );
}

export function isAnalyticsAdminLink(href: string): boolean {
  return href.includes(ANALYTICS_ADMIN_PATH);
}

export function isReplayAdminLink(href: string): boolean {
  return href.includes(REPLAY_ADMIN_PATH);
}

export function isFlagsAdminLink(href: string): boolean {
  return href.includes(FLAGS_ADMIN_PATH);
}

export function isScopeAdminLink(href: string): boolean {
  return href.includes(ADMIN_ROUTE_PATHS.scope);
}

export function isUsersAdminLink(href: string): boolean {
  return href.includes(ADMIN_ROUTE_PATHS.users);
}

export function isAuthAdminLink(href: string): boolean {
  return href.includes(ADMIN_ROUTE_PATHS.auth);
}

export function isLoginAdminLink(href: string): boolean {
  return href.includes(ADMIN_ROUTE_PATHS.login);
}
