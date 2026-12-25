import { type AuthActor, actorHasPermission, PERMISSIONS } from "@noname/auth";
import type { AuthorizationPort } from "../../kernel/auth/ports";
import { scopedId } from "../../kernel/auth/scoped-id";
import type { DocumentStorage } from "../../kernel/documents/ports";
import { authSubjectFromActor, isStoreAdmin } from "../auth/http/middleware";

/** Same hybrid Keto check as HTTP layout write — for collab ticket + WS join. */
export async function canEditLayoutDocument(
  authorization: AuthorizationPort,
  storage: Pick<DocumentStorage, "findCollectionSlug" | "findDocumentById">,
  orgId: string,
  layoutDocumentId: string,
  actor: AuthActor,
): Promise<boolean> {
  if (!actorHasPermission(actor, PERMISSIONS.LAYOUT_DRAFT_WRITE)) {
    return false;
  }

  const doc = await storage.findDocumentById(orgId, layoutDocumentId);
  if (!doc || doc.orgId !== orgId || doc.type !== "layout") {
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
