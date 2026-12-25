import { hasPermission, isPermissionKey, type PermissionName } from "@noname/auth";
import type { AuthorizationPort, AuthSubject } from "../../kernel/auth/ports";
import { scopedId } from "../../kernel/auth/scoped-id";
import type { AgentActorGrant, AgentRunContext } from "./context";

/**
 * Does a run's delegating grant hold this permission?
 *
 * The rule is the shared reader's, not a copy of it: a kernel key is checked against the kernel set, a vertical key
 * (`commerce:orders_view`) against the vertical set — the two vocabularies are separate on purpose, and merging them
 * would let a kernel claim carrying a vertical-shaped string pass as a real vertical grant.
 *
 * A run with **no** grant is refused by the caller (`read-tools.ts`), never defaulted to "allowed": an internal run that
 * names no delegator has no reader behind it.
 */
export function grantHasPermission(
  grant: AgentActorGrant | null | undefined,
  permission: PermissionName,
): boolean {
  if (!grant) return false;
  if (isPermissionKey(permission)) return hasPermission(grant.permissions, permission);
  return (grant.verticalPermissions ?? []).some((granted) => granted === permission);
}

function agentSubject(agentSlug: string): AuthSubject {
  return { type: "Agent", id: agentSlug };
}

function userSubject(userId: string): AuthSubject {
  return { type: "User", id: userId };
}

async function userCanViewDocument(
  authorization: AuthorizationPort,
  userId: string,
  orgId: string,
  doc: { id: string; collectionSlug: string | null },
): Promise<boolean> {
  if (doc.collectionSlug) {
    const onFolder = await authorization.check({
      subject: userSubject(userId),
      permission: "view",
      namespace: "Collection",
      objectId: scopedId(orgId, doc.collectionSlug),
    });
    if (onFolder) return true;
  }
  return authorization.check({
    subject: userSubject(userId),
    permission: "view",
    namespace: "Document",
    objectId: scopedId(orgId, doc.id),
  });
}

async function userCanEditDocument(
  authorization: AuthorizationPort,
  userId: string,
  orgId: string,
  doc: { id: string; collectionSlug: string | null },
): Promise<boolean> {
  if (doc.collectionSlug) {
    const onFolder = await authorization.check({
      subject: userSubject(userId),
      permission: "edit",
      namespace: "Collection",
      objectId: scopedId(orgId, doc.collectionSlug),
    });
    if (onFolder) return true;
  }
  return authorization.check({
    subject: userSubject(userId),
    permission: "edit",
    namespace: "Document",
    objectId: scopedId(orgId, doc.id),
  });
}

/** Keto view check for a folder (Collection slug), with owner delegation. */
export async function agentCanViewCollection(
  authorization: AuthorizationPort,
  agentSlug: string,
  orgId: string,
  folderSlug: string,
  onBehalfOf?: string,
): Promise<boolean> {
  const onAgent = await authorization.check({
    subject: agentSubject(agentSlug),
    permission: "view",
    namespace: "Collection",
    objectId: scopedId(orgId, folderSlug),
  });
  if (onAgent) return true;
  if (!onBehalfOf) return false;
  return authorization.check({
    subject: userSubject(onBehalfOf),
    permission: "view",
    namespace: "Collection",
    objectId: scopedId(orgId, folderSlug),
  });
}

/** Task was started from the visual editor targeting this layout document. */
export function isEditorScopedLayout(
  runContext: Pick<AgentRunContext, "targetLayoutDocumentId"> | null,
  layoutDocumentId: string,
): boolean {
  return Boolean(
    runContext?.targetLayoutDocumentId && runContext.targetLayoutDocumentId === layoutDocumentId,
  );
}

/** Agent view, then agent owner (onBehalfOf) when orchestrating in the editor. */
export async function agentCanViewDocument(
  authorization: AuthorizationPort,
  agentSlug: string,
  orgId: string,
  doc: { id: string; collectionSlug: string | null },
  onBehalfOf?: string,
): Promise<boolean> {
  if (doc.collectionSlug) {
    const onFolder = await authorization.check({
      subject: agentSubject(agentSlug),
      permission: "view",
      namespace: "Collection",
      objectId: scopedId(orgId, doc.collectionSlug),
    });
    if (onFolder) return true;
  }

  const onDocument = await authorization.check({
    subject: agentSubject(agentSlug),
    permission: "view",
    namespace: "Document",
    objectId: scopedId(orgId, doc.id),
  });
  if (onDocument) return true;

  if (onBehalfOf) {
    return userCanViewDocument(authorization, onBehalfOf, orgId, doc);
  }
  return false;
}

/** Agent edit, then agent owner (onBehalfOf) when orchestrating in the editor. */
export async function agentCanEditDocument(
  authorization: AuthorizationPort,
  agentSlug: string,
  orgId: string,
  doc: { id: string; collectionSlug: string | null },
  onBehalfOf?: string,
): Promise<boolean> {
  if (doc.collectionSlug) {
    const onFolder = await authorization.check({
      subject: agentSubject(agentSlug),
      permission: "edit",
      namespace: "Collection",
      objectId: scopedId(orgId, doc.collectionSlug),
    });
    if (onFolder) return true;
  }

  const onDocument = await authorization.check({
    subject: agentSubject(agentSlug),
    permission: "edit",
    namespace: "Document",
    objectId: scopedId(orgId, doc.id),
  });
  if (onDocument) return true;

  if (onBehalfOf) {
    return userCanEditDocument(authorization, onBehalfOf, orgId, doc);
  }
  return false;
}
