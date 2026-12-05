/**
 * Content-Security-Policy for the storefront HTML (CLI-03).
 *
 * The edge served the app shell with no CSP at all, so the only thing standing between a stored script and a visitor was the template's own care. The policy here is tight
 * on the two directives that matter for that — `script-src` and `object-src` — and looser only where the platform genuinely needs it:
 *
 * · `style-src 'unsafe-inline'` because the renderer sets style attributes for spec-driven layout;
 * · `img-src https:` because tenant media is served from arbitrary origins;
 * · `connect-src` includes the **identity issuer**, because the client exchanges codes and refreshes tokens against ZITADEL directly — omitting it would break sign-in
 *   in a way that looks like a network fault.
 *
 * `frame-ancestors 'none'` stops the admin being framed; `base-uri 'self'` stops a stored `<base>` from re-pointing relative URLs.
 */
export interface CspOptions {
  /** The identity provider's origin, from `ZITADEL_ISSUER`. */
  issuer?: string | null;
  /**
   * Origins allowed to frame this document. Absent means `'none'`; the form page passes its own site origin so a
   * tenant can embed its published form, while the admin shell stays unframeable.
   */
  frameAncestors?: readonly string[];
}

function originOf(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

export function storefrontCsp(options: CspOptions = {}): string {
  const issuer = originOf(options.issuer);
  const connect = ["'self'", ...(issuer ? [issuer] : [])].join(" ");

  return [
    "default-src 'self'",
    // Built assets are same-origin files; no inline script is needed or allowed.
    "script-src 'self'",
    // Spec-driven layout sets style attributes.
    "style-src 'self' 'unsafe-inline'",
    // Tenant media lives on arbitrary origins; data:/blob: cover generated previews.
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    // The client talks to the API through this same origin, and to the issuer for tokens.
    `connect-src ${connect}`,
    // Checkout is a redirect, not a frame; anything embedded must be none of ours.
    "frame-src 'none'",
    `frame-ancestors ${options.frameAncestors?.length ? options.frameAncestors.join(" ") : "'none'"}`,
    "object-src 'none'",
    "base-uri 'self'",
    // Sign-in posts the form to the identity provider.
    `form-action 'self'${issuer ? ` ${issuer}` : ""}`,
    "worker-src 'self' blob:",
  ].join("; ");
}
