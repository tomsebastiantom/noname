/**
 * Cookie-session helpers for extensions.
 *
 * Extensions run in the same document as the host and must not depend on `@noname/auth` or the client package.
 * The browser holds the HttpOnly `__Host-nn_session` cookie; the readable `__Host-nn_csrf` companion is the CSRF
 * token echoed on unsafe cookie-auth requests. No extension reads or writes an access token.
 */
const CSRF_COOKIE = "__Host-nn_csrf";

export function sessionCsrfToken(): string | null {
  if (typeof document === "undefined") return null;
  const match = document.cookie.match(new RegExp(`(?:^|;\\s*)${CSRF_COOKIE}=([^;]+)`));
  return match?.[1] ? decodeURIComponent(match[1]) : null;
}

/** Non-sensitive session hint: the CSRF companion cookie exists only alongside a session cookie. */
export function hasSessionHint(): boolean {
  return sessionCsrfToken() !== null;
}

/** Headers every unsafe cookie-auth extension request must carry alongside the ambient cookie. */
export function sessionCsrfHeaders(): Record<string, string> {
  const token = sessionCsrfToken();
  return token ? { "x-csrf-token": token } : {};
}
