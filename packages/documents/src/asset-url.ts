/**
 * Asset URL vocabulary (`EXT-02`).
 *
 * There is deliberately **no** constructor here that turns a storage key into a URL. That constructor —
 * `urlFromStorageKey` — was the seam that made every draft asset world-readable: anyone who knew a key could
 * write the public URL themselves. Asset URLs now arrive on the wire already minted by the server (a short-TTL
 * signed URL for private objects, the public delivery base for published ones), so a reader only has to pick
 * one out of the payload.
 */

/** The public delivery base — the CDN/custom domain in front of the published-assets bucket. */
export function assetPublicBaseUrl(): string {
  // The package has no Node type definitions: read the value structurally so the same module works
  // in the server and in a browser bundle (where the env is absent and the default applies).
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process
    ?.env;
  return env?.ASSET_PUBLIC_BASE_URL || "https://assets.noname.dev";
}

/** The URL a projected asset row carries for its original object: `data.original.url`, then `data.variants.original.url`. */
export function assetUrlFromData(data: unknown): string | null {
  if (typeof data !== "object" || data === null) return null;
  const record = data as Record<string, unknown>;

  const original = record.original as { url?: unknown } | undefined;
  if (typeof original?.url === "string" && original.url.trim() !== "") {
    return original.url;
  }

  const variants = record.variants as Record<string, { url?: unknown }> | undefined;
  const variantUrl = variants?.original?.url;
  return typeof variantUrl === "string" && variantUrl.trim() !== "" ? variantUrl : null;
}

/** Display icon for an asset row: the projected original URL, or null when the caller may not read the bytes. */
export function iconUrlFromAsset(asset: { data: unknown } | null): string | null {
  return asset ? assetUrlFromData(asset.data) : null;
}
