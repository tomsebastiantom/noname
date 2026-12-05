import { PERMISSIONS } from "@noname/auth";
import { layoutRouteTable } from "@noname/contracts";
import type { Hono } from "hono";
import type { CreateLayoutInput } from "../../../../kernel/documents/ports";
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
import { parseCollectionId } from "../../shared/document-collection";
import { denyUnlessDocumentPublish, denyUnlessDocumentWrite } from "./document-write-guard";
import { layoutFiltersFrom } from "./helpers";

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
      const denied = await denyUnlessCollectionAccess(c, actor, authorization, slug, "edit");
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
    return ok(
      c,
      parseWire(
        layoutRouteTable.list.response,
        await layout.list(orgId, layoutFiltersFrom(c.req.query())),
        "layouts",
      ),
    );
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
      return ok(
        c,
        parseWire(
          layoutRouteTable.versions.response
            .extend({
              version: layoutRouteTable.versions.response.shape.versions.element.nullable(),
            })
            .pick({ version: true }),
          { version },
          "layout version",
        ),
      );
    }
    const versions = await layout.listVersions(orgId, documentId);
    return ok(c, parseWire(layoutRouteTable.versions.response, { versions }, "layout versions"));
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
        const denied = await denyUnlessCollectionAccess(c, actor, authorization, slug, "edit");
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
