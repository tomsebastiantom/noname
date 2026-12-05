/**
 * Cross-site guard for the public preview endpoints.
 *
 * Two preview routes are public because the caller cannot be authenticated the normal way:
 *
 * - `POST /api/preview/exit` only deletes the caller's own preview cookie (logout-equivalent: no read, no
 *   grant), and the toolbar that calls it lives on the storefront, where the editor's fetch carries no
 *   bearer header;
 * - `POST /api/preview/share/:token/approval` is the reviewer's action: the token is the credential, and a
 *   reviewer has no account at all.
 *
 * "CSRF is harmless here" is an argument, not a control. A cross-site `form` POST can absolutely hit
 * either path — the approval one would record a decision the reviewer never made. `Sec-Fetch-Site` is set
 * by the browser and cannot be forged by page script, so a cross-site POST to these paths is refused at
 * the edge, the only layer that knows the public origin (behind the proxy the API sees `127.0.0.1:port`,
 * so an API-side Origin check would compare the wrong hosts).
 *
 * A missing header is allowed: curl, tests, server-rendered forms and non-browser clients do not send it,
 * and they are not CSRF vectors.
 */
const GUARDED_POST_PATHS: readonly RegExp[] = [
  /^\/api\/preview\/exit$/,
  /^\/api\/preview\/share\/[^/]+\/approval$/,
];

export function refusesCrossSitePreviewMutation(
  method: string,
  pathname: string,
  secFetchSite: string | undefined,
): boolean {
  if (method !== "POST") return false;
  if (!GUARDED_POST_PATHS.some((pattern) => pattern.test(pathname))) return false;
  return secFetchSite === "cross-site";
}
