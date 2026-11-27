/**
 * Same-origin storefront URL that previews one audience (RFC-PREVIEW-002 S3).
 *
 * The admin already runs on the tenant host, so the origin is correct by construction — no slug
 * lookup. The key shape is validated server-side; this only encodes. The origin is a parameter so
 * the builder is pure and testable without a DOM.
 */
export function previewStorefrontUrl(
  audienceKey: string,
  origin: string = typeof window === "undefined" ? "http://localhost" : window.location.origin,
): string {
  const url = new URL("/", origin);
  url.searchParams.set("previewAudience", audienceKey);
  return url.toString();
}
