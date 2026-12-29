import type { FlagStatus, FlagType } from "@noname/contracts";

/** The agent tool's complete view of a flag: no targeting, scope, owner or internal ids. */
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
  /** Caller-validated page size, bounded to the agent read cap. */
  limit: number;
}

export interface FlagSummaryPage {
  items: FlagSummary[];
  /** Count from the same filters; it is a separate read from the page snapshot. */
  total: number;
  /** The list read found at least one more row than `items`. May reflect a snapshot different from `total`. */
  truncated: boolean;
}

/**
 * Consumer-owned read port for the agent's flag summaries. The flags domain supplies a structural
 * implementation (`createFlagSummaryReader`) and the composition root compile-checks assignability.
 */
export interface FlagSummaryReader {
  summarizeFlags(orgId: string, query: FlagSummaryQuery): Promise<FlagSummaryPage>;
}
