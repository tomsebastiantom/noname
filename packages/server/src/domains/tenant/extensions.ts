/**
 * First-party extensions a tenant may enable.
 *
 * The client loads whatever the manifest lists, but the manifest came from a settings field nobody validated:
 * an unknown name was written happily, the client skipped it (its loader does not exist), and the tenant believed
 * an extension was on (EXT-04). The list is server-owned, and a guard test keeps it equal to the client's loaders.
 */
export const KNOWN_EXTENSION_NAMES = ["commerce"] as const;

export type KnownExtensionName = (typeof KNOWN_EXTENSION_NAMES)[number];

export type ExtensionListResult =
  | { ok: true; extensions: string[] }
  | { ok: false; unknown: string[] };

/** Validate a requested extension list: known names only, no duplicates, stable order. */
export function validateExtensionList(input: unknown): ExtensionListResult {
  if (input === undefined) return { ok: true, extensions: [] };
  if (!Array.isArray(input)) return { ok: false, unknown: [] };

  const unknown: string[] = [];
  const seen = new Set<string>();
  for (const value of input) {
    if (typeof value !== "string" || !value.trim()) {
      unknown.push(String(value));
      continue;
    }
    const name = value.trim();
    if (!(KNOWN_EXTENSION_NAMES as readonly string[]).includes(name)) {
      unknown.push(name);
      continue;
    }
    seen.add(name);
  }

  return unknown.length > 0 ? { ok: false, unknown } : { ok: true, extensions: [...seen].sort() };
}
