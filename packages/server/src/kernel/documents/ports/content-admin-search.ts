import type { DocumentStatus } from "./common";

/**
 * The admin Content entries read model port (L10).
 *
 * This is deliberately separate from `DocumentStorage`: it is one query-shaped read model over
 * `content_admin_entries`, not another aggregate on the shared document store. The Postgres adapter
 * owns the keyset predicate and index-friendly ordering; the service owns cursor encoding and the
 * strict wire projection.
 */
export type ContentAdminSort = "updatedAt" | "createdAt" | "type" | "label" | "relevance";

export type ContentAdminDirection = "asc" | "desc";

/** Normalised filter/search/sort; every member participates in the cursor fingerprint. */
export interface ContentAdminEntryFilters {
  q: string | null;
  types: readonly string[];
  status: DocumentStatus | null;
  folderId: string | null;
  /** Only entries with a published slice in this locale. */
  locale: string | null;
  sort: ContentAdminSort;
  direction: ContentAdminDirection;
}

/**
 * Self-contained keyset position: `[sortKey, id]`. Timestamp sort keys are Postgres microseconds as
 * a decimal string (so microsecond precision survives the wire); relevance keys are a finite
 * `ts_rank_cd` double; type sort keys are the content-type name.
 */
export type ContentAdminCursorPosition = readonly [string, string] | readonly [number, string];

/** Internal row shape returned by the store; cursor keys never leave the service. */
export interface ContentAdminEntryRow {
  id: string;
  type: string;
  label: string;
  status: DocumentStatus;
  collectionId: string | null;
  createdAt: Date;
  updatedAt: Date;
  cursorCreatedAt: string;
  cursorUpdatedAt: string;
  rank: number;
}

export interface ContentAdminSearchPage {
  limit: number;
  position: ContentAdminCursorPosition | null;
}

export interface ContentAdminSearchStore {
  /** Returns at most `limit + 1` rows ordered by the validated sort/direction. */
  listEntries(
    orgId: string,
    filters: ContentAdminEntryFilters,
    page: ContentAdminSearchPage,
  ): Promise<ContentAdminEntryRow[]>;
}
