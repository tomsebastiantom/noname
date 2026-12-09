import { PERMISSIONS } from "@noname/auth";
import { redirectRouteTable } from "@noname/contracts";
import { REDIRECT_DOCUMENT_TYPE, REDIRECT_MAP_KEY } from "@noname/documents";
import type { Hono } from "hono";
import type { DocumentDTO } from "../../../../kernel/documents/ports";
import { parseWire } from "../../../../kernel/http/parsed-response";
import { error, notFound, ok } from "../../../../kernel/http/respond";
import { getOrgId } from "../../../../platform/org";
import { auditFromContext, clientOpFromRequest } from "../../../../platform/request-audit";
import { denyUnless, requireActorPermission } from "../../../auth/http/middleware";
import type { DocumentsRouteDeps } from "../../deps";
import { denyUnlessDocumentPublish } from "./document-write-guard";

/**
 * The redirect map's human write path (F4 D7 / L44).
 *
 * There is deliberately no redirect-specific service: `PUT /redirect/main` calls the **content service** with the
 * registered `redirect` document type, which is the same method the agent's `content` applier calls on apply. One
 * pipeline, one validator, one audit shape — that is what makes a reviewer's edit and an agent's draft the same rule
 * set, and why this lane did not need to touch the applier.
 *
 * The key is `main` (a site has one map, like one `page_tree` main). The map is a draft until the publish gate runs;
 * publishing it is what makes the edge serve it, so apply and go-live stay two decisions (F4 §5.3).
 */
export function registerRedirectRoutes(routes: Hono, deps: DocumentsRouteDeps): void {
  const { content } = deps.service;
  const { storage, authorization } = deps;

  async function currentMap(orgId: string): Promise<DocumentDTO | null> {
    const rows = await content.findByType(orgId, REDIRECT_DOCUMENT_TYPE);
    return rows.find((row) => row.key === REDIRECT_MAP_KEY) ?? null;
  }

  routes.get("/redirect/:key", async (c) => {
    if (c.req.param("key") !== REDIRECT_MAP_KEY) return notFound(c);
    const reader = await requireActorPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (reader instanceof Response) return reader;
    const row = await currentMap(getOrgId(c));
    return row
      ? ok(c, parseWire(redirectRouteTable.get.response, row, "redirect map"))
      : notFound(c);
  });

  routes.put("/redirect/:key", async (c) => {
    if (c.req.param("key") !== REDIRECT_MAP_KEY) return notFound(c);
    // A map keys paths, not per-locale text: a `?locale=` write would suggest a locale dimension that does not exist
    // (a localized site writes its localized paths into the map, the `page_tree` slug convention — no new column).
    if (c.req.query("locale")) {
      return error(c, "The redirect map is not localizable — write it without ?locale=", 400);
    }
    const denied = await denyUnless(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (denied) return denied;
    const actor = await requireActorPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (actor instanceof Response) return actor;
    const orgId = getOrgId(c);
    const body = await c.req.json<Record<string, unknown>>();
    // `create` is the singleton upsert for a platform type: the first write inserts the row, every later one
    // replaces its data, so re-saving a map can never leave two maps to choose between.
    const saved = await content.create(orgId, REDIRECT_DOCUMENT_TYPE, body, {
      audit: auditFromContext(c, actor),
      ...clientOpFromRequest(c),
    });
    return ok(c, parseWire(redirectRouteTable.upsert.response, saved, "redirect map"));
  });

  routes.put("/redirect/:key/publish", async (c) => {
    if (c.req.param("key") !== REDIRECT_MAP_KEY) return notFound(c);
    const orgId = getOrgId(c);
    const row = await currentMap(orgId);
    if (!row) return notFound(c);
    const denied = await denyUnlessDocumentPublish(
      c,
      PERMISSIONS.CONTENT_PUBLISH,
      authorization,
      storage,
      orgId,
      row.id,
    );
    if (denied) return denied;
    const actor = await requireActorPermission(c, PERMISSIONS.CONTENT_PUBLISH);
    if (actor instanceof Response) return actor;
    const published = await content.publish(
      orgId,
      REDIRECT_DOCUMENT_TYPE,
      row.id,
      auditFromContext(c, actor),
    );
    return ok(c, parseWire(redirectRouteTable.publish.response, published, "redirect map"));
  });
}
