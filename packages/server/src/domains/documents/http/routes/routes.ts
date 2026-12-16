import { PERMISSIONS } from "@noname/auth";
import { routeRouteTable } from "@noname/contracts";
import type { Hono } from "hono";
import { parseWire } from "../../../../kernel/http/parsed-response";
import { created, deleted, notFound, ok } from "../../../../kernel/http/respond";
import { getOrgId } from "../../../../platform/org";
import type { DocumentsRouteDeps } from "../../deps";
import { denyUnlessDocumentWrite } from "./document-write-guard";

interface RouteBody {
  path?: unknown;
  locale?: unknown;
  layoutRef?: unknown;
  contentRef?: unknown;
}

const optionalString = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

function routePatch(body: RouteBody): {
  path?: string;
  locale?: string;
  layoutRef?: string;
  contentRef?: string | null;
} {
  const patch: {
    path?: string;
    locale?: string;
    layoutRef?: string;
    contentRef?: string | null;
  } = {};
  if (typeof body.path === "string") patch.path = body.path;
  if (typeof body.locale === "string") patch.locale = body.locale;
  if (typeof body.layoutRef === "string") patch.layoutRef = body.layoutRef;
  if (body.contentRef === null || typeof body.contentRef === "string") {
    patch.contentRef = body.contentRef;
  }
  return patch;
}

export function registerRouteRoutes(routes: Hono, deps: DocumentsRouteDeps): void {
  const { routes: routeService } = deps.service;
  const { storage, authorization } = deps;

  // `resolve` is registered before `:id`, otherwise the literal would be read as a route id.
  routes.get("/routes/resolve", async (c) => {
    const orgId = getOrgId(c);
    const path = c.req.query("path");
    const locale = c.req.query("locale") || "en-US";
    if (!path) return c.json({ error: "missing ?path=" }, 400);
    const route = await routeService.resolveByUrl(orgId, path, locale);
    return route
      ? ok(c, parseWire(routeRouteTable.resolve.response, route, "resolved route"))
      : notFound(c);
  });

  routes.get("/routes", async (c) => {
    const orgId = getOrgId(c);
    return ok(
      c,
      parseWire(routeRouteTable.list.response, await routeService.listRoutes(orgId), "routes"),
    );
  });

  routes.post("/routes", async (c) => {
    const orgId = getOrgId(c);
    const denied = await denyUnlessDocumentWrite(
      c,
      PERMISSIONS.PAGE_DRAFT_WRITE,
      authorization,
      storage,
      orgId,
      undefined,
    );
    if (denied) return denied;
    const body = await c.req.json<RouteBody>();
    const route = await routeService.createRoute(orgId, {
      path: body.path as string,
      locale: optionalString(body.locale),
      layoutRef: body.layoutRef as string,
      contentRef:
        body.contentRef === null || typeof body.contentRef === "string"
          ? body.contentRef
          : undefined,
    });
    return created(c, parseWire(routeRouteTable.create.response, route, "route"));
  });

  routes.get("/routes/:id", async (c) => {
    const orgId = getOrgId(c);
    const route = await routeService.getRoute(orgId, c.req.param("id"));
    return route ? ok(c, parseWire(routeRouteTable.get.response, route, "route")) : notFound(c);
  });

  routes.put("/routes/:id", async (c) => {
    const orgId = getOrgId(c);
    const id = c.req.param("id");
    const denied = await denyUnlessDocumentWrite(
      c,
      PERMISSIONS.PAGE_DRAFT_WRITE,
      authorization,
      storage,
      orgId,
      id,
    );
    if (denied) return denied;
    const body = await c.req.json<RouteBody>();
    const route = await routeService.updateRoute(orgId, id, routePatch(body));
    return ok(c, parseWire(routeRouteTable.update.response, route, "route"));
  });

  routes.delete("/routes/:id", async (c) => {
    const orgId = getOrgId(c);
    const id = c.req.param("id");
    const denied = await denyUnlessDocumentWrite(
      c,
      PERMISSIONS.PAGE_DRAFT_WRITE,
      authorization,
      storage,
      orgId,
      id,
    );
    if (denied) return denied;
    await routeService.deleteRoute(orgId, id);
    return deleted(c);
  });
}
