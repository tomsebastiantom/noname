/**
 * Deterministic JSON for comparisons and fingerprints.
 *
 * Two places in this lane need "same data, whatever order it arrived in":
 *
 * - the seed compares a definition it authored against the row a `jsonb` column returned, and Postgres stores object keys
 *   in its own order (by length, then bytes), so `JSON.stringify` of the two is never equal and every `seed:demo` minted a
 *   new version;
 * - a parked `foreach` records a fingerprint of the list it iterates, so a resume can tell "the same list" from "a rebuilt
 *   list of the same length".
 *
 * Sorting keys recursively is the cheap, total answer. Arrays keep their order (it is data), only object keys are sorted.
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (typeof value !== "object" || value === null) return value;
  const record = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(record).sort()) out[key] = canonicalize(record[key]);
  return out;
}

/**
 * A short, stable fingerprint of a value: FNV-1a over the canonical JSON.
 *
 * Not a security hash — it exists to compare two values a run already stored against each other, not to resist an
 * adversary. The length is bounded by construction (`toString(36)` of a 32-bit value, ≤ 7 chars).
 */
export function fingerprintOf(value: unknown): string {
  const encoded = canonicalJson(value);
  let hash = 0x811c9dc5;
  for (let index = 0; index < encoded.length; index += 1) {
    hash ^= encoded.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}
