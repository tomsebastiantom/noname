import { documentOpRouteTable, documentOpsQuerySchema } from "@noname/contracts";
import type { Hono } from "hono";
import { ValidationError } from "../../../../kernel/errors/domain-error";
import { parsePageQuery, parsePageRequest, pageFromRows } from "../../../../kernel/http/pagination";
import { parseWire } from "../../../../kernel/http/parsed-response";
import { notFound, ok } from "../../../../kernel/http/respond";
import { getOrgId } from "../../../../platform/org";
import { requireActorPermission } from "../../../auth/http/middleware";
import type { DocumentsRouteDeps } from "../../deps";
import {
  assertDocumentOpsCursorPosition,
  DOCUMENT_OPS_CURSOR_KIND,
  documentOpsFingerprint,
  lazyDocumentsCursorCodec,
  type DocumentOpsCursorPosition,
} from "../../pagination";
import { draftWritePermissionForDocumentType } from "../../shared/document-draft-permission";
import { isAdminRegistryDocumentType } from "../../validation/document-type-rules";
import { denyUnlessDocumentWrite } from "./document-write-guard";

export function registerDocumentOpsRoutes(routes: Hono, deps: DocumentsRouteDeps): void {
  const { storage, authorization } = deps;

  routes.get("/document/:id/ops", async (c) => {
    const orgId = getOrgId(c);
    const documentId = c.req.param("id");
    const doc = await storage.findDocumentById(orgId, documentId);
    if (!doc || doc.orgId !== orgId) {
      return notFound(c);
    }
    // The platform-admin registry's privileged audit is not tenant-content history: its dedicated
    // platform API owns both reads and writes, even when the caller holds content permissions.
    if (isAdminRegistryDocumentType(doc.type)) {
      return notFound(c);
    }

    const permission = draftWritePermissionForDocumentType(doc.type);
    const denied = await denyUnlessDocumentWrite(
      c,
      permission,
      authorization,
      storage,
      orgId,
      documentId,
    );
    if (denied) return denied;

    const actor = await requireActorPermission(c, permission);
    if (actor instanceof Response) return actor;

    const parsed = documentOpsQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      if (
        parsed.error.issues.some((issue) => issue.path[0] === "limit" || issue.path[0] === "cursor")
      ) {
        parsePageQuery(c, { defaultLimit: 50, maxLimit: 200 });
      }
      const issue = parsed.error.issues[0];
      throw new ValidationError(
        issue?.path.join(".") || "query",
        issue?.message ?? "invalid document ops query",
      );
    }
    const { from_version: fromVersion } = parsed.data;
    const codec = deps.cursorCodec ?? lazyDocumentsCursorCodec();
    const fingerprint = documentOpsFingerprint({
      orgId,
      documentId,
      ...(fromVersion !== undefined ? { fromVersion } : {}),
    });
    const request = parsePageRequest<DocumentOpsCursorPosition>(c, {
      codec,
      kind: DOCUMENT_OPS_CURSOR_KIND,
      fingerprint,
      defaultLimit: 50,
      maxLimit: 200,
    });
    const decoded =
      request.position === null ? null : assertDocumentOpsCursorPosition(request.position);
    const ops = await storage.listDocumentOps({
      orgId,
      documentId,
      ...(fromVersion !== undefined ? { fromVersion } : {}),
      ...(decoded ? { cursorVersion: decoded[0] } : {}),
      limit: request.limit + 1,
    });
    const page = pageFromRows(
      ops,
      request.limit,
      (row) => [row.serverVersion] as const,
      { codec, kind: DOCUMENT_OPS_CURSOR_KIND, fingerprint },
    );

    return ok(
      c,
      parseWire(
        documentOpRouteTable.documentOps.response,
        { documentId, items: page.items, nextCursor: page.nextCursor },
        "document operations",
      ),
    );
  });
}
