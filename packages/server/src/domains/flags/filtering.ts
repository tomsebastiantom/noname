import type { FlagDTO, FlagFilters } from "./ports";
import { SERVING_STATUSES } from "./shared/flag-status";

/**
 * Normalize the one filter vocabulary shared by wire mapping, list, count, cursor fingerprints,
 * agent reads and storage adapters. A wire `schemaId: ""` means explicit unscoped (`IS NULL`).
 */
export function normalizeFlagFilters(filters: FlagFilters = {}): FlagFilters {
  const q = filters.q?.trim();
  return {
    ...(filters.status !== undefined ? { status: filters.status } : {}),
    ...(filters.type !== undefined ? { type: filters.type } : {}),
    ...(filters.schemaId !== undefined
      ? { schemaId: filters.schemaId === "" ? null : filters.schemaId }
      : {}),
    ...(q ? { q } : {}),
  };
}

/** In-memory equivalent of the Postgres predicates, used by the mock adapter and tests. */
export function flagMatchesFilters(flag: FlagDTO, filters: FlagFilters): boolean {
  const normalized = normalizeFlagFilters(filters);
  if (normalized.status === "serving") {
    if (!SERVING_STATUSES.includes(flag.status)) return false;
  } else if (normalized.status && flag.status !== normalized.status) return false;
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
