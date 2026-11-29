/**
 * Seeding must be re-runnable.
 *
 * Two steps used to change state on every run: the publishable key was rotated (invalidating every open
 * storefront's key) and IdP icons were uploaded again (new documents each time). Both decisions are small and
 * pure, so they are here with tests instead of being buried in a profile.
 */

/** Rotate only when the tenant has no key yet; an existing key is reused as-is. */
export async function resolvePublishableKey(
  current: string | null | undefined,
  rotate: () => Promise<string | null>,
): Promise<{ key: string | null; rotated: boolean }> {
  if (current?.trim()) return { key: current, rotated: false };
  return { key: await rotate(), rotated: true };
}

/** The document id of an existing icon, so a re-run reuses the upload instead of creating another. */
export function existingIconDocumentId(icon: unknown): string | null {
  if (!icon || typeof icon !== "object" || Array.isArray(icon)) return null;
  const id = (icon as { documentId?: unknown }).documentId;
  return typeof id === "string" && id.trim() ? id : null;
}
