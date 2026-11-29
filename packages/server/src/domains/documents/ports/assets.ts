import type { DocumentDTO } from "./common";

export interface AssetVariant {
  url: string;
  width: number | null;
  height: number | null;
  format?: string;
}

export interface AssetDTO extends DocumentDTO {
  type: "asset";
}

export interface UploadAssetInput {
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  // Binary storage key (where the bytes live, e.g. R2 object key).
  storageKey: string;
  width?: number | null;
  height?: number | null;
  altText?: string | null;
  caption?: string | null;
  focalPoint?: { x: number; y: number } | null;
  variants?: Record<string, AssetVariant>;
  hash?: string;
}

// ---------------------------------------------------------------------------
// PAGE / PAGE_TREE types — routing layer.
// ---------------------------------------------------------------------------

export interface AssetDocumentService {
  create(orgId: string, input: UploadAssetInput): Promise<AssetDTO>;
  get(orgId: string, assetId: string): Promise<AssetDTO | null>;
  list(orgId: string): Promise<AssetDTO[]>;
  update(orgId: string, assetId: string, data: Partial<UploadAssetInput>): Promise<AssetDTO>;
  archive(orgId: string, assetId: string): Promise<AssetDTO>;
  delete(orgId: string, assetId: string): Promise<void>;
  publish(orgId: string, assetId: string): Promise<AssetDTO>;
  findByHash(orgId: string, hash: string): Promise<AssetDTO | null>;
}
