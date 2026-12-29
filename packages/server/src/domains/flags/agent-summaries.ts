import type { FlagStatus, FlagType } from "@noname/contracts";
import { normalizeFlagFilters } from "./filtering";
import type { FlagStorage } from "./ports";

/** Agent-facing summary row: deliberately smaller than the flag DTO. */
export interface FlagSummary {
  key: string;
  type: FlagType;
  description: string;
  status: FlagStatus;
  defaultValue: unknown;
  /** ISO-8601 UTC timestamp string. */
  updatedAt: string;
}

export interface FlagSummaryQuery {
  q?: string;
  status?: FlagStatus;
  type?: FlagType;
  /** Caller-validated page size, bounded by the agent read cap. */
  limit: number;
}

export interface FlagSummaryPage {
  items: FlagSummary[];
  /** Count for the same filters; a separate read from the page snapshot. */
  total: number;
  /** `listPage` found an extra row beyond the returned items. */
  truncated: boolean;
}

/**
 * Structurally matches the agent-owned `FlagSummaryReader`; the flags domain deliberately does not
 * import the agent domain, and the composition root owns the compile-time assignment.
 */
export interface FlagSummaryReader {
  summarizeFlags(orgId: string, query: FlagSummaryQuery): Promise<FlagSummaryPage>;
}

/**
 * Implement the agent's narrow summary read over the flag storage contract.
 *
 * The raw storage page returns `limit + 1` rows, so the extra row decides truncation without
 * signing a cursor. Only the summary fields leave the flags domain; targeting and scope never do.
 */
export function createFlagSummaryReader(storage: FlagStorage): FlagSummaryReader {
  return {
    async summarizeFlags(orgId, query) {
      const filters = normalizeFlagFilters({
        ...(query.q !== undefined ? { q: query.q } : {}),
        ...(query.status !== undefined ? { status: query.status } : {}),
        ...(query.type !== undefined ? { type: query.type } : {}),
      });
      if (!Number.isFinite(query.limit)) {
        throw new RangeError("flag summary limit must be a finite number");
      }
      const limit = Math.max(1, Math.floor(query.limit));
      const [rows, total] = await Promise.all([
        storage.listPage(orgId, filters, { limit, position: null }),
        storage.count(orgId, filters),
      ]);
      return {
        items: rows.slice(0, limit).map((flag) => ({
          key: flag.key,
          type: flag.type,
          description: flag.description,
          status: flag.status,
          defaultValue: flag.defaultValue,
          updatedAt: flag.updatedAt.toISOString(),
        })),
        total,
        truncated: rows.length > limit,
      };
    },
  };
}
