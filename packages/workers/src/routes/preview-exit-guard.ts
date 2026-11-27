/**
 * Cross-site guard for the one public preview endpoint.
 *
 * `POST /api/preview/exit` is public because it only deletes the caller's own preview cookie
 * (logout-equivalent: no read, no grant). That makes CSRF harmless, but "harmless" is an argument and a
 * header is a control. `Sec-Fetch-Site` is set by the browser and cannot be forged by page script, so a
 * cross-site POST to this path is refused here at the edge — the only layer that knows the public
 * origin (behind the proxy the API sees 127.0.0.1:port, so an API-side Origin check would compare the
 * wrong hosts).
 *
 * A missing header is allowed: curl, tests and non-browser clients do not send it, and they are not
 * CSRF vectors.
 */
export function refusesCrossSitePreviewExit(
  method: string,
  pathname: string,
  secFetchSite: string | undefined,
): boolean {
  if (method !== "POST" || pathname !== "/api/preview/exit") return false;
  return secFetchSite === "cross-site";
}
