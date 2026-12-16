import { PERMISSIONS } from "@noname/auth";
import { contentPublishRequestSchema, contentRouteTable } from "@noname/contracts";
import type { Hono } from "hono";
import { ValidationError } from "../../../../kernel/errors/domain-error";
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
      const denied = await denyUnlessCollectionAccess(c, actor, authorization, slug, "edit");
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
    const limit = parsePageLimit(c.req.query("limit"));
    const offset = parsePageOffset(c.req.query("offset"));
    const entries = await content.findByType(orgId, c.req.param("type"), { limit, offset });
    // The adapter used to cut at 200 without telling anyone; say so in the response headers.
    c.header("x-content-limit", String(limit));
    c.header("x-content-offset", String(offset));
    if (entries.length >= limit) c.header("x-content-truncated", "true");
    return ok(
      c,
      parseWire(
        contentRouteTable.list.response,
        entries.map(redactAuthProviderSecrets),
        "content entries",
      ),
    );
  });

  routes.get("/:type/search", async (c) => {
    const reader = await requireActorPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (reader instanceof Response) return reader;
    const orgId = getOrgId(c);
    const query = c.req.query("q") ?? "";
    const found = await content.search(orgId, c.req.param("type"), query);
    return ok(
      c,
      parseWire(
        contentRouteTable.search.response,
        found.map(redactAuthProviderSecrets),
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
        const denied = await denyUnlessCollectionAccess(c, actor, authorization, slug, "edit");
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
}

const CONTENT_LIST_MAX = 500;
const CONTENT_LIST_DEFAULT = 200;

/** `limit` from the query: positive integer, capped. Absent keeps the historical default. */
function parsePageLimit(raw: string | undefined): number {
  if (!raw) return CONTENT_LIST_DEFAULT;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    throw new ValidationError("limit", "limit must be a positive integer");
  }
  return Math.min(value, CONTENT_LIST_MAX);
}

function parsePageOffset(raw: string | undefined): number {
  if (!raw) return 0;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) {
    throw new ValidationError("offset", "offset must be a non-negative integer");
  }
  return value;
}
