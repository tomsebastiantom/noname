import { createHash } from "node:crypto";

/**
 * Deterministic digest of a content-type schema.
 *
 * The seeder created the `page` content type only when the name was missing and then returned — so a changed
 * seed schema never reached an existing tenant, and there was no way to tell "already correct" from "drifted".
 * Comparing a digest makes both cases explicit and lets the seeder re-sync instead of guessing.
 */
export function schemaDigest(schema: unknown): string {
  return createHash("sha256").update(stableStringify(schema)).digest("hex").slice(0, 32);
}

/** JSON with sorted object keys (arrays keep their order — field order is meaningful in a form). */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(",")}}`;
}

/** True when a stored schema differs from the seed's schema. */
export function schemaDrifted(current: unknown, expected: unknown): boolean {
  return schemaDigest(current) !== schemaDigest(expected);
}
