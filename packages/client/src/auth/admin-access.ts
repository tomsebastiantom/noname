import {
  ADMIN_ROUTE_PERMISSIONS,
  COMPONENT_PERMISSIONS,
  matchesPermissionRule,
} from "@noname/auth";
import type { AdminRouteId } from "@noname/layout-defaults";
import { useEffect, useState } from "react";
import { ADMIN_ROUTE_PATHS } from "./admin-routes";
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
    let timer: ReturnType<typeof setTimeout> | undefined;

    const settle = (sessionValue: AuthSessionStatus | null) => {
      if (cancelled) return;
      if (timer !== undefined) globalThis.clearTimeout(timer);
      // Stale-while-revalidate: a refresh that fails must not blank a session we already verified, or every panel
      // flips back to its loading state on tab focus.
      setSession((previous) => sessionValue ?? previous);
      setLoading(false);
    };

    const load = (initial = false) => {
      if (initial) setLoading(true);
      // A hung session read must not leave every panel that asks for an affordance on "loading" forever. After this
      // window the session is treated as unknown; `useAdminRouteAccess` shows the panel (the server already projected
      // it) and the write paths stay server-enforced.
      if (timer !== undefined) globalThis.clearTimeout(timer);
      timer = globalThis.setTimeout(() => settle(null), 8_000);
      void fetchAuthSessionStatus()
        .then((data) => settle(data))
        .catch(() => settle(null));
    };

    load(true);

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

/** The admin session, plus one route's affordance — one read, so a panel that needs both does not fetch twice. */
export interface AdminRouteSession {
  /** True until the session read settles (8 s bound); the session is not knowable yet. */
  loading: boolean;
  /** The session, or `null` when the read failed or timed out — "unknown", not "no permissions". */
  session: AuthSessionStatus | null;
  /** Whether the route's controls may be used; `null` while loading. */
  access: boolean | null;
}

/**
 * The session and one route's affordance from a **single** session read.
 *
 * A panel that decides more than "may I use this route" — the replay panel also needs `tenant:manage` for its write
 * controls — must read the session through this hook rather than fetching its own copy. A private copy is what
 * DEF-WE-2 was: a one-shot effect whose `loadedRef`/`cancelled` pair dropped a *successful* read whenever
 * `useActions()` returned a new identity, so a granted admin saw the read-only card forever.
 */
export function useAdminRouteSession(routeId: AdminRouteId): AdminRouteSession {
  const { loading, session } = useAdminSession();
  if (loading) return { loading, session: null, access: null };
  // An unknown session (the read failed or timed out) is not a denial: the server projected this panel for the
  // caller, and every write stays permission-checked server-side. Denying here produced a false "no access" screen
  // whenever the session endpoint was slow or the IdP was unreachable.
  const access =
    session === null
      ? true
      : matchesPermissionRule(ADMIN_ROUTE_PERMISSIONS[routeId], new Set(session.permissions ?? []));
  return { loading, session, access };
}

/**
 * Whether the session may *use* a route's controls — `null` while the session is still loading.
 *
 * This is an affordance, not a gate: reaching a panel already required the projection to include it. A route with no
 * rule in the shared table is treated as public (the server's default for core surfaces).
 */
export function useAdminRouteAccess(routeId: AdminRouteId): boolean | null {
  return useAdminRouteSession(routeId).access;
}

/**
 * Whether the session may *use* a component's controls, from the same table the projection classifies it with.
 *
 * A panel whose URL has no admin route id of its own (the agent review/policy siblings under `/admin/settings/agents`)
 * still needs an affordance check. Reading `COMPONENT_PERMISSIONS` here instead of inventing a second list is what
 * keeps "the server sent me this panel" and "my controls work" the same rule.
 */
export function useAdminComponentAccess(componentName: string): boolean | null {
  const { loading, session } = useAdminSession();
  if (loading) return null;
  if (session === null) return true;
  return matchesPermissionRule(
    COMPONENT_PERMISSIONS[componentName],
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
