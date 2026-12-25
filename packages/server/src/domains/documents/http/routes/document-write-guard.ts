import type { PermissionKey } from "@noname/auth";
import type { Context } from "hono";
import type { AuthorizationPort } from "../../../../kernel/auth/ports";
import type { DocumentStorage } from "../../../../kernel/documents/ports";
import { denyUnless, denyUnlessDocumentAccess } from "../../../auth/http/middleware";

/** Platform permission + hybrid Keto when document id is known. */
export async function denyUnlessDocumentWrite(
  c: Context,
  platformPermission: PermissionKey,
  authorization: AuthorizationPort,
  storage: Pick<DocumentStorage, "findCollectionSlug" | "findDocumentById">,
  orgId: string,
  documentId: string | null | undefined,
): Promise<Response | null> {
  if (!documentId) {
    return denyUnless(c, platformPermission);
  }
  const doc = await storage.findDocumentById(orgId, documentId);
  if (!doc || doc.orgId !== orgId) {
    return c.json({ error: "Not found" }, 404);
  }
  const collectionSlug = doc.collectionId
    ? await storage.findCollectionSlug(orgId, doc.collectionId)
    : null;
  return denyUnlessDocumentAccess(
    c,
    platformPermission,
    authorization,
    {
      id: doc.id,
      collectionSlug,
    },
    "edit",
    orgId,
  );
}

export async function denyUnlessDocumentPublish(
  c: Context,
  platformPermission: PermissionKey,
  authorization: AuthorizationPort,
  storage: Pick<DocumentStorage, "findCollectionSlug" | "findDocumentById">,
  orgId: string,
  documentId: string,
): Promise<Response | null> {
  const doc = await storage.findDocumentById(orgId, documentId);
  if (!doc || doc.orgId !== orgId) {
    return c.json({ error: "Not found" }, 404);
  }
  const collectionSlug = doc.collectionId
    ? await storage.findCollectionSlug(orgId, doc.collectionId)
    : null;
  return denyUnlessDocumentAccess(
    c,
    platformPermission,
    authorization,
    {
      id: doc.id,
      collectionSlug,
    },
    "publish",
    orgId,
  );
}
