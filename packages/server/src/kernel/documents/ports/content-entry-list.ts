import type { DocumentDTO } from "./common";

/**
 * Stable collection kind for the per-type content-entry list cursor. The shared cursor codec binds
 * the token to this kind and to the content type, so one type's cursor can never page another.
 */
export const CONTENT_ENTRY_LIST_CURSOR_KIND = "documents.content.list";

/** Self-contained keyset position: exact `created_at` microseconds + id (the unique tie-breaker). */
export type ContentEntryCursorPosition = readonly [string, string];

export interface ContentEntryListPageRequest {
  limit: number;
  position: ContentEntryCursorPosition | null;
  /** Exact top-level `data->>field = value` filter; bound into the cursor fingerprint. */
  filter?: { field: string; value: string };
}

/** A live entry row with the exact microsecond cursor key read from Postgres. */
export type ContentEntryListRow = DocumentDTO & { cursorCreatedAt: string };

/**
 * Type-scoped keyset list for the full content-entry rows (`GET /api/documents/:type`).
 *
 * Entries are ordered `created_at DESC, id ASC` — the existing
 * `documents_org_type_created_id_idx` index carries exactly that order. Only live rows are listed:
 * preview copies are a separate environment and must never appear as a second logical entry.
 * The store returns at most `limit + 1` rows so the service can emit a factual next cursor.
 */
export interface ContentEntryListStore {
  listContentEntryRows(
    orgId: string,
    type: string,
    page: ContentEntryListPageRequest,
  ): Promise<ContentEntryListRow[]>;
}
