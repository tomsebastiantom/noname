/**
 * Client-side asset URL reading (`EXT-02`).
 *
 * The client no longer builds asset URLs from storage keys — that was the public-URL constructor, and it made
 * the browser an authority on where private bytes live. The server mints the URL (`signedUrl` behind a
 * permission check, or the public delivery base for a published asset) and the client only picks it up.
 */
export function assetUrlFromData(data: Record<string, unknown>): string | null {
  const original = data.original as { url?: unknown } | undefined;
  if (typeof original?.url === "string" && original.url.trim() !== "") {
    return original.url;
  }
  const variants = data.variants as Record<string, { url?: unknown }> | undefined;
  const variantUrl = variants?.original?.url;
  return typeof variantUrl === "string" && variantUrl.trim() !== "" ? variantUrl : null;
}
