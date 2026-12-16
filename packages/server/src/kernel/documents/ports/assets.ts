import type { AssetListPageRequest } from "./asset-document-store";
import type { DocumentDTO } from "./common";

/** One generated image variant of an asset, as it appears on the wire: a URL the server minted for this response. */
export interface AssetVariant {
  url: string;
  width: number | null;
  height: number | null;
  format?: string;
}

/** A variant as the storage adapter addressed it: a content-addressed key, no URL (`EXT-02`). */
export interface AssetVariantInput {
  key: string;
  width: number | null;
  height: number | null;
  format?: string;
}

/**
 * Proof that an asset read was authorised before its URL was minted (`EXT-02`).
 *
 * The type is structural, but it is not constructible in practice: the documents domain registers grants in a
 * `WeakSet` and the signing port refuses anything that was not registered by `grantAssetRead`, which a route
 * calls only after `denyUnless` passed. Keeping the type in the port lets the service express "this read was
 * checked" without the kernel importing the domain.
 */
export interface AssetReadGrant {
  readonly orgId: string;
  readonly actorId: string;
  readonly source: "asset.read";
}

export interface AssetDTO extends DocumentDTO {
  type: "asset";
}

export interface UploadAssetInput {
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  // Binary storage key (where the bytes live — a digest-addressed object key, never a URL).
  storageKey: string;
  width?: number | null;
  height?: number | null;
  altText?: string | null;
  caption?: string | null;
  focalPoint?: { x: number; y: number } | null;
  variants?: Record<string, AssetVariantInput>;
  hash?: string;
}

/** One projected asset row plus the exact microsecond cursor key the store returned. */
export interface AssetPageRow {
  asset: AssetDTO;
  cursorCreatedAt: string;
}

export interface AssetDocumentService {
  /**
   * Every read takes an **optional** grant: with one, draft rows project to short-TTL signed URLs; without
   * one they project to no URL at all (`published` rows still project to their public delivery URL). There is
   * no overload that mints a private URL without a grant.
   */
  create(orgId: string, input: UploadAssetInput, grant?: AssetReadGrant): Promise<AssetDTO>;
  get(orgId: string, assetId: string, grant?: AssetReadGrant): Promise<AssetDTO | null>;
  /**
   * One keyset page request over the assets ordered `createdAt DESC, id ASC`. Returns at most
   * `limit + 1` projected rows; the HTTP layer builds the standard page/cursor.
   */
  list(
    orgId: string,
    grant: AssetReadGrant | undefined,
    page: AssetListPageRequest,
  ): Promise<AssetPageRow[]>;
  update(
    orgId: string,
    assetId: string,
    data: Partial<UploadAssetInput>,
    grant?: AssetReadGrant,
  ): Promise<AssetDTO>;
  archive(orgId: string, assetId: string, grant?: AssetReadGrant): Promise<AssetDTO>;
  delete(orgId: string, assetId: string): Promise<void>;
  publish(orgId: string, assetId: string, grant?: AssetReadGrant): Promise<AssetDTO>;
  findByHash(orgId: string, hash: string, grant?: AssetReadGrant): Promise<AssetDTO | null>;
}
