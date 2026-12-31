import type { SessionRecoveryFetchOptions } from "@noname/auth/session-recovery";
import { authAccountRouteTable } from "@noname/contracts";
import { clearSession, csrfToken, redirectToLoginAfterUnauthorized } from "./session";

/**
 * Client-side hooks for the shared browser-session recovery (`@noname/auth/session-recovery`).
 *
 * The Web Locks single-flight refresh + one retry lives in the shared helper consumed by the API layer, extension
 * transport, forms, replay, avatar and loader fetches. This module only adds the client's invalid-session policy
 * (logout/revoke once, then redirect to login) and the org-independent logout endpoint call.
 */

export const SESSION_REFRESH_ACTION_PATH = authAccountRouteTable.sessionRefresh.path;

/** Options every client-side cookie fetch passes to `fetchWithSessionRecovery`. */
export function clientSessionRecoveryOptions(
  extra: Partial<SessionRecoveryFetchOptions> = {},
): SessionRecoveryFetchOptions {
  return {
    ...extra,
    refreshPath: extra.refreshPath ?? SESSION_REFRESH_ACTION_PATH,
    origin: extra.origin ?? (typeof window !== "undefined" ? window.location.origin : undefined),
    onInvalid:
      extra.onInvalid ??
      (async () => {
        await terminateBrowserSession();
        redirectToLoginAfterUnauthorized();
      }),
  };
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
