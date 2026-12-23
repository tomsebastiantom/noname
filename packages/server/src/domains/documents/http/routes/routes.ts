import { PERMISSIONS } from "@noname/auth";
import {
  ROUTE_LIST_DEFAULT_LIMIT,
  ROUTE_LIST_MAX_LIMIT,
  routeListQuerySchema,
  routeRouteTable,
} from "@noname/contracts";
import type { Hono } from "hono";
import type { RouteCursorPosition, RouteListFilter } from "../../../../kernel/documents/ports";
import { DomainError, ValidationError } from "../../../../kernel/errors/domain-error";
import { parsePageQuery, parsePageRequest } from "../../../../kernel/http/pagination";
import { parseWire } from "../../../../kernel/http/parsed-response";
import { created, deleted, notFound, ok } from "../../../../kernel/http/respond";
import { getOrgId } from "../../../../platform/org";
import type { DocumentsRouteDeps } from "../../deps";
import {
  assertRouteCursorPosition,
  ROUTE_LIST_CURSOR_KIND,
  routeListFingerprint,
} from "../../services/routes.service";
import { denyUnlessDocumentWrite } from "./document-write-guard";

interface RouteBody {
  path?: unknown;
  locale?: unknown;
  layoutRef?: unknown;
  contentRef?: unknown;
  translationKey?: unknown;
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
    if (!path) return c.json({ error: "missing ?path=" }, 400);
    // The URL prefix is the locale authority for a public-style lookup. Only the signed preview
    // session may supply an override, and that goes through the edge schema, not this query.
    const resolved = await routeService.resolveUrl(orgId, path, { redirects: false });
    return resolved.kind === "route"
      ? ok(c, parseWire(routeRouteTable.resolve.response, resolved.route, "resolved route"))
      : notFound(c);
  });

  routes.get("/routes", async (c) => {
    const orgId = getOrgId(c);
    try {
      const parsed = routeListQuerySchema.safeParse(c.req.query());
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        if (issue?.path[0] === "limit" || issue?.path[0] === "cursor") {
          // Re-run through the shared parser so the wire gets INVALID_PAGE_LIMIT/INVALID_CURSOR.
          parsePageQuery(c, {
            defaultLimit: ROUTE_LIST_DEFAULT_LIMIT,
            maxLimit: ROUTE_LIST_MAX_LIMIT,
          });
        }
        throw new ValidationError(
          issue?.path.join(".") || "query",
          issue?.message ?? "invalid routes query",
        );
      }
      const filter: RouteListFilter = {
        q: parsed.data.q ?? null,
        status: parsed.data.status ?? null,
        layoutRef: parsed.data.layoutRef ?? null,
        locale: parsed.data.locale ?? null,
      };
      const request = parsePageRequest<RouteCursorPosition>(c, {
        codec: routeService.codec(),
        kind: ROUTE_LIST_CURSOR_KIND,
        fingerprint: routeListFingerprint(filter),
        defaultLimit: ROUTE_LIST_DEFAULT_LIMIT,
        maxLimit: ROUTE_LIST_MAX_LIMIT,
      });
      const position =
        request.position === null ? null : assertRouteCursorPosition(request.position);
      const page = await routeService.listRoutes(orgId, filter, {
        limit: request.limit,
        position,
      });
      return ok(c, parseWire(routeRouteTable.list.response, page, "routes page"));
    } catch (cause) {
      if (cause instanceof DomainError) {
        return c.json(
          { error: cause.message, code: cause.code, details: cause.details },
          cause.httpStatus,
        );
      }
      throw cause;
    }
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
      translationKey: optionalString(body.translationKey),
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
