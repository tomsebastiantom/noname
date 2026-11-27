/**
 * Cookies the edge forwards to the origin, and nothing else.
 *
 * The edge authenticates with its own HMAC/assertion headers and forwards the caller's token as
 * `Authorization`. The origin owns cookie-backed *data* features only — currently the preview session
 * (`nn_preview`), whose token it verifies with its own secret. Everything else stays at the edge:
 * blanket `Cookie` forwarding is what nginx does, but this proxy already constructs its headers, so
 * least privilege is cheap here.
 */
export const FORWARDED_COOKIES: readonly string[] = ["nn_preview", "__Host-nn_preview"];

/** Build the upstream `Cookie` header from the browser's, keeping only the allowlisted names. */
export function forwardedCookieHeader(cookieHeader: string | undefined): string | null {
  if (!cookieHeader?.trim()) return null;
  const picked: string[] = [];
  for (const part of cookieHeader.split(";")) {
    const piece = part.trim();
    if (!piece) continue;
    const separator = piece.indexOf("=");
    if (separator <= 0) continue;
    const name = piece.slice(0, separator).trim();
    if (FORWARDED_COOKIES.includes(name)) picked.push(piece);
  }
  return picked.length > 0 ? picked.join("; ") : null;
}
