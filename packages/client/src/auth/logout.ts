import { clearObservabilityUser } from "../platform/browser-observability";
import { clearSession } from "./session";
import { invalidateSessionSnapshot } from "./session-snapshot";

export function performLogout(): void {
  clearObservabilityUser();
  clearSession();
  // The shared `/session` snapshot describes the identity that just left. Without this, a sign-out that lands back in
  // the same document (no full reload) could serve the previous person's session to the next read.
  invalidateSessionSnapshot();
  sessionStorage.removeItem("noname_mfa_login");
  window.location.href = "/login";
}
