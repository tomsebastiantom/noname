import { PERMISSIONS } from "@noname/auth";
import { pageRouteTable } from "@noname/contracts";
import type { Hono } from "hono";
import type { PageTreePageRef } from "../../../../kernel/documents/ports";
import { parseWire } from "../../../../kernel/http/parsed-response";
import { notFound, ok } from "../../../../kernel/http/respond";
import { getOrgId } from "../../../../platform/org";
import type { DocumentsRouteDeps } from "../../deps";
import { denyUnlessDocumentWrite } from "./document-write-guard";

export function registerPageRoutes(routes: Hono, deps: DocumentsRouteDeps): void {
  const { pages } = deps.service;
  const { storage, authorization } = deps;

  routes.get("/page_tree/main", async (c) => {
    const orgId = getOrgId(c);
    const tree = await pages.getMainTree(orgId);
    return tree
      ? ok(c, parseWire(pageRouteTable.mainTree.response, tree, "page tree"))
      : notFound(c);
  });

  routes.get("/page_tree/resolve", async (c) => {
    const orgId = getOrgId(c);
    const url = c.req.query("url");
    const locale = c.req.query("locale") || "en-US";
    if (!url) return c.json({ error: "missing ?url=" }, 400);
    const route = await pages.resolveByUrl(orgId, url, locale);
    return route
      ? ok(c, parseWire(pageRouteTable.resolveByUrl.response, route, "resolved route"))
      : notFound(c);
  });

  routes.put("/page_tree/main", async (c) => {
    const orgId = getOrgId(c);
    const existing = await pages.getMainTree(orgId);
    const denied = await denyUnlessDocumentWrite(
      c,
      PERMISSIONS.PAGE_DRAFT_WRITE,
      authorization,
      storage,
      orgId,
      existing?.id,
    );
    if (denied) return denied;
    const body = await c.req.json<{ pages: PageTreePageRef[] }>();
    return ok(
      c,
      parseWire(
        pageRouteTable.upsertMainTree.response,
        await pages.upsertMainTree(orgId, body.pages),
        "page tree",
      ),
    );
  });

  // A routing row is its own resource (`GET /routing/pages/:pageKey` beside it), not a content entry: `page` is a
  // registered content type, so `PUT /page/:pageKey` would be the generic content update's shape. It used to be
  // registered as exactly that and shadowed the content update (DEF-WALKH-1); the distinct path is the fix, and the
  // content routes stay last in `api.ts` so a concrete route still may not claim `/:type/:id`.
  routes.put("/routing/pages/:pageKey", async (c) => {
    const orgId = getOrgId(c);
    const pageKey = c.req.param("pageKey");
    const existing = await pages.getRoutingPage(orgId, pageKey);
    const denied = await denyUnlessDocumentWrite(
      c,
      PERMISSIONS.PAGE_DRAFT_WRITE,
      authorization,
      storage,
      orgId,
      existing?.id,
    );
    if (denied) return denied;
    const body = await c.req.json<{ layoutRef: string; contentRef?: string | null }>();
    return ok(
      c,
      parseWire(
        pageRouteTable.upsertPage.response,
        await pages.upsertPage(orgId, pageKey, body),
        "page",
      ),
    );
  });

  routes.get("/routing/pages", async (c) => {
    const orgId = getOrgId(c);
    return ok(
      c,
      parseWire(
        pageRouteTable.routingPages.response,
        await pages.listRoutingPages(orgId),
        "routing pages",
      ),
    );
  });

  routes.get("/routing/pages/:pageKey", async (c) => {
    const orgId = getOrgId(c);
    const page = await pages.getRoutingPage(orgId, c.req.param("pageKey"));
    return page
      ? ok(c, parseWire(pageRouteTable.routingPage.response, page, "routing page"))
      : notFound(c);
  });
}
