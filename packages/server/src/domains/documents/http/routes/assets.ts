import { type AuthActor, PERMISSIONS } from "@noname/auth";
import { documentAssetListQuerySchema, documentAssetRouteTable } from "@noname/contracts";
import type { Context, Hono } from "hono";
import type {
  AssetReadGrant,
  AssetVariantInput,
  UploadAssetInput,
} from "../../../../kernel/documents/ports";
import { ValidationError } from "../../../../kernel/errors/domain-error";
import { pageFromRows, parsePageQuery, parsePageRequest } from "../../../../kernel/http/pagination";
import { parseWire } from "../../../../kernel/http/parsed-response";
import { created, deleted, notFound, ok } from "../../../../kernel/http/respond";
import { getOrgId } from "../../../../platform/org";
import { denyUnless, requireActorPermission } from "../../../auth/http/middleware";
import { grantAssetRead } from "../../assets/access";
import type { AssetBinaryStorage } from "../../assets/binary";
import { processImage, sha256 } from "../../assets/binary";
import type { DocumentsRouteDeps } from "../../deps";
import {
  assertTimestampIdCursorPosition,
  DOCUMENT_ASSETS_CURSOR_KIND,
  documentAssetsFingerprint,
  lazyDocumentsCursorCodec,
  type TimestampIdCursorPosition,
} from "../../pagination";
import { asString, parseFocalPoint } from "./helpers";

export function actorIdentifier(actor: AuthActor): string {
  if (actor.type === "human") return actor.userId;
  return actor.type === "agent" ? actor.agentId : actor.serviceId;
}

/**
 * Read assets only with a grant in hand: the permission check happens **before** the URL is minted, which is
 * the whole point of `EXT-02`. Reads use the same `content:draft_write` permission the domain's other read
 * routes use, so a reader of drafts is an editor.
 */
async function authorisedAssetRead(c: Context): Promise<AssetReadGrant | Response> {
  const actor = await requireActorPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
  if (actor instanceof Response) return actor;
  return grantAssetRead({ orgId: getOrgId(c), actorId: actorIdentifier(actor) });
}

async function authorisedAssetPublish(c: Context): Promise<AssetReadGrant | Response> {
  const actor = await requireActorPermission(c, PERMISSIONS.CONTENT_PUBLISH);
  if (actor instanceof Response) return actor;
  return grantAssetRead({ orgId: getOrgId(c), actorId: actorIdentifier(actor) });
}

export function registerAssetRoutes(
  routes: Hono,
  deps: DocumentsRouteDeps,
  assetBinary: AssetBinaryStorage,
): void {
  const { assets } = deps.service;

  routes.post("/assets/upload", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (denied) return denied;
    const grant = await authorisedAssetRead(c);
    if (grant instanceof Response) return grant;
    const orgId = getOrgId(c);
    const form = await c.req.parseBody({ all: true });
    const file = form.file;
    if (!(file instanceof File)) {
      return c.json({ error: "missing 'file' field" }, 400);
    }
    const bytes = Buffer.from(await file.arrayBuffer());
    const mimeType = file.type || "application/octet-stream";
    const hash = sha256(bytes);

    const existing = await assets.findByHash(orgId, hash, grant);
    if (existing) {
      return ok(c, parseWire(documentAssetRouteTable.upload.response, existing, "document asset"));
    }

    const focalPoint = parseFocalPoint(form.focalPoint);

    let variants: Record<string, AssetVariantInput>;
    let width: number | null = null;
    let height: number | null = null;

    if (mimeType.startsWith("image/")) {
      const result = await processImage(assetBinary, { orgId, bytes, mimeType, focalPoint });
      variants = result.variants;
      width = result.width;
      height = result.height;
    } else {
      const stored = await assetBinary.put({
        orgId,
        variant: "original",
        bytes,
        contentType: mimeType,
      });
      variants = { original: { key: stored.key, width: null, height: null } };
    }

    const input: UploadAssetInput = {
      fileName: file.name,
      mimeType,
      fileSizeBytes: bytes.length,
      // A digest-addressed object key (`assets/v1/<org>/<sha256>/original`) — the bytes live behind a
      // private bucket, so the key is not a link.
      storageKey: variants.original?.key ?? "",
      width,
      height,
      altText: asString(form.altText) ?? null,
      caption: asString(form.caption) ?? null,
      focalPoint,
      variants,
      hash,
    };
    const createdAsset = await assets.create(orgId, input, grant);
    return created(
      c,
      parseWire(documentAssetRouteTable.upload.response, createdAsset, "document asset"),
    );
  });

  routes.get("/assets", async (c) => {
    const grant = await authorisedAssetRead(c);
    if (grant instanceof Response) return grant;
    const orgId = getOrgId(c);
    const parsed = documentAssetListQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      if (
        parsed.error.issues.some((issue) => issue.path[0] === "limit" || issue.path[0] === "cursor")
      ) {
        parsePageQuery(c, { defaultLimit: 50, maxLimit: 200 });
      }
      const issue = parsed.error.issues[0];
      throw new ValidationError(
        issue?.path.join(".") || "query",
        issue?.message ?? "invalid asset list query",
      );
    }
    const codec = deps.cursorCodec ?? lazyDocumentsCursorCodec();
    const fingerprint = documentAssetsFingerprint(orgId);
    const request = parsePageRequest<TimestampIdCursorPosition>(c, {
      codec,
      kind: DOCUMENT_ASSETS_CURSOR_KIND,
      fingerprint,
      defaultLimit: 50,
      maxLimit: 200,
    });
    const decoded =
      request.position === null ? null : assertTimestampIdCursorPosition(request.position);
    const rows = await assets.list(orgId, grant, {
      limit: request.limit,
      position: decoded ? { createdAt: decoded[0], id: decoded[1] } : null,
    });
    const page = pageFromRows(
      rows,
      request.limit,
      (row) => [row.cursorCreatedAt, row.asset.id] as const,
      { codec, kind: DOCUMENT_ASSETS_CURSOR_KIND, fingerprint },
    );
    return ok(
      c,
      parseWire(
        documentAssetRouteTable.list.response,
        { items: page.items.map((row) => row.asset), nextCursor: page.nextCursor },
        "document assets",
      ),
    );
  });

  routes.get("/assets/:assetId", async (c) => {
    const grant = await authorisedAssetRead(c);
    if (grant instanceof Response) return grant;
    const orgId = getOrgId(c);
    const found = await assets.get(orgId, c.req.param("assetId"), grant);
    return found
      ? ok(c, parseWire(documentAssetRouteTable.get.response, found, "document asset"))
      : notFound(c);
  });

  routes.put("/assets/:assetId", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (denied) return denied;
    const grant = await authorisedAssetRead(c);
    if (grant instanceof Response) return grant;
    const orgId = getOrgId(c);
    const body = await c.req.json<{
      altText?: string | null;
      caption?: string | null;
      focalPoint?: { x: number; y: number } | null;
    }>();
    const updated = await assets.update(orgId, c.req.param("assetId"), body, grant);
    return ok(c, parseWire(documentAssetRouteTable.update.response, updated, "document asset"));
  });

  routes.delete("/assets/:assetId", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (denied) return denied;
    const orgId = getOrgId(c);
    await assets.delete(orgId, c.req.param("assetId"));
    return deleted(c);
  });

  routes.put("/assets/:assetId/publish", async (c) => {
    const grant = await authorisedAssetPublish(c);
    if (grant instanceof Response) return grant;
    const orgId = getOrgId(c);
    const published = await assets.publish(orgId, c.req.param("assetId"), grant);
    return ok(c, parseWire(documentAssetRouteTable.publish.response, published, "document asset"));
  });
}
