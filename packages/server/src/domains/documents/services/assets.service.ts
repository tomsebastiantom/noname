import { urlFromStorageKey } from "@noname/documents";
import type {
  AssetDocumentService,
  AssetDTO,
  DocumentStorage,
  UploadAssetInput,
} from "../../../kernel/documents/ports";
import { enrichAssetUrls, validateAssetMime } from "../assets/enrich";
import { AssetEvents } from "../events";
import { publishDocumentEvent } from "../publish-document-event";
import { requireAssetDocument } from "./document-guards";

function emitAssetProcessed(orgId: string, id: string, mimeType: string): void {
  if (mimeType.startsWith("image/")) {
    publishDocumentEvent(AssetEvents.PROCESSED, { orgId, id });
  }
}

export function createAssetsService(storage: DocumentStorage): AssetDocumentService {
  return {
    async create(orgId, input: UploadAssetInput) {
      validateAssetMime(input.mimeType);
      const assetId = crypto.randomUUID();
      const data: Record<string, unknown> = {
        fileName: input.fileName,
        mimeType: input.mimeType,
        fileSizeBytes: input.fileSizeBytes,
        storageKey: input.storageKey,
        hash: input.hash,
        original: {
          url: urlFromStorageKey(input.storageKey),
          width: input.width ?? null,
          height: input.height ?? null,
        },
        variants: input.variants ?? {},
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
      return dto;
    },

    async findByHash(orgId, hash) {
      const found = await storage.findAssetByHash(orgId, hash);
      // The same projection the other reads apply: a duplicate upload must not answer with un-enriched URLs.
      return found ? enrichAssetUrls(found as unknown as AssetDTO) : null;
    },

    get: async (orgId, documentId) => {
      const found = await storage.findDocumentById(orgId, documentId);
      if (!found || found.orgId !== orgId || found.type !== "asset") return null;
      return enrichAssetUrls(found as unknown as AssetDTO);
    },

    list: async (orgId) => {
      const rows = await storage.listDocuments(orgId, { type: "asset" });
      return rows.map((r) => enrichAssetUrls(r as unknown as AssetDTO)) as AssetDTO[];
    },

    async update(orgId, documentId, input) {
      const existing = await requireAssetDocument(storage, orgId, documentId);
      const data = { ...existing.data };
      if (input.altText !== undefined) data.altText = input.altText;
      if (input.caption !== undefined) data.caption = input.caption;
      if (input.focalPoint !== undefined) data.focalPoint = input.focalPoint;
      if (input.variants !== undefined) {
        data.variants = input.variants;
        emitAssetProcessed(orgId, existing.id, String(existing.data.mimeType ?? ""));
      }
      const updated = await storage.updateDocument(orgId, existing.id, data);
      return enrichAssetUrls(updated as unknown as AssetDTO);
    },

    async archive(orgId, documentId) {
      const existing = await requireAssetDocument(storage, orgId, documentId);
      // The announcement commits with the archive, so a crash cannot leave an archived asset nobody was told about (SRV-C-03).
      const archived = (await storage.archiveDocument(orgId, existing.id, {
        topic: AssetEvents.ARCHIVED,
        payload: { orgId, id: existing.id },
      })) as unknown as AssetDTO;
      return archived;
    },

    async delete(orgId, documentId) {
      const existing = await requireAssetDocument(storage, orgId, documentId);
      await storage.deleteDocument(orgId, existing.id);
    },

    async publish(orgId, documentId) {
      const existing = await requireAssetDocument(storage, orgId, documentId);
      const published = (await storage.publishDocument(orgId, existing.id, {
        topic: AssetEvents.PUBLISHED,
        payload: { orgId, id: existing.id },
      })) as unknown as AssetDTO;
      return published;
    },
  };
}
