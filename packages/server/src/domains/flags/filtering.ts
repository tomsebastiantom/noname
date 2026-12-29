import type { FlagDTO, FlagFilters } from "./ports";

/** Normalize the one filter vocabulary shared by list, count and cursor fingerprints. */
export function normalizeFlagFilters(filters: FlagFilters = {}): FlagFilters {
  const q = filters.q?.trim();
  return {
    ...(filters.status !== undefined ? { status: filters.status } : {}),
    ...(filters.type !== undefined ? { type: filters.type } : {}),
    ...(filters.schemaId !== undefined ? { schemaId: filters.schemaId } : {}),
    ...(q ? { q } : {}),
  };
}

/** Escape LIKE metacharacters so search text matches literally, with backslash as the escape. */
export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

/** The case-insensitive contains pattern for a non-empty trimmed search. */
export function flagSearchPattern(q: string): string {
  return `%${escapeLikePattern(q.trim())}%`;
}

/** In-memory equivalent of the Postgres predicates, used by the mock adapter and tests. */
export function flagMatchesFilters(flag: FlagDTO, filters: FlagFilters): boolean {
  const normalized = normalizeFlagFilters(filters);
  if (normalized.status && flag.status !== normalized.status) return false;
  if (normalized.type && flag.type !== normalized.type) return false;
  if (normalized.schemaId !== undefined && flag.schemaId !== normalized.schemaId) return false;
  if (normalized.q) {
    const needle = normalized.q.toLowerCase();
    if (
      !flag.key.toLowerCase().includes(needle) &&
      !flag.description.toLowerCase().includes(needle)
    ) {
      return false;
    }
  }
  return true;
}
