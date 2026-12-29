import type {
  AssetDocumentService,
  AssetDocumentStore,
  AssetDTO,
  AssetListPageQuery,
  AssetReadGrant,
  DocumentRowStore,
} from "../../../kernel/documents/ports";
import { DomainError } from "../../../kernel/errors/domain-error";
import type { AssetBinaryStorage } from "../assets/binary";
import { projectAssetUrls, storedVariantEntries, validateAssetMime } from "../assets/enrich";
import { AssetEvents } from "../events";
import { assertDocumentWritable } from "../shared/document-status";
import { publishDocumentEvent } from "../publish-document-event";
import { requireAssetDocument } from "./document-guards";

function emitAssetProcessed(orgId: string, id: string, mimeType: string): void {
  if (mimeType.startsWith("image/")) {
    publishDocumentEvent(AssetEvents.PROCESSED, { orgId, id });
  }
}

// The asset aggregate is the row store plus one identity lookup, findAssetByHash (SRV-CX-02 increment 4).
type AssetStores = AssetDocumentStore & DocumentRowStore;

export function createAssetsService(
  storage: AssetStores,
  binary: AssetBinaryStorage,
): AssetDocumentService {
  /**
   * The single projection point. A grant minted for a different organisation is a bug, not a weaker read: the
   * asset rows of tenant A must never be signed for a reader acting in tenant B.
   */
  const toWire = (dto: AssetDTO, grant?: AssetReadGrant): AssetDTO => {
    if (grant && grant.orgId !== dto.orgId) {
      throw new DomainError("asset read grant does not cover this organisation", "FORBIDDEN", 403, {
        reason: "grant-org-mismatch",
      });
    }
    return projectAssetUrls(dto, binary, grant ? { grant } : {});
  };

  return {
    async create(orgId, input, grant) {
      validateAssetMime(input.mimeType);
      const assetId = crypto.randomUUID();
      const variants = input.variants ?? {};
      // The original's key is the row's storage address; a variant never owns the row.
      const storageKey = variants.original?.key ?? input.storageKey;
      const data: Record<string, unknown> = {
        fileName: input.fileName,
        mimeType: input.mimeType,
        fileSizeBytes: input.fileSizeBytes,
        // Digest-addressed object key (`assets/v1/<org>/<digest>/<variant>`), never a URL.
        storageKey,
        // Which key/URL shape this row was written against (assets retried with EXT-02 = 2).
        keySchemeVersion: 2,
        hash: input.hash,
        variants,
        altText: input.altText ?? null,
        caption: input.caption ?? null,
        focalPoint: input.focalPoint ?? null,
        uploadedAt: new Date().toISOString(),
      };
      const saved = await storage.createDocument({
        orgId,
        type: "asset",
        key: assetId,
        data,
        status: "draft",
      });
      const dto = saved as unknown as AssetDTO;
      publishDocumentEvent(AssetEvents.CREATED, { orgId, id: dto.id });
      publishDocumentEvent(AssetEvents.UPLOADED, { orgId, id: dto.id });
      emitAssetProcessed(orgId, dto.id, input.mimeType);
      return toWire(dto, grant);
    },

    async findByHash(orgId, hash, grant) {
      const found = await storage.findAssetByHash(orgId, hash);
      return found ? toWire(found as unknown as AssetDTO, grant) : null;
    },

    async get(orgId, documentId, grant) {
      const found = await storage.findDocumentById(orgId, documentId);
      if (!found || found.orgId !== orgId || found.type !== "asset") return null;
      return toWire(found as unknown as AssetDTO, grant);
    },

    async list(orgId, grant, page: AssetListPageQuery) {
      const rows = await storage.listAssetPage(orgId, page);
      return rows.map((row) => ({
        asset: toWire(row.asset as unknown as AssetDTO, grant),
        cursorCreatedAt: row.cursorCreatedAt,
      }));
    },

    async update(orgId, documentId, input, grant) {
      const existing = await requireAssetDocument(storage, orgId, documentId);
      assertDocumentWritable(existing);
      const data = { ...existing.data };
      if (input.altText !== undefined) data.altText = input.altText;
      if (input.caption !== undefined) data.caption = input.caption;
      if (input.focalPoint !== undefined) data.focalPoint = input.focalPoint;
      if (input.variants !== undefined) {
        data.variants = input.variants;
        data.keySchemeVersion = 2;
        emitAssetProcessed(orgId, existing.id, String(existing.data.mimeType ?? ""));
      }
      const updated = await storage.updateDocument(orgId, existing.id, data);
      return toWire(updated as unknown as AssetDTO, grant);
    },

    async archive(orgId, documentId, grant) {
      const existing = await requireAssetDocument(storage, orgId, documentId);
      // The announcement commits with the archive, so a crash cannot leave an archived asset nobody was told about (SRV-C-03).
      const archived = (await storage.archiveDocument(orgId, existing.id, {
        topic: AssetEvents.ARCHIVED,
        payload: { orgId, id: existing.id },
      })) as unknown as AssetDTO;
      return toWire(archived, grant);
    },

    async delete(orgId, documentId) {
      const existing = await requireAssetDocument(storage, orgId, documentId);
      await storage.deleteDocument(orgId, existing.id);
    },

    async publish(orgId, documentId, grant) {
      const existing = await requireAssetDocument(storage, orgId, documentId);
      assertDocumentWritable(existing);
      // Publication is what makes the bytes public, so the copy happens **before** the status flip: a row
      // that says `published` always has its objects in the public bucket. Promotion is idempotent.
      const keys = Object.values(storedVariantEntries(existing.data)).map((entry) => entry.key);
      await binary.promote(keys);
      const published = (await storage.publishDocument(orgId, existing.id, {
        topic: AssetEvents.PUBLISHED,
        payload: { orgId, id: existing.id },
      })) as unknown as AssetDTO;
      return toWire(published, grant);
    },
  };
}
