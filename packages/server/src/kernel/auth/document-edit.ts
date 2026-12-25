import type { AuthorizationPort, AuthSubject } from "./ports";
import { scopedId } from "./scoped-id";

/**
 * The one document-edit grant rule: Keto on the folder, else on the document (CON / hybrid doc access).
 *
 * Extracted from `deny-unless-document-access.ts` so the human route and the agent draft-apply path cannot drift:
 * an agent apply must answer "may this person edit this document?" with the same decision the human edit makes.
 */
export async function hasDocumentEditGrant(
  authorization: AuthorizationPort,
  subject: AuthSubject,
  doc: { id: string; collectionSlug: string | null },
  orgId: string,
): Promise<boolean> {
  if (doc.collectionSlug) {
    const onCollection = await authorization.check({
      subject,
      permission: "edit",
      namespace: "Collection",
      objectId: scopedId(orgId, doc.collectionSlug),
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
