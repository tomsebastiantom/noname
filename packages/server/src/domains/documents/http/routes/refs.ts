import { PERMISSIONS } from "@noname/auth";
import { documentRefBackrefsQuerySchema, documentRefRouteTable } from "@noname/contracts";
import type { Hono } from "hono";
import { parseRefIdsParam } from "../../../../kernel/documents/refs/resolve";
import { ValidationError } from "../../../../kernel/errors/domain-error";
import { parsePageQuery, parsePageRequest, pageFromRows } from "../../../../kernel/http/pagination";
import { parseWire } from "../../../../kernel/http/parsed-response";
import { ok } from "../../../../kernel/http/respond";
import { getOrgId } from "../../../../platform/org";
import { requireActorPermission } from "../../../auth/http/middleware";
import { grantAssetRead } from "../../assets/access";
import type { DocumentsRouteDeps } from "../../deps";
import {
  assertInboundRefCursorPosition,
  INBOUND_REFS_CURSOR_KIND,
  inboundRefsFingerprint,
  lazyDocumentsCursorCodec,
  type InboundRefCursorPosition,
} from "../../pagination";
import { actorIdentifier } from "./assets";

export function registerRefRoutes(routes: Hono, deps: DocumentsRouteDeps): void {
  const { resolveRefs, findInboundRefs } = deps.service;

  routes.get("/ref-backrefs", async (c) => {
    const orgId = getOrgId(c);
    const parsed = documentRefBackrefsQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      if (issue?.path[0] === "limit" || issue?.path[0] === "cursor") {
        parsePageQuery(c, { defaultLimit: 50, maxLimit: 200 });
      }
      throw new ValidationError(
        issue?.path.join(".") || "query",
        issue?.message ?? "missing ?documentId= document row id",
      );
    }
    const documentId = parsed.data.documentId.trim();
    if (!documentId) {
      throw new ValidationError("documentId", "missing ?documentId= document row id");
    }
    const codec = deps.cursorCodec ?? lazyDocumentsCursorCodec();
    const fingerprint = inboundRefsFingerprint(orgId, documentId);
    const request = parsePageRequest<InboundRefCursorPosition>(c, {
      codec,
      kind: INBOUND_REFS_CURSOR_KIND,
      fingerprint,
      defaultLimit: 50,
      maxLimit: 200,
    });
    const hits = await findInboundRefs(orgId, documentId, {
      limit: request.limit,
      position:
        request.position === null ? null : assertInboundRefCursorPosition(request.position),
    });
    const page = pageFromRows(
      hits,
      request.limit,
      (hit) => [hit.id, hit.fieldPath] as const,
      { codec, kind: INBOUND_REFS_CURSOR_KIND, fingerprint },
    );
    return ok(c, parseWire(documentRefRouteTable.backrefs.response, page, "inbound refs"));
  });

  routes.get("/resolve-refs", async (c) => {
    const orgId = getOrgId(c);
    const ids = parseRefIdsParam(c.req.query("ids"));
    if (ids.length === 0) {
      return c.json({ error: "missing ?ids= comma-separated document row ids" }, 400);
    }
    const locale = c.req.query("locale") || undefined;
    const environment = c.req.query("environment") === "preview" ? "preview" : "live";
    const snapshotId = c.req.query("snapshot")?.trim() || null;
    if (environment === "preview" && !snapshotId) {
      return c.json({ error: "preview refs require ?snapshot=<id>" }, 400);
    }
    // A draft asset in rich text gets a signed URL only because this read is authorised: the same permission the asset read routes require, and the real actor on the
    // grant, so the audit trail names a person rather than an organisation. The resolver refuses without a grant.
    const actor = await requireActorPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (actor instanceof Response) return actor;
    const grant = grantAssetRead({ orgId, actorId: actorIdentifier(actor) });
    const resolved = await resolveRefs(orgId, ids, locale, { environment, snapshotId, grant });
    return ok(c, parseWire(documentRefRouteTable.resolveRefs.response, resolved, "resolved refs"));
  });
}
