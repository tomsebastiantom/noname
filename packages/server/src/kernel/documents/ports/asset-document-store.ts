import type { DocumentDTO } from "./common";

/** Keyset position for the asset list ordered `created_at DESC, id ASC`. */
export interface AssetListPosition {
  createdAt: string;
  id: string;
}

export interface AssetListPageRequest {
  /** Fetches `limit + 1` rows so the service can tell whether another page exists. */
  limit: number;
  position: AssetListPosition | null;
}

/** One asset row plus the exact microsecond `created_at` literal used as its cursor key. */
export interface AssetListRow {
  asset: DocumentDTO;
  cursorCreatedAt: string;
}

/**
 * Assets as documents: the identity lookup that makes an upload idempotent.
 *
 * `findAssetByHash` is the only asset-shaped read the storage table offers — everything else an
 * asset service does is a document row, so this interface is one method by fact, not by taste.
 */
export interface AssetDocumentStore {
  findAssetByHash(orgId: string, hash: string): Promise<DocumentDTO | null>;
  /**
   * One keyset page of asset rows for an org, ordered newest first then id ascending.
   * The store applies the org/type filter and keyset predicate in SQL; no load-then-slice.
   */
  listAssetPage(orgId: string, page: AssetListPageRequest): Promise<AssetListRow[]>;
}
