/**
 * Browser-safe session cookie names and the readable CSRF companion reader.
 *
 * Dependency-free on purpose: the auth codec, the client and extensions all consume this one module (through the
 * `@noname/auth/session-cookie` subpath), so the cookie-name literal and the reader have a single home. It uses no
 * WebCrypto, DOM or Node API beyond a plain string match, so it is safe in every bundle.
 */

export const SESSION_COOKIE_NAME = "__Host-nn_session";
export const SESSION_CSRF_COOKIE_NAME = "__Host-nn_csrf";

/** The CSRF companion cookie is not HttpOnly so same-origin script can echo it in `x-csrf-token`. */
const CSRF_COOKIE_PATTERN = new RegExp(`(?:^|;\\s*)${SESSION_CSRF_COOKIE_NAME}=([^;]+)`);

/** Value of the readable CSRF companion cookie from a `document.cookie`/`Cookie` string, or null. */
export function readCsrfCookie(cookieHeader: string | null | undefined): string | null {
  if (!cookieHeader) return null;
  const match = cookieHeader.match(CSRF_COOKIE_PATTERN);
  const raw = match?.[1]?.trim();
  if (!raw) return null;
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}
