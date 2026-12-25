import { type AuthActor, actorHasPermission, PERMISSIONS } from "@noname/auth";
import type { AuthorizationPort } from "../../kernel/auth/ports";
import { scopedId } from "../../kernel/auth/scoped-id";
import type { DocumentStorage } from "../../kernel/documents/ports";
import { authSubjectFromActor, isStoreAdmin } from "../auth/http/middleware";

const BLOCKED_DOCUMENT_TYPES = new Set([
  "layout",
  "page",
  "asset",
  "content_type",
  "tenant_settings",
]);

/** Same hybrid Keto check as HTTP content write — for rich-text collab ticket + WS join. */
export async function canEditContentDocument(
  authorization: AuthorizationPort,
  storage: Pick<DocumentStorage, "findCollectionSlug" | "findDocumentById">,
  orgId: string,
  contentDocumentId: string,
  actor: AuthActor,
): Promise<boolean> {
  if (!actorHasPermission(actor, PERMISSIONS.CONTENT_DRAFT_WRITE)) {
    return false;
  }

  const doc = await storage.findDocumentById(orgId, contentDocumentId);
  if (!doc || doc.orgId !== orgId || BLOCKED_DOCUMENT_TYPES.has(doc.type)) {
    return false;
  }

  if (isStoreAdmin(actor.permissions)) {
    return true;
  }

  const subject = authSubjectFromActor(actor);
  const collectionSlug = doc.collectionId
    ? await storage.findCollectionSlug(orgId, doc.collectionId)
    : null;

  if (collectionSlug) {
    const onCollection = await authorization.check({
      subject,
      permission: "edit",
      namespace: "Collection",
      objectId: scopedId(orgId, collectionSlug),
    });
    if (onCollection) return true;
  }

  return authorization.check({
    subject,
    permission: "edit",
    namespace: "Document",
    objectId: scopedId(orgId, doc.id),
  });
}
