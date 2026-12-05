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

/**
 * A slug that fails validation, as a type.
 *
 * `assertValidStoreSlug` used to throw a bare `Error`, so a reserved slug became a 500 wherever the
 * caller did not re-wrap it (the settings write did not). A named error lets the boundary map it to a
 * 400 deliberately, and lets a caller tell "the caller's input is wrong" from "something broke".
 */
export class InvalidStoreSlugError extends Error {
  readonly code = "INVALID_STORE_SLUG";
  constructor(message: string) {
    super(message);
    this.name = "InvalidStoreSlugError";
  }
}

export function normalizeStoreSlug(input: string): string {
  return input.trim().toLowerCase();
}

/**
 * The shape rule, as a predicate — the one spelling of the pattern.
 *
 * `assertValidStoreSlug` is the throwing form used by write paths; a boundary that needs a boolean (a
 * zod `refine`, a UI hint) calls this instead of copying the regex, which is how the provisioning route
 * came to accept `a--b` while the settings write rejected it.
 */
export function isValidStoreSlug(input: string): boolean {
  const normalized = normalizeStoreSlug(input);
  return normalized.length > 0 && normalized.length <= 63 && STORE_SLUG_PATTERN.test(normalized);
}

/**
 * True for an infrastructure label a tenant may never claim (`admin`, `api`, `preview`, …).
 *
 * Separate from the shape rule so a creation boundary can apply **both**: the provisioning route used
 * only the shape and happily accepted `admin`, which the settings write then refused — a tenant could
 * be created with a slug it could never save.
 */
export function isReservedStoreSlug(input: string): boolean {
  return RESERVED_STORE_SLUGS.has(normalizeStoreSlug(input));
}

export function assertValidStoreSlug(slug: string): void {
  const normalized = normalizeStoreSlug(slug);
  if (!normalized || normalized.length > 63) {
    throw new InvalidStoreSlugError("Store slug must be 1–63 characters");
  }
  if (!STORE_SLUG_PATTERN.test(normalized)) {
    throw new InvalidStoreSlugError(
      "Store slug may only contain lowercase letters, numbers, and hyphens",
    );
  }
  if (RESERVED_STORE_SLUGS.has(normalized)) {
    throw new InvalidStoreSlugError(`Store slug "${normalized}" is reserved`);
  }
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
