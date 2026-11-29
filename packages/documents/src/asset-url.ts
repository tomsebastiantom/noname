/**
 * Asset URL vocabulary (moved out of the server so every layer can use it without importing the
 * documents domain). `iconUrlFromAsset` takes a structural shape — it only reads `data` — so the
 * caller's DTO stays its own type.
 */
export function assetPublicBaseUrl(): string {
  // The package has no Node type definitions: read the value structurally so the same module works
  // in the server and in a browser bundle (where the env is absent and the default applies).
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process
    ?.env;
  return env?.ASSET_PUBLIC_BASE_URL || "https://assets.noname.dev";
}

export function urlFromStorageKey(storageKey: string): string {
  return `${assetPublicBaseUrl()}/${storageKey}`;
}

/** Public URL for an asset row — storageKey, original.url, or variants.original.url. */
export function iconUrlFromAsset(asset: { data: unknown } | null): string | null {
  if (!asset) return null;
  const data = asset.data as Record<string, unknown>;
  const storageKey = typeof data.storageKey === "string" ? data.storageKey.trim() : "";
  if (storageKey) {
    return urlFromStorageKey(storageKey);
  }
  const original = data.original as { url?: string } | undefined;
  if (typeof original?.url === "string" && original.url.trim() !== "") {
    return original.url;
  }
  const variants = data.variants as Record<string, { url?: string }> | undefined;
  const variantUrl = variants?.original?.url;
  return typeof variantUrl === "string" && variantUrl.trim() !== "" ? variantUrl : null;
}
