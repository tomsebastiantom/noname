import { PERMISSIONS } from "@noname/auth";
import {
  LAYOUT_LIST_DEFAULT_LIMIT,
  LAYOUT_LIST_MAX_LIMIT,
  layoutListQuerySchema,
  layoutRouteTable,
  layoutVersionAtDtoSchema,
  layoutVersionsQuerySchema,
} from "@noname/contracts";
import type { Hono } from "hono";
import type {
  CreateLayoutInput,
  LayoutCursorPosition,
  LayoutFilters,
} from "../../../../kernel/documents/ports";
import { DomainError, ValidationError } from "../../../../kernel/errors/domain-error";
import { parsePageQuery, parsePageRequest } from "../../../../kernel/http/pagination";
import { parseWire } from "../../../../kernel/http/parsed-response";
import { created, notFound, ok } from "../../../../kernel/http/respond";
import { getOrgId } from "../../../../platform/org";
import { auditFromContext, clientOpFromRequest } from "../../../../platform/request-audit";
import {
  denyUnless,
  denyUnlessCollectionAccess,
  requireActorPermission,
} from "../../../auth/http/middleware";
import type { DocumentsRouteDeps } from "../../deps";
import {
  assertTimestampIdCursorPosition,
  LAYOUT_VERSIONS_CURSOR_KIND,
  layoutVersionsFingerprint,
  type TimestampIdCursorPosition,
} from "../../pagination";
import {
  assertLayoutCursorPosition,
  LAYOUT_LIST_CURSOR_KIND,
  layoutListFingerprint,
} from "../../services/layouts.service";
import { parseCollectionId } from "../../shared/document-collection";
import { denyUnlessDocumentPublish, denyUnlessDocumentWrite } from "./document-write-guard";

export function registerLayoutRoutes(routes: Hono, deps: DocumentsRouteDeps): void {
  const { layout } = deps.service;
  const { storage, authorization } = deps;

  routes.post("/layout", async (c) => {
    const actor = await requireActorPermission(c, PERMISSIONS.LAYOUT_DRAFT_WRITE);
    if (actor instanceof Response) return actor;
    const orgId = getOrgId(c);
    const body = await c.req.json<CreateLayoutInput>();
    const collectionId = parseCollectionId(body.collectionId);
    if (collectionId) {
      const slug = await storage.findCollectionSlug(orgId, collectionId);
      if (!slug) return notFound(c);
      const denied = await denyUnlessCollectionAccess(c, actor, authorization, slug, "edit", orgId);
      if (denied) return denied;
    }
    const createdLayout = await layout.create(orgId, {
      templateName: body.templateName,
      segment: body.segment,
      spec: body.spec,
      renderAs: body.renderAs,
      shellRef: body.shellRef,
      collectionId,
      audit: auditFromContext(c, actor),
      ...clientOpFromRequest(c),
    });
    return created(c, parseWire(layoutRouteTable.create.response, createdLayout, "layout"));
  });

  routes.get("/layout", async (c) => {
    const orgId = getOrgId(c);
    try {
      const parsed = layoutListQuerySchema.safeParse(c.req.query());
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        if (issue?.path[0] === "limit" || issue?.path[0] === "cursor") {
          // Re-run through the shared parser so the wire gets INVALID_PAGE_LIMIT/INVALID_CURSOR.
          parsePageQuery(c, {
            defaultLimit: LAYOUT_LIST_DEFAULT_LIMIT,
            maxLimit: LAYOUT_LIST_MAX_LIMIT,
          });
        }
        throw new ValidationError(
          issue?.path.join(".") || "query",
          issue?.message ?? "invalid layouts query",
        );
      }
      const filters: LayoutFilters = {
        q: parsed.data.q,
        templateName: parsed.data.templateName,
        segment: parsed.data.segment,
        status: parsed.data.status,
      };
      // Fingerprint the same normalised filter the service will use (blank text is absent).
      const normalized = {
        q: filters.q?.trim() || null,
        templateName: filters.templateName?.trim() || null,
        segment: filters.segment?.trim() || null,
        status: filters.status ?? null,
      };
      const request = parsePageRequest<LayoutCursorPosition>(c, {
        codec: layout.codec(),
        kind: LAYOUT_LIST_CURSOR_KIND,
        fingerprint: layoutListFingerprint(normalized),
        defaultLimit: LAYOUT_LIST_DEFAULT_LIMIT,
        maxLimit: LAYOUT_LIST_MAX_LIMIT,
      });
      const position =
        request.position === null ? null : assertLayoutCursorPosition(request.position);
      const page = await layout.list(orgId, filters, { limit: request.limit, position });
      return ok(c, parseWire(layoutRouteTable.list.response, page, "layouts page"));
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

  routes.get("/layout/:id", async (c) => {
    const orgId = getOrgId(c);
    const found = await layout.get(orgId, c.req.param("id"));
    return found ? ok(c, parseWire(layoutRouteTable.get.response, found, "layout")) : notFound(c);
  });

  routes.get("/layout/:id/versions", async (c) => {
    const orgId = getOrgId(c);
    const documentId = c.req.param("id");
    const at = c.req.query("at");
    if (at !== undefined) {
      const parsed = new Date(at);
      if (Number.isNaN(parsed.getTime()))
        return c.json({ error: "at must be an ISO timestamp" }, 400);
      const version = await layout.versionAt(orgId, documentId, parsed);
      return ok(c, parseWire(layoutVersionAtDtoSchema, { version }, "layout version"));
    }
    const parsedQuery = layoutVersionsQuerySchema.safeParse(c.req.query());
    if (!parsedQuery.success) {
      const issue = parsedQuery.error.issues[0];
      if (issue?.path[0] === "limit" || issue?.path[0] === "cursor") {
        parsePageQuery(c, { defaultLimit: 50, maxLimit: 200 });
      }
      throw new ValidationError(
        issue?.path.join(".") || "query",
        issue?.message ?? "invalid layout versions query",
      );
    }
    const request = parsePageRequest<TimestampIdCursorPosition>(c, {
      codec: layout.codec(),
      kind: LAYOUT_VERSIONS_CURSOR_KIND,
      fingerprint: layoutVersionsFingerprint(orgId, documentId),
      defaultLimit: 50,
      maxLimit: 200,
    });
    const page = await layout.listVersions(orgId, documentId, {
      limit: request.limit,
      position:
        request.position === null ? null : assertTimestampIdCursorPosition(request.position),
    });
    return ok(c, parseWire(layoutRouteTable.versions.response, page, "layout versions"));
  });

  routes.put("/layout/:id", async (c) => {
    const orgId = getOrgId(c);
    const layoutId = c.req.param("id");
    const body = await c.req.json<{
      spec: Record<string, unknown>;
      contentRef?: string | null;
      renderAs?: "standalone" | "shell" | "panel" | "editor";
      shellRef?: string | null;
      collectionId?: string | null;
    }>();
    if (body.collectionId !== undefined) {
      const collectionId = parseCollectionId(body.collectionId);
      if (collectionId) {
        const slug = await storage.findCollectionSlug(orgId, collectionId);
        if (!slug) return notFound(c);
        const actor = await requireActorPermission(c, PERMISSIONS.LAYOUT_DRAFT_WRITE);
        if (actor instanceof Response) return actor;
        const denied = await denyUnlessCollectionAccess(
          c,
          actor,
          authorization,
          slug,
          "edit",
          orgId,
        );
        if (denied) return denied;
      }
    }
    const denied = await denyUnlessDocumentWrite(
      c,
      PERMISSIONS.LAYOUT_DRAFT_WRITE,
      authorization,
      storage,
      orgId,
      layoutId,
    );
    if (denied) return denied;
    const actor = await requireActorPermission(c, PERMISSIONS.LAYOUT_DRAFT_WRITE);
    if (actor instanceof Response) return actor;
    const ifMatch = c.req.header("If-Match");
    const audit = auditFromContext(c, actor);
    const clientOp = clientOpFromRequest(c);
    const updated = await layout.update(
      orgId,
      layoutId,
      {
        spec: body.spec,
        contentRef: body.contentRef,
        renderAs: body.renderAs,
        shellRef: body.shellRef,
        collectionId: body.collectionId,
      },
      ifMatch ? { ifMatchUpdatedAt: ifMatch, audit, ...clientOp } : { audit, ...clientOp },
    );
    return ok(c, parseWire(layoutRouteTable.update.response, updated, "layout"));
  });

  routes.put("/layout/:id/publish", async (c) => {
    const orgId = getOrgId(c);
    const layoutId = c.req.param("id");
    const denied = await denyUnlessDocumentPublish(
      c,
      PERMISSIONS.LAYOUT_PUBLISH,
      authorization,
      storage,
      orgId,
      layoutId,
    );
    if (denied) return denied;
    const actor = await requireActorPermission(c, PERMISSIONS.LAYOUT_PUBLISH);
    if (actor instanceof Response) return actor;
    const published = await layout.publish(orgId, layoutId, auditFromContext(c, actor));
    return ok(c, parseWire(layoutRouteTable.publish.response, published, "layout"));
  });

  routes.put("/layout/:id/archive", async (c) => {
    const orgId = getOrgId(c);
    const layoutId = c.req.param("id");
    const denied = await denyUnlessDocumentWrite(
      c,
      PERMISSIONS.LAYOUT_DRAFT_WRITE,
      authorization,
      storage,
      orgId,
      layoutId,
    );
    if (denied) return denied;
    const actor = await requireActorPermission(c, PERMISSIONS.LAYOUT_DRAFT_WRITE);
    if (actor instanceof Response) return actor;
    const archived = await layout.archive(orgId, layoutId, auditFromContext(c, actor));
    return ok(c, parseWire(layoutRouteTable.archive.response, archived, "layout"));
  });

  routes.put("/layout/:id/variants", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.LAYOUT_DRAFT_WRITE);
    if (denied) return denied;
    const orgId = getOrgId(c);
    const { segment, overrides } = await c.req.json<{
      segment: string;
      overrides: Record<string, unknown>;
    }>();
    const variant = await layout.addVariant(orgId, c.req.param("id"), segment, overrides);
    return created(c, parseWire(layoutRouteTable.addVariant.response, variant, "layout"));
  });

  routes.get("/layout/:templateName/resolve", async (c) => {
    const orgId = getOrgId(c);
    const resolved = await layout.resolve(
      orgId,
      c.req.param("templateName"),
      c.req.query("segment") || "default",
    );
    return resolved
      ? ok(c, parseWire(layoutRouteTable.resolve.response, resolved, "resolved layout"))
      : notFound(c);
  });
}
