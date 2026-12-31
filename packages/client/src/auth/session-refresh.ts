import { authAccountRouteTable } from "@noname/contracts";
import { clearSession, csrfToken, hasSessionHint } from "./session";

/**
 * Per-browser session recovery for the encrypted-cookie session.
 *
 * A normal request near expiry answers the retryable `session_refresh_required` 401; the edge never calls ZITADEL
 * on an ordinary request. Every tab in this browser coordinates through one Web Locks critical section and the one
 * dedicated refresh endpoint, then retries once with the newest cookie. Only an explicit 401
 * `session_refresh_failed` is a true failure that logs out; every other non-2xx (403/429/5xx/network) is a
 * transient failure that keeps the cookie and does not revoke.
 */

export type SessionRefreshOutcome = "refreshed" | "invalid" | "transient";

const REFRESH_LOCK = "noname-session-refresh";
export const SESSION_REFRESH_ACTION_PATH = authAccountRouteTable.sessionRefresh.path;

/** Public auth endpoints do not operate on an existing session; a 401 there is a credential answer, not expiry. */
const PUBLIC_AUTH_PATHS: readonly RegExp[] = [
  /^\/api\/auth\/[^/]+\/(?:login|register|callback|config)$/,
  /^\/api\/auth\/[^/]+\/password-reset\//,
  /^\/api\/auth\/[^/]+\/mfa\/verify$/,
  /^\/api\/auth\/[^/]+\/idp\/[^/]+\/start$/,
  /^\/api\/auth\/session\/refresh$/,
  /^\/api\/auth\/logout$/,
  /^\/api\/signup(?:\/|$)/,
  /^\/api\/tenants\//,
  /^\/api\/flags\/(?:public|stream|evaluate)/,
  /^\/api\/notifications\/(?:webhooks|unsubscribe)/,
];

export function shouldCoordinateSessionRecovery(url: string, origin?: string): boolean {
  if (!hasSessionHint()) return false;
  let pathname: string;
  try {
    pathname = new URL(url, origin ?? "http://localhost").pathname;
  } catch {
    return false;
  }
  if (!pathname.startsWith("/api/")) return false;
  return !PUBLIC_AUTH_PATHS.some((pattern) => pattern.test(pathname));
}

function withRefreshLock<T>(work: () => Promise<T>): Promise<T> {
  const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
  if (locks && typeof locks.request === "function") {
    return locks.request(REFRESH_LOCK, () => work()) as Promise<T>;
  }
  return work();
}

async function requestRefresh(): Promise<SessionRefreshOutcome> {
  const headers = new Headers({ "Content-Type": "application/json" });
  const csrf = csrfToken();
  if (csrf) headers.set("x-csrf-token", csrf);
  try {
    const response = await fetch(SESSION_REFRESH_ACTION_PATH, {
      method: "POST",
      headers,
      credentials: "same-origin",
      body: "{}",
    });
    if (response.ok) return "refreshed";
    let code: string | null = null;
    try {
      const body = (await response.json()) as { code?: unknown };
      if (typeof body.code === "string") code = body.code;
    } catch {
      // Non-JSON failure body: the status alone cannot prove a dead refresh token.
    }
    // Only the explicit invalid-refresh answer is a logout signal. 401 without that code, 403 (CSRF/origin),
    // 429 and every 5xx/network failure are transient so the cookie is kept and no revocation is attempted.
    if (response.status === 401 && code === "session_refresh_failed") return "invalid";
    return "transient";
  } catch {
    return "transient";
  }
}

let refreshInFlight: Promise<SessionRefreshOutcome> | null = null;

/** One refresh per browser burst: concurrent callers share the in-flight promise inside the Web Locks section. */
export function refreshSessionOnce(): Promise<SessionRefreshOutcome> {
  if (refreshInFlight) return refreshInFlight;
  refreshInFlight = withRefreshLock(requestRefresh).finally(() => {
    refreshInFlight = null;
  });
  return refreshInFlight;
}

async function postServerLogout(): Promise<boolean> {
  const headers = new Headers({ "Content-Type": "application/json" });
  const csrf = csrfToken();
  if (csrf) headers.set("x-csrf-token", csrf);
  try {
    // Org-independent: logout must clear the host-only cookie on localhost/unknown hosts with no tenant slug.
    const response = await fetch(authAccountRouteTable.logout.path, {
      method: "POST",
      headers,
      credentials: "same-origin",
      body: "{}",
    });
    return response.ok;
  } catch {
    return false;
  }
}

let terminationInFlight: Promise<boolean> | null = null;

/**
 * Clear the browser's server-owned session: call the logout endpoint (cookie clear + refresh revocation) once per
 * burst, then drop local identity state. Returns whether the server acknowledged the logout.
 */
export function terminateBrowserSession(): Promise<boolean> {
  if (terminationInFlight) return terminationInFlight;
  terminationInFlight = postServerLogout()
    .then((ok) => {
      clearSession();
      sessionStorage.removeItem("noname_mfa_login");
      return ok;
    })
    .finally(() => {
      terminationInFlight = null;
    });
  return terminationInFlight;
}
