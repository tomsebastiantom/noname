import {
  ADMIN_ROUTE_PERMISSIONS,
  COMPONENT_PERMISSIONS,
  matchesPermissionRule,
  type PermissionName,
  type PermissionRule,
} from "@noname/auth";
import { extensionAdminPermissionRules } from "@noname/extensions/admin-panels";
import type { AdminRouteId } from "@noname/layout-defaults";
import { useCallback, useEffect, useState } from "react";
import { ADMIN_ROUTE_PATHS } from "./admin-routes";
import { isLoggedIn } from "./session";
import { readSessionSnapshot } from "./session-snapshot";
import type { AuthSessionStatus } from "./team-users";

/**
 * Admin session and **affordance** helpers.
 *
 * Authorization lives on the server: the edge projects every layout per session
 * (docs/2026-11-16/PERMISSION-PROJECTION-RFC.md), so a panel a caller may not use is not in the document at all. A panel
 * that *is* in the document may therefore open — the client must never gate the page on a second read of the same
 * authority.
 *
 * What is left here answers a different question: **may this session write?** A write affordance may be narrower than
 * the panel that carries it (retention needs `tenant:manage` on a panel a replay viewer may open), so the same
 * capability table the server used is evaluated against the session. Three outcomes are kept distinct, because they
 * are three different situations (AUTH-03):
 *
 *   - `allowed`      the session satisfies the rule;
 *   - `denied`       a verified session does not — show a read-only surface, never a role message for the page;
 *   - `unavailable`  the read failed or timed out — say "we couldn't check", offer a retry, never claim a denial.
 *
 * Every read here goes through `readSessionSnapshot()` — the same single shared `/session` read the page loader uses
 * (H2). A panel re-reading the endpoint itself was a second authority: it could disagree with the shell for a tick and
 * double the request.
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

const EXTENSION_RULES = extensionAdminPermissionRules();

function routeRule(routeId: string): PermissionRule | undefined {
  return ADMIN_ROUTE_PERMISSIONS[routeId] ?? EXTENSION_RULES.routes[routeId];
}

function componentRule(componentName: string): PermissionRule | undefined {
  return COMPONENT_PERMISSIONS[componentName] ?? EXTENSION_RULES.components[componentName];
}

/**
 * A backstop, not the only bound: the shared read has its own 6 s deadline (`SESSION_SNAPSHOT_TIMEOUT_MS`), so a hung
 * `/session` reaches this hook as a rejection. This timer covers the case where the shared read is never reached (a
 * caller stuck before the fetch) and keeps every write surface from sitting on "loading" forever.
 */
const SESSION_READ_TIMEOUT_MS = 8_000;

export interface AdminSessionRead {
  loading: boolean;
  /** The session, or `null` when the read failed/timed out — "unknown", not "no permissions". */
  session: AuthSessionStatus | null;
  /** Re-run the read now (the retry on an unverifiable state). */
  retry: () => void;
}

/** The admin session for affordances. One shared read per document, revalidated when the tab becomes visible. */
export function useAdminSession(): AdminSessionRead {
  const loggedIn = isLoggedIn();
  const [loading, setLoading] = useState(true);
  const [session, setSession] = useState<AuthSessionStatus | null>(null);
  const [readToken, setReadToken] = useState(0);
  /**
   * An explicit retry: read again from the network, never from the short TTL cache. A caller whose **own write**
   * changed the identity (the account page's profile/avatar save) must call `invalidateSessionSnapshot()` first — a
   * retry joins a read that is already open, and that read may have started before the write.
   */
  const retry = useCallback(() => setReadToken((token) => token + 1), []);

  useEffect(() => {
    // `readToken` is the retry trigger: a new value re-runs this effect and issues a fresh read.
    const deliberate = readToken > 0;
    if (!loggedIn) {
      setSession(null);
      setLoading(false);
      return;
    }

    let cancelled = false;
    let readSeq = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const settle = (seq: number, sessionValue: AuthSessionStatus | null) => {
      // An answer to an older read must not overwrite a newer one (a retry or a revalidation that already landed).
      if (cancelled || seq !== readSeq) return;
      if (timer !== undefined) globalThis.clearTimeout(timer);
      // Stale-while-revalidate: a refresh that fails must not blank a session we already verified, or every panel
      // flips back to its loading state on tab focus.
      setSession((previous) => sessionValue ?? previous);
      setLoading(false);
    };

    const load = (options: { fresh?: boolean } = {}) => {
      const seq = ++readSeq;
      if (timer !== undefined) globalThis.clearTimeout(timer);
      timer = globalThis.setTimeout(() => settle(seq, null), SESSION_READ_TIMEOUT_MS);
      void readSessionSnapshot(options).then(
        (data) => settle(seq, data),
        () => settle(seq, null),
      );
    };

    setLoading(true);
    load({ fresh: deliberate });

    const onVisibility = () => {
      // A real revalidation: it asks again (a role can change while the tab is hidden) but still joins the shared
      // read, so several panels becoming visible together remain one request.
      if (document.visibilityState === "visible") {
        load({ fresh: true });
      }
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      cancelled = true;
      if (timer !== undefined) globalThis.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [loggedIn, readToken]);

  return { loading, session, retry };
}

/** The three answers a write affordance can get, plus the fourth that is not an answer at all. */
export type AdminAccessState = "loading" | "allowed" | "denied" | "unavailable";

export interface AdminAccessResult {
  state: AdminAccessState;
  /** Shorthand for `state === "allowed"`; false while loading, denied and unavailable. */
  allowed: boolean;
  session: AuthSessionStatus | null;
  retry: () => void;
}

function accessState(
  rule: PermissionRule | undefined,
  loading: boolean,
  session: AuthSessionStatus | null,
): AdminAccessState {
  // A session we already verified outranks a background refresh: never regress to "loading" once known.
  if (session !== null) {
    return matchesPermissionRule(rule, new Set(session.permissions ?? [])) ? "allowed" : "denied";
  }
  return loading ? "loading" : "unavailable";
}

function toResult(
  state: AdminAccessState,
  session: AuthSessionStatus | null,
  retry: () => void,
): AdminAccessResult {
  return { state, allowed: state === "allowed", session, retry };
}

/**
 * Whether the session may use a route's **write** controls, as a named state.
 *
 * Reaching the panel already required the projection to include it; this is only the affordance. A route with no rule
 * in the shared table is public (the server's default for core surfaces).
 */
export function useAdminRouteState(routeId: AdminRouteId): AdminAccessResult {
  const { loading, session, retry } = useAdminSession();
  return toResult(routeAccessState(routeId, loading, session), session, retry);
}

/**
 * A route's write state from a session read the caller already has — for a panel that also needs a second rule
 * (audiences needs `tenant:manage` to edit and merely displays metrics for `analytics:view`). One read, two answers.
 */
export function routeAccessState(
  routeId: AdminRouteId,
  loading: boolean,
  session: AuthSessionStatus | null,
): AdminAccessState {
  return accessState(routeRule(routeId), loading, session);
}

/**
 * Whether the session may use a component's write controls, from the same table the projection classifies it with.
 *
 * A panel whose URL has no admin route id of its own (the agent review/policy siblings under `/admin/settings/agents`)
 * still needs an affordance check. Reading `COMPONENT_PERMISSIONS` here instead of inventing a second list is what
 * keeps "the server sent me this panel" and "my controls work" the same rule.
 */
export function useAdminComponentState(componentName: string): AdminAccessResult {
  const { loading, session, retry } = useAdminSession();
  return toResult(accessState(componentRule(componentName), loading, session), session, retry);
}

/**
 * The state of a **narrower** write capability inside a panel that is visible to a wider audience (a replay viewer
 * may open replay; only `tenant:manage` may change its retention). It must reuse the caller's single session read —
 * pass the `loading`/`session` pair from `useAdminSession` — rather than starting its own.
 */
export function permissionAccessState(
  loading: boolean,
  session: AuthSessionStatus | null,
  permission: PermissionName,
): AdminAccessState {
  return accessState({ all: [permission] }, loading, session);
}

/** The admin session, plus one route's affordance — one read, so a panel that needs both does not fetch twice. */
export interface AdminRouteSession {
  /** True until the session read settles (8 s bound); the session is not knowable yet. */
  loading: boolean;
  /** The session, or `null` when the read failed or timed out — "unknown", not "no permissions". */
  session: AuthSessionStatus | null;
  /**
   * Whether the route's controls may be used: `true`/`false` from a verified session, `null` while loading **and** when
   * the session could not be verified. `null` is not a grant; a caller that renders a role message from it invents one.
   */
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
  const state = accessState(routeRule(routeId), loading, session);
  // A failed read is unknown, not a denial: `null` lets the caller show its loading branch rather than a role message.
  return {
    loading,
    session,
    access: state === "allowed" ? true : state === "denied" ? false : null,
  };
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
