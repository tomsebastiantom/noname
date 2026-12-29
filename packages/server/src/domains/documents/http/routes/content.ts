import { PERMISSIONS } from "@noname/auth";
import {
  CONTENT_ENTRY_LIST_DEFAULT_LIMIT,
  CONTENT_ENTRY_LIST_MAX_LIMIT,
  contentEntriesQuerySchema,
  contentPublishRequestSchema,
  contentRouteTable,
} from "@noname/contracts";
import type { Hono } from "hono";
import { ValidationError } from "../../../../kernel/errors/domain-error";
import { parsePageQuery } from "../../../../kernel/http/pagination";
import { parseWire } from "../../../../kernel/http/parsed-response";
import { created, deleted, notFound, ok } from "../../../../kernel/http/respond";
import { getOrgId } from "../../../../platform/org";
import { auditFromContext, clientOpFromRequest } from "../../../../platform/request-audit";
import { denyUnlessCollectionAccess, requireActorPermission } from "../../../auth/http/middleware";
import { redactAuthProviderSecrets } from "../../content-types/auth-provider/content";
import type { DocumentsRouteDeps } from "../../deps";
import { extractCollectionFromBody } from "../../shared/document-collection";
import { denyUnlessDocumentPublish, denyUnlessDocumentWrite } from "./document-write-guard";

async function resolveCollectionSlug(
  storage: DocumentsRouteDeps["storage"],
  orgId: string,
  collectionId: string | null | undefined,
): Promise<string | null> {
  if (!collectionId) return null;
  return storage.findCollectionSlug(orgId, collectionId);
}

export function registerContentRoutes(routes: Hono, deps: DocumentsRouteDeps): void {
  const { content } = deps.service;
  const { storage, authorization } = deps;

  routes.post("/:type", async (c) => {
    const actor = await requireActorPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (actor instanceof Response) return actor;
    const orgId = getOrgId(c);
    const body = await c.req.json<Record<string, unknown>>();
    const { collectionId } = extractCollectionFromBody(body);
    if (collectionId) {
      const slug = await resolveCollectionSlug(storage, orgId, collectionId);
      if (!slug) return notFound(c);
      const denied = await denyUnlessCollectionAccess(c, actor, authorization, slug, "edit", orgId);
      if (denied) return denied;
    }
    const createdEntry = await content.create(orgId, c.req.param("type"), body, {
      locale: c.req.query("locale"),
      role: c.req.query("role"),
      audit: auditFromContext(c, actor),
    });
    return created(
      c,
      parseWire(
        contentRouteTable.create.response,
        redactAuthProviderSecrets(createdEntry),
        "content entry",
      ),
    );
  });

  routes.get("/:type", async (c) => {
    const reader = await requireActorPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (reader instanceof Response) return reader;
    const orgId = getOrgId(c);
    // The old list accepted `offset` and answered with headers. This endpoint is now strictly the
    // shared cursor query: an old `offset` request fails loudly instead of silently being ignored.
    const parsedQuery = contentEntriesQuerySchema.safeParse(c.req.query());
    if (!parsedQuery.success) {
      if (
        parsedQuery.error.issues.some(
          (issue) => issue.path[0] === "limit" || issue.path[0] === "cursor",
        )
      ) {
        parsePageQuery(c, {
          defaultLimit: CONTENT_ENTRY_LIST_DEFAULT_LIMIT,
          maxLimit: CONTENT_ENTRY_LIST_MAX_LIMIT,
        });
      }
      const issue = parsedQuery.error.issues[0];
      throw new ValidationError(
        issue?.path.join(".") || "query",
        issue?.message ?? "invalid content entries query",
      );
    }
    const page = parsePageQuery(c, {
      defaultLimit: CONTENT_ENTRY_LIST_DEFAULT_LIMIT,
      maxLimit: CONTENT_ENTRY_LIST_MAX_LIMIT,
    });
    const entries = await content.listEntriesPage(orgId, c.req.param("type"), {
      limit: page.limit,
      cursor: page.cursor,
      ...(parsedQuery.data.dataField !== undefined && parsedQuery.data.dataValue !== undefined
        ? { filter: { field: parsedQuery.data.dataField, value: parsedQuery.data.dataValue } }
        : {}),
    });
    return ok(
      c,
      parseWire(
        contentRouteTable.list.response,
        { ...entries, items: entries.items.map(redactAuthProviderSecrets) },
        "content entries",
      ),
    );
  });

  routes.get("/:type/:id", async (c) => {
    const reader = await requireActorPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (reader instanceof Response) return reader;
    const orgId = getOrgId(c);
    const { type: _type, id } = c.req.param();
    const found = await content.findById(orgId, id, {
      role: c.req.query("role"),
    });
    return found
      ? ok(
          c,
          parseWire(
            contentRouteTable.get.response,
            redactAuthProviderSecrets(found),
            "content entry",
          ),
        )
      : notFound(c);
  });

  routes.get("/:type/:id/resolve", async (c) => {
    const reader = await requireActorPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (reader instanceof Response) return reader;
    const orgId = getOrgId(c);
    const { type, id } = c.req.param();
    // This is the editor's read of the working draft (draft values for the requested locale),
    // not a public resolve: public/storefront/edge reads never pass `source: "draft"`.
    const resolved = await content.resolve(orgId, type, id, c.req.query("locale") || "en-US", {
      source: "draft",
    });
    return resolved
      ? ok(
          c,
          parseWire(
            contentRouteTable.resolve.response,
            redactAuthProviderSecrets({ ...resolved, type: c.req.param("type") }),
            "resolved content",
          ),
        )
      : notFound(c);
  });

  routes.put("/:type/:id", async (c) => {
    const orgId = getOrgId(c);
    const entryId = c.req.param("id");
    const body = await c.req.json<Record<string, unknown>>();
    const { collectionId } = extractCollectionFromBody(body);
    if (collectionId !== undefined) {
      if (collectionId) {
        const slug = await resolveCollectionSlug(storage, orgId, collectionId);
        if (!slug) return notFound(c);
        const actor = await requireActorPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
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
      PERMISSIONS.CONTENT_DRAFT_WRITE,
      authorization,
      storage,
      orgId,
      entryId,
    );
    if (denied) return denied;
    const actor = await requireActorPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (actor instanceof Response) return actor;
    const { type } = c.req.param();
    const clientOp = clientOpFromRequest(c);
    const updated = await content.updateById(orgId, type, entryId, body, {
      locale: c.req.query("locale"),
      role: c.req.query("role"),
      audit: auditFromContext(c, actor),
      ...clientOp,
    });
    return ok(
      c,
      parseWire(
        contentRouteTable.update.response,
        redactAuthProviderSecrets(updated),
        "content entry",
      ),
    );
  });

  routes.delete("/:type/:id", async (c) => {
    const orgId = getOrgId(c);
    const entryId = c.req.param("id");
    const denied = await denyUnlessDocumentWrite(
      c,
      PERMISSIONS.CONTENT_DRAFT_WRITE,
      authorization,
      storage,
      orgId,
      entryId,
    );
    if (denied) return denied;
    const actor = await requireActorPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (actor instanceof Response) return actor;
    const { type, id } = c.req.param();
    await content.deleteById(orgId, type, id, auditFromContext(c, actor));
    return deleted(c);
  });

  routes.put("/:type/:id/publish", async (c) => {
    const orgId = getOrgId(c);
    const entryId = c.req.param("id");
    const denied = await denyUnlessDocumentPublish(
      c,
      PERMISSIONS.CONTENT_PUBLISH,
      authorization,
      storage,
      orgId,
      entryId,
    );
    if (denied) return denied;
    const actor = await requireActorPermission(c, PERMISSIONS.CONTENT_PUBLISH);
    if (actor instanceof Response) return actor;
    const { type, id } = c.req.param();
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      throw new ValidationError(
        "body",
        "a JSON body with expectedRevision and either locales or all: true is required",
      );
    }
    const parsed = contentPublishRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new ValidationError(
        "body",
        parsed.error.issues
          .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
          .join("; "),
      );
    }
    const published = await content.publish(orgId, type, id, {
      locales: parsed.data.locales,
      all: parsed.data.all,
      shared: parsed.data.shared,
      expectedRevision: parsed.data.expectedRevision,
      audit: auditFromContext(c, actor),
    });
    return ok(
      c,
      parseWire(
        contentRouteTable.publish.response,
        { ...published, entry: redactAuthProviderSecrets(published.entry) },
        "content publish result",
      ),
    );
  });

  routes.put("/:type/:id/archive", async (c) => {
    const orgId = getOrgId(c);
    const entryId = c.req.param("id");
    const denied = await denyUnlessDocumentWrite(
      c,
      PERMISSIONS.CONTENT_DRAFT_WRITE,
      authorization,
      storage,
      orgId,
      entryId,
    );
    if (denied) return denied;
    const actor = await requireActorPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (actor instanceof Response) return actor;
    const { type, id } = c.req.param();
    const archived = await content.archive(orgId, type, id, auditFromContext(c, actor));
    return ok(
      c,
      parseWire(
        contentRouteTable.archive.response,
        redactAuthProviderSecrets(archived),
        "archived content entry",
      ),
    );
  });
}
