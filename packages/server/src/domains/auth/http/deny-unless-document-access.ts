import type { AuthActor, PermissionKey } from "@noname/auth";
import type { Context } from "hono";
import { hasDocumentEditGrant } from "../../../kernel/auth/document-edit";
import {
  authSubjectFromActor,
  isStoreAdmin,
  requireActorPermission,
} from "../../../kernel/auth/http/guards";
import type { AuthorizationPort, ResourcePermission } from "../../../kernel/auth/ports";
import { scopedId } from "../../../kernel/auth/scoped-id";

/** Hybrid doc access: Postgres folder → Keto Collection check; fallback Document direct/share. */
export async function denyUnlessDocumentAccess(
  c: Context,
  platformPermission: PermissionKey,
  authorization: AuthorizationPort,
  doc: { id: string; collectionSlug: string | null },
  action: ResourcePermission,
  orgId: string,
): Promise<Response | null> {
  const actor = await requireActorPermission(c, platformPermission);
  if (actor instanceof Response) return actor;

  if (action === "publish" && actor.type === "agent") {
    return c.json({ error: "Forbidden" }, 403);
  }

  if (isStoreAdmin(actor.permissions)) {
    return null;
  }

  if (action === "edit") {
    // The shared rule the agent draft-apply path also uses (kernel/auth/document-edit).
    const allowed = await hasDocumentEditGrant(
      authorization,
      authSubjectFromActor(actor),
      doc,
      orgId,
    );
    return allowed ? null : c.json({ error: "Forbidden" }, 403);
  }

  const subject = authSubjectFromActor(actor);
  if (doc.collectionSlug) {
    const allowed = await authorization.check({
      subject,
      permission: action,
      namespace: "Collection",
      objectId: scopedId(orgId, doc.collectionSlug),
    });
    if (allowed) return null;
  }

  const onDocument = await authorization.check({
    subject,
    permission: action,
    namespace: "Document",
    objectId: scopedId(orgId, doc.id),
  });
  if (onDocument) return null;

  return c.json({ error: "Forbidden" }, 403);
}

/** When creating docs in a folder, actor must have Keto access on that folder (unless admin). */
export async function denyUnlessCollectionAccess(
  c: Context,
  actor: AuthActor,
  authorization: AuthorizationPort,
  collectionSlug: string | null | undefined,
  action: ResourcePermission,
  orgId: string,
): Promise<Response | null> {
  if (!collectionSlug) return null;
  if (isStoreAdmin(actor.permissions)) return null;

  const allowed = await authorization.check({
    subject: authSubjectFromActor(actor),
    permission: action,
    namespace: "Collection",
    objectId: scopedId(orgId, collectionSlug),
  });
  if (!allowed) {
    return c.json({ error: "Forbidden" }, 403);
  }
  return null;
}
