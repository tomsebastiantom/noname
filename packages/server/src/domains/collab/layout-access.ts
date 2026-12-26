import { type AuthActor, actorHasPermission, PERMISSIONS } from "@noname/auth";
import { hasDocumentEditGrant } from "../../kernel/auth/document-edit";
import type { AuthorizationPort } from "../../kernel/auth/ports";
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

  const collectionSlug = doc.collectionId
    ? await storage.findCollectionSlug(orgId, doc.collectionId)
    : null;

  // The collab ticket must answer the same edit-grant question as the human layout write, so it
  // uses the one shared rule instead of carrying a second copy that can drift.
  return hasDocumentEditGrant(
    authorization,
    authSubjectFromActor(actor),
    { id: doc.id, collectionSlug },
    orgId,
  );
}
