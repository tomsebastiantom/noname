import { readCsrfCookie } from "@noname/auth/session-cookie";
import { appLocationHref, getAppLocation } from "../platform/app-navigation";
import { appHref } from "../platform/app-url-state";

/**
 * Browser session helpers — cookie-native.
 *
 * The session is an encrypted HttpOnly cookie (`__Host-nn_session`) owned by the edge BFF; browser JavaScript
 * never stores, reads or sends an access/refresh token. These helpers keep only:
 * - the latest `/session` identity in memory for presentational callers (collab names, observability attribution);
 * - the readable CSRF companion cookie echoed on API requests (read through the shared browser-safe reader);
 * - a non-sensitive session hint (the CSRF cookie is present) for "should this page read `/session`" decisions.
 */

export const LOGIN_EVENT = "noname:login";

export interface SessionIdentitySnapshot {
  userId: string;
  email: string | null;
  displayName: string | null;
}

let sessionIdentity: SessionIdentitySnapshot | null = null;

/** Record the last `/session` answer. Identity is never read from a token or from storage. */
export function recordSessionIdentity(identity: SessionIdentitySnapshot): void {
  sessionIdentity = {
    userId: identity.userId,
    email: identity.email ?? null,
    displayName: identity.displayName ?? null,
  };
}

/** The CSRF token from the companion cookie, or null when no session cookie companion exists. */
export function csrfToken(): string | null {
  if (typeof document === "undefined") return null;
  return readCsrfCookie(document.cookie);
}

/** Non-sensitive session hint: the CSRF companion cookie is present. */
export function hasSessionHint(): boolean {
  return csrfToken() !== null;
}

/** Fired when a login flow completes, so in-document admin caches reset. */
export function notifyLogin(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(LOGIN_EVENT));
  }
}

/** Display name from the last `/session` answer (falling back to the email's local part). */
export function sessionDisplayName(): string | null {
  if (sessionIdentity?.displayName) return sessionIdentity.displayName;
  const email = sessionIdentity?.email;
  return email ? email.split("@")[0] || null : null;
}

/** The last `/session` email (observability attribution and display only). */
export function sessionUserEmail(): string | null {
  return sessionIdentity?.email ?? null;
}

/** The last `/session` userId (collab/activity display only; never authorization). */
export function sessionUserId(): string | null {
  return sessionIdentity?.userId ?? null;
}

/** Clear local identity state. The HttpOnly cookie itself is cleared by the server logout endpoint. */
export function clearSession(): void {
  sessionIdentity = null;
}

/** Redirect to login after API 401 — preserves return path unless already on login. */
export function redirectToLoginAfterUnauthorized(): void {
  if (typeof window === "undefined") return;
  const location = getAppLocation();
  if (location.pathname.startsWith("/login")) return;
  window.location.assign(appHref("/login", { redirect: appLocationHref(location) }));
}

/**
 * Cookie-native request headers: the CSRF token when a session cookie companion exists, nothing otherwise.
 * Same-origin fetch attaches the HttpOnly session cookie automatically; no Authorization header is built.
 */
export function apiHeaders(): HeadersInit {
  const csrf = csrfToken();
  return csrf ? { "x-csrf-token": csrf } : {};
}
