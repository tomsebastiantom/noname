import type { DocumentDTO } from "./common";

/**
 * Assets as documents: the identity lookup that makes an upload idempotent.
 *
 * `findAssetByHash` is the only asset-shaped read the storage table offers — everything else an
 * asset service does is a document row, so this interface is one method by fact, not by taste.
 */
export interface AssetDocumentStore {
  findAssetByHash(orgId: string, hash: string): Promise<DocumentDTO | null>;
}
