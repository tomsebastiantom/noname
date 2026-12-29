import {
  documentOpRouteTable,
  documentOpsQuerySchema,
  documentOwnerInputSchema,
} from "@noname/contracts";
import type { Hono } from "hono";
import { ValidationError } from "../../../../kernel/errors/domain-error";
import { pageFromRows, parsePageQuery, parsePageRequest } from "../../../../kernel/http/pagination";
import { parseWire } from "../../../../kernel/http/parsed-response";
import { notFound, ok } from "../../../../kernel/http/respond";
import { getOrgId } from "../../../../platform/org";
import { auditFromContext } from "../../../../platform/request-audit";
import { requireActorPermission } from "../../../auth/http/middleware";
import type { DocumentsRouteDeps } from "../../deps";
import {
  assertDocumentOpsCursorPosition,
  DOCUMENT_OPS_CURSOR_KIND,
  DOCUMENT_OPS_HISTORY_CURSOR_KIND,
  type DocumentOpsCursorPosition,
  documentOpsFingerprint,
  lazyDocumentsCursorCodec,
} from "../../pagination";
import { draftWritePermissionForDocumentType } from "../../shared/document-draft-permission";
import { isAdminRegistryDocumentType } from "../../validation/document-type-rules";
import { denyUnlessDocumentWrite } from "./document-write-guard";

const DOCUMENT_HISTORY_ACTIONS = new Set([
  "create",
  "update",
  "publish",
  "archive",
  "unarchive",
  "delete",
  "owner_changed",
]);

export function registerDocumentOpsRoutes(routes: Hono, deps: DocumentsRouteDeps): void {
  const { storage, authorization } = deps;

  async function authorizeDocument(
    c: Parameters<typeof getOrgId>[0],
    documentId: string,
  ): Promise<
    | {
        orgId: string;
        actor: Exclude<Awaited<ReturnType<typeof requireActorPermission>>, Response>;
      }
    | Response
  > {
    const orgId = getOrgId(c);
    const doc = await storage.findDocumentById(orgId, documentId);
    if (!doc || doc.orgId !== orgId) return notFound(c);
    if (isAdminRegistryDocumentType(doc.type)) return notFound(c);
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
    return { orgId, actor };
  }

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
    const {
      from_version: fromVersion,
      from,
      to,
      actor: actorFilter,
      action,
      changedField,
      order = "asc",
    } = parsed.data;
    if (action && !DOCUMENT_HISTORY_ACTIONS.has(action)) {
      throw new ValidationError("action", `unknown document history action '${action}'`);
    }
    const codec = deps.cursorCodec ?? lazyDocumentsCursorCodec();
    const fingerprint = documentOpsFingerprint({
      orgId,
      documentId,
      ...(fromVersion !== undefined ? { fromVersion } : {}),
      ...(from ? { from: from.toISOString() } : {}),
      ...(to ? { to: to.toISOString() } : {}),
      ...(actorFilter ? { actor: actorFilter } : {}),
      ...(action ? { action } : {}),
      ...(changedField ? { changedField } : {}),
      order,
    });
    const request = parsePageRequest<DocumentOpsCursorPosition>(c, {
      codec,
      kind: order === "desc" ? DOCUMENT_OPS_HISTORY_CURSOR_KIND : DOCUMENT_OPS_CURSOR_KIND,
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
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
      ...(actorFilter ? { actor: actorFilter } : {}),
      ...(action ? { action } : {}),
      ...(changedField ? { changedField } : {}),
      ...(order === "desc" ? { order } : {}),
      ...(decoded ? { cursorVersion: decoded[0] } : {}),
      limit: request.limit + 1,
    });
    const page = pageFromRows(ops, request.limit, (row) => [row.serverVersion] as const, {
      codec,
      kind: order === "desc" ? DOCUMENT_OPS_HISTORY_CURSOR_KIND : DOCUMENT_OPS_CURSOR_KIND,
      fingerprint,
    });

    return ok(
      c,
      parseWire(
        documentOpRouteTable.documentOps.response,
        { documentId, items: page.items, nextCursor: page.nextCursor },
        "document operations",
      ),
    );
  });

  routes.get("/document/:id/lifecycle", async (c) => {
    const documentId = c.req.param("id");
    const denied = await denyThatDocument(c, documentId, storage, authorization);
    if (denied) return denied;
    const orgId = getOrgId(c);
    const lifecycle = await storage.getDocumentLifecycle(orgId, documentId, new Date());
    if (!lifecycle) return notFound(c);
    return ok(
      c,
      parseWire(documentOpRouteTable.documentLifecycle.response, lifecycle, "document lifecycle"),
    );
  });

  routes.post("/document/:id/unarchive", async (c) => {
    const documentId = c.req.param("id");
    const access = await authorizeDocument(c, documentId);
    if (access instanceof Response) return access;
    const orgId = access.orgId;
    const audit = auditFromContext(c, access.actor);
    const archived = await storage.unarchiveDocument(orgId, documentId, {
      operation: "unarchive",
      audit,
      payload: { opType: "lifecycle", action: "unarchive" },
    });
    return ok(
      c,
      parseWire(documentOpRouteTable.documentUnarchive.response, archived, "unarchived document"),
    );
  });

  routes.put("/document/:id/owner", async (c) => {
    const documentId = c.req.param("id");
    const access = await authorizeDocument(c, documentId);
    if (access instanceof Response) return access;
    const orgId = access.orgId;
    const raw: unknown = await c.req.json();
    const parsed = documentOwnerInputSchema.safeParse(raw);
    if (!parsed.success) {
      throw new ValidationError(
        "owner",
        parsed.error.issues[0]?.message ?? "invalid document owner",
      );
    }
    const audit = auditFromContext(c, access.actor);
    const owner =
      parsed.data.owner === undefined
        ? audit.actorType === "human"
          ? { type: "user" as const, id: audit.actorId }
          : null
        : parsed.data.owner;
    if (parsed.data.owner === undefined && audit.actorType !== "human") {
      throw new ValidationError("owner", "owner is required for a non-user actor");
    }
    const before = await storage.getDocumentLifecycle(orgId, documentId, new Date());
    if (!before) return notFound(c);
    await storage.changeDocumentOwner(orgId, documentId, owner, {
      operation: "owner_changed",
      audit,
      payload: {
        opType: "metadata",
        action: "owner_changed",
        changes: [{ field: "owner", before: before.owner, after: owner }],
      },
    });
    const lifecycle = await storage.getDocumentLifecycle(orgId, documentId, new Date());
    if (!lifecycle) return notFound(c);
    return ok(
      c,
      parseWire(documentOpRouteTable.documentOwner.response, lifecycle, "document owner"),
    );
  });
}

async function denyThatDocument(
  c: Parameters<typeof getOrgId>[0],
  documentId: string,
  storage: DocumentsRouteDeps["storage"],
  authorization: DocumentsRouteDeps["authorization"],
): Promise<Response | null> {
  const orgId = getOrgId(c);
  const doc = await storage.findDocumentById(orgId, documentId);
  if (!doc || doc.orgId !== orgId) return notFound(c);
  if (isAdminRegistryDocumentType(doc.type)) return notFound(c);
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
  return actor instanceof Response ? actor : null;
}
