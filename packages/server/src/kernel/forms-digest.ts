import { createHash } from "node:crypto";

/**
 * The canonical digest a form definition is addressed by when an update must not overwrite a
 * concurrent save (RFC-FORM-004 §3; the same rule the agent-draft and promote paths apply).
 *
 * It lives in the kernel because two domains now need it — `ai-generation` binds patches to a
 * draft with it, and `forms` refuses an update whose `baseHash` no longer matches the stored
 * definition. Keeping it out of `ai-generation` avoids a `forms → ai` dependency for a hash.
 */
export function formDefinitionDigest(definition: unknown): string {
  return createHash("sha256").update(stableKey(definition)).digest("hex");
}

/** A stable serialization: two locale maps with the same entries in a different order are equal. */
export function stableKey(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableKey).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${stableKey(entry)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}
