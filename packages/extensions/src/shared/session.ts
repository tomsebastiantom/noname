/**
 * Cookie-session helpers for extensions.
 *
 * Extensions run in the same document as the host and must not depend on the client package. The cookie names
 * and the tiny CSRF reader come from the dependency-free `@noname/auth/session-cookie` subpath so they have one
 * home with the codec and client.
 * The browser holds the HttpOnly session cookie; the readable CSRF companion is the token echoed on unsafe
 * cookie-auth requests. No extension reads or writes an access token.
 */
import { readCsrfCookie } from "@noname/auth/session-cookie";

export function sessionCsrfToken(): string | null {
  if (typeof document === "undefined") return null;
  return readCsrfCookie(document.cookie);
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
