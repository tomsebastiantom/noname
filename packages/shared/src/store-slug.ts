/**
 * Store slug parsing and validation.
 * Used by: @noname/client, @noname/server, @noname/workers.
 */

const STORE_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const RESERVED_STORE_SLUGS = new Set([
  "admin",
  "api",
  "app",
  "assets",
  "auth",
  "cdn",
  "edge",
  "health",
  "localhost",
  "login",
  "preview",
  "static",
  "www",
]);

export function normalizeStoreSlug(input: string): string {
  return input.trim().toLowerCase();
}

export function assertValidStoreSlug(slug: string): void {
  const normalized = normalizeStoreSlug(slug);
  if (!normalized || normalized.length > 63) {
    throw new Error("Store slug must be 1–63 characters");
  }
  if (!STORE_SLUG_PATTERN.test(normalized)) {
    throw new Error("Store slug may only contain lowercase letters, numbers, and hyphens");
  }
  if (RESERVED_STORE_SLUGS.has(normalized)) {
    throw new Error(`Store slug "${normalized}" is reserved`);
  }
}

/** `preview.<slug>.<tld>` serves the same store with the preview environment (RFC-REVIEW-LINK-OPTIONS). */
export function isPreviewHost(host: string): boolean {
  const hostname = host.split(":")[0]?.trim() ?? "";
  return hostname.split(".")[0] === "preview";
}

/**
 * First subdomain label from a Host header or hostname (strips port; skips a `preview.` prefix).
 *
 * A reserved label is never a tenant: `www.example.com` and `api.example.com` are infrastructure, and
 * returning the label made them resolve to tenants that cannot exist (the same labels
 * `assertValidStoreSlug` refuses to create).
 */
export function storeSlugFromHost(host: string): string | null {
  const hostname = host.split(":")[0]?.trim() ?? "";
  const labels = hostname.split(".");
  const first = labels[0];
  if (!first || first === "localhost" || first === "127") return null;
  // A preview host is the tenant's slug one label deeper: preview.yoga.localhost -> yoga.
  const candidate = first === "preview" ? labels[1] : first;
  if (!candidate || RESERVED_STORE_SLUGS.has(candidate)) return null;
  return candidate;
}
