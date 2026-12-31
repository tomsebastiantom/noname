import { clearObservabilityUser } from "../platform/browser-observability";
import { invalidateSessionSnapshot } from "./session-snapshot";
import { terminateBrowserSession } from "./session-refresh";

/**
 * Logout: call the edge logout endpoint (clear the HttpOnly cookie + revoke the ZITADEL refresh token), drop local
 * state, then land on `/login`. Other tabs keep their own page, but their next API request uses the now-cleared
 * host-only cookie and lands on `/login` after the coordinated session failure.
 */
export async function performLogout(): Promise<void> {
  clearObservabilityUser();
  const acknowledged = await terminateBrowserSession();
  if (!acknowledged) {
    // The HttpOnly cookie can only be cleared server-side; surface the failure rather than pretending it is gone.
    console.warn(
      "[auth] logout request was not acknowledged; the browser session cookie may remain",
    );
  }
  // The shared `/session` snapshot describes the identity that just left.
  invalidateSessionSnapshot();
  window.location.href = "/login";
}
