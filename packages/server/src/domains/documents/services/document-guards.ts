import type { DocumentDTO, DocumentRowStore } from "../../../kernel/documents/ports";
import { NotFoundError } from "../../../kernel/errors/domain-error";
import { isPublished } from "../shared/document-status";

export async function requireAssetDocument(
  storage: DocumentRowStore,
  orgId: string,
  documentId: string,
): Promise<DocumentDTO> {
  const existing = await storage.findDocumentById(orgId, documentId);
  if (!existing || existing.orgId !== orgId || existing.type !== "asset") {
    throw new NotFoundError("Asset", documentId);
  }
  return existing;
}

export async function requireLayoutDocument(
  storage: DocumentRowStore,
  documentId: string,
  // Required, not optional: an omitted org used to skip the tenant check
  // entirely, which is worse than no check because it reads as guarded.
  orgId: string,
): Promise<DocumentDTO> {
  const existing = await storage.findDocumentById(orgId, documentId);
  if (!existing || existing.orgId !== orgId || existing.type !== "layout") {
    throw new NotFoundError("LayoutDocument", documentId);
  }
  return existing;
}

export async function requirePublishedLayout(
  storage: DocumentRowStore,
  orgId: string,
  templateName: string,
  segment = "default",
): Promise<DocumentDTO> {
  const row = await storage.findDocument(orgId, "layout", templateName, segment);
  if (!row || !isPublished(row)) {
    throw new NotFoundError("LayoutDocument", `${templateName} (published ${segment})`);
  }
  return row;
}

export async function requireContentEntry(
  storage: DocumentRowStore,
  orgId: string,
  type: string,
  documentId: string,
): Promise<DocumentDTO> {
  const existing = await storage.findDocumentById(orgId, documentId);
  if (!existing || existing.orgId !== orgId || existing.type !== type) {
    throw new NotFoundError("ContentEntry", `${type}/${documentId}`);
  }
  return existing;
}
