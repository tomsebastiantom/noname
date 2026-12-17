import { PERMISSIONS, type PermissionKey } from "@noname/auth";
import { documentSnapshotRouteTable, snapshotListQuerySchema } from "@noname/contracts";
import {
  type PreviewTraceBlocker,
  previewPromoteSnapshotInputSchema,
} from "@noname/contracts/edge";
import type { Context, Hono } from "hono";
import { DomainError, ValidationError } from "../../../../kernel/errors/domain-error";
import { parsePageQuery, parsePageRequest, pageFromRows } from "../../../../kernel/http/pagination";
import { parseWire } from "../../../../kernel/http/parsed-response";
import { created, error, notFound, ok } from "../../../../kernel/http/respond";
import { getOrgId } from "../../../../platform/org";
import { noteSwallowed } from "../../../../platform/swallowed";
import { requireActorPermission } from "../../../auth/http/middleware";
import type { DocumentsRouteDeps } from "../../deps";
import {
  assertTimestampIdCursorPosition,
  DOCUMENT_SNAPSHOTS_CURSOR_KIND,
  documentSnapshotsFingerprint,
  lazyDocumentsCursorCodec,
  type TimestampIdCursorPosition,
} from "../../pagination";
import { isAdminRegistryDocumentType } from "../../validation/document-type-rules";

/**
 * Preview changesets (PREVIEW-IMPLEMENTATION-PLAN §2.1).
 *
 * A snapshot groups every document a preview needs — layout **and** content — because a layout-only
 * preview renders new structure with old data, which is worse than no preview. Publishing copies the
 * selected drafts into `preview`; promote copies the set back to `live` in one transaction. Neither
 * operation mutates the drafts.
 */
export function registerSnapshotRoutes(routes: Hono, deps: DocumentsRouteDeps): void {
  const { storage } = deps;

  /**
   * The blockers an explicit acknowledgement may accept.
   *
   * A **closed** changeset cannot be promoted at all (`promoteSnapshot` requires `open`), and an
   * **unverifiable** revision would promote a version whose approval nobody could check. Both are refusals,
   * not decisions, so `acknowledge: true` must not bypass them — acknowledging a blocked promotion only
   * makes sense for a judgement call (`no_approval`, `changes_requested`, `stale_approval`).
   */
  const acknowledgeableBlockers: ReadonlySet<PreviewTraceBlocker["code"]> = new Set([
    "no_approval",
    "changes_requested",
    "stale_approval",
  ]);

  const authorize = async (c: Context, permission: PermissionKey) => {
    const actor = await requireActorPermission(c, permission);
    if (actor instanceof Response) return actor;
    const orgId = getOrgId(c);
    if (!orgId) return c.json({ error: "org id required" }, 400);
    const createdBy =
      "userId" in actor ? actor.userId : "agentId" in actor ? `agent:${actor.agentId}` : "service";
    return { orgId, createdBy };
  };

  routes.post("/snapshots", async (c) => {
    const actor = await authorize(c, PERMISSIONS.CONTENT_PUBLISH);
    if (actor instanceof Response) return actor;
    const body = (await c.req.json().catch(() => null)) as { label?: unknown } | null;
    const label = typeof body?.label === "string" ? body.label.trim() : "";
    if (!label || label.length > 120) {
      return c.json({ error: "A snapshot needs a label (max 120 chars)" }, 400);
    }
    return created(
      c,
      parseWire(
        documentSnapshotRouteTable.createSnapshot.response,
        await storage.createSnapshot(actor.orgId, label, actor.createdBy),
        "snapshot",
      ),
    );
  });

  routes.get("/snapshots", async (c) => {
    const actor = await authorize(c, PERMISSIONS.CONTENT_PUBLISH);
    if (actor instanceof Response) return actor;
    const parsed = snapshotListQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      if (
        parsed.error.issues.some((issue) => issue.path[0] === "limit" || issue.path[0] === "cursor")
      ) {
        parsePageQuery(c, { defaultLimit: 50, maxLimit: 200 });
      }
      const issue = parsed.error.issues[0];
      throw new ValidationError(
        issue?.path.join(".") || "query",
        issue?.message ?? "invalid snapshot list query",
      );
    }
    const codec = deps.cursorCodec ?? lazyDocumentsCursorCodec();
    const fingerprint = documentSnapshotsFingerprint(actor.orgId);
    const request = parsePageRequest<TimestampIdCursorPosition>(c, {
      codec,
      kind: DOCUMENT_SNAPSHOTS_CURSOR_KIND,
      fingerprint,
      defaultLimit: 50,
      maxLimit: 200,
    });
    const decoded =
      request.position === null ? null : assertTimestampIdCursorPosition(request.position);
    const rows = await storage.listSnapshots(actor.orgId, {
      limit: request.limit,
      ...(decoded ? { cursor: { createdAt: decoded[0], id: decoded[1] } } : {}),
    });
    const page = pageFromRows(
      rows,
      request.limit,
      (row) => [row.cursorCreatedAt, row.id] as const,
      { codec, kind: DOCUMENT_SNAPSHOTS_CURSOR_KIND, fingerprint },
    );
    return ok(
      c,
      parseWire(
        documentSnapshotRouteTable.snapshots.response,
        {
          items: page.items.map(({ cursorCreatedAt: _cursor, ...snapshot }) => snapshot),
          nextCursor: page.nextCursor,
        },
        "snapshots",
      ),
    );
  });

  routes.post("/snapshots/:id/publish", async (c) => {
    const actor = await authorize(c, PERMISSIONS.CONTENT_PUBLISH);
    if (actor instanceof Response) return actor;
    const snapshot = await storage.getSnapshot(actor.orgId, c.req.param("id"));
    if (!snapshot) return notFound(c, "Snapshot not found");
    const body = (await c.req.json().catch(() => null)) as { documentIds?: unknown } | null;
    const documentIds = Array.isArray(body?.documentIds)
      ? body.documentIds.filter((value): value is string => typeof value === "string")
      : [];
    if (documentIds.length === 0) {
      return c.json({ error: "documentIds must name at least one document" }, 400);
    }
    const selected = await storage.findDocumentsByIds(actor.orgId, documentIds);
    const reserved = selected.find((document) => isAdminRegistryDocumentType(document.type));
    if (reserved) {
      throw new DomainError(
        "Reserved platform-admin documents cannot be published into a preview snapshot.",
        "ADMIN_REGISTRY_RESERVED",
        409,
        { documentId: reserved.id },
      );
    }
    return ok(
      c,
      parseWire(
        documentSnapshotRouteTable.publishSnapshot.response,
        await storage.publishToPreview(actor.orgId, snapshot.id, documentIds),
        "snapshot publication",
      ),
    );
  });

  /**
   * Promote a changeset to live — **the one promotion entry point**.
   *
   * The refusal is not re-implemented here: `trace.promotion.blockers` is the single guard, computed by the
   * preview domain from the changeset, its shares and one revision scan (the same one the editor's trace
   * reads). A stale approval, a change request, a closed changeset and an unverifiable (truncated) revision
   * are all blockers; an acknowledgement is the only way past them, and it is recorded. With no guard
   * mounted the route refuses with 503 instead of promoting a changeset nobody approved.
   */
  routes.post("/snapshots/:id/promote", async (c) => {
    const actor = await authorize(c, PERMISSIONS.CONTENT_PUBLISH);
    if (actor instanceof Response) return actor;
    const preview = deps.preview;
    if (!preview) {
      return error(
        c,
        "Promotion needs the preview decision guard, which the composition root has not mounted yet",
        503,
      );
    }
    const snapshot = await storage.getSnapshot(actor.orgId, c.req.param("id"));
    if (!snapshot) return notFound(c, "Snapshot not found");
    const snapshotDocuments = await storage.listSnapshotDocuments(actor.orgId, snapshot.id);
    const reserved = snapshotDocuments.find((document) =>
      isAdminRegistryDocumentType(document.type),
    );
    if (reserved) {
      throw new DomainError(
        "Reserved platform-admin documents cannot be promoted from a preview snapshot.",
        "ADMIN_REGISTRY_RESERVED",
        409,
        { documentId: reserved.id },
      );
    }

    // An absent body is a valid request: "promote, and do not acknowledge anything".
    const parsed = previewPromoteSnapshotInputSchema.safeParse(
      (await c.req.json().catch(() => null)) ?? {},
    );
    if (!parsed.success) return error(c, "Invalid promotion request", 400);

    const trace = await preview.trace(actor.orgId, snapshot.id);
    if (!trace) return notFound(c, "Snapshot not found");
    const blockers = trace.promotion.blockers;
    // One refusal rule: a judgement call needs the acknowledgement, a structural impossibility never
    // passes — `acknowledge: true` over a closed changeset used to reach `promoteSnapshot` and answer 500.
    const unacknowledgeable = blockers.find(
      (blocker) => !acknowledgeableBlockers.has(blocker.code),
    );
    const refused =
      unacknowledgeable ??
      (blockers.length > 0 && parsed.data.acknowledge !== true ? blockers[0] : undefined);
    if (refused) {
      // The message names the refusal, not the code: the caller is a person, and the codes are for the trace.
      return error(c, refused.message, 409);
    }

    const result = await storage.promoteSnapshot(actor.orgId, snapshot.id);
    try {
      await preview.audit({
        orgId: actor.orgId,
        action: "preview.changeset.promoted",
        actorType: "user",
        actorId: actor.createdBy,
        subjectType: "content_snapshot",
        subjectId: snapshot.id,
        metadata: {
          promoted: result.promoted,
          blockersAcknowledged: blockers.map((blocker) => blocker.code),
        },
      });
    } catch (cause) {
      // The promotion already committed. Losing the attribution row must not turn a successful promote into
      // a 500 the caller retries (the retry would then answer "changeset closed"); the trace then reports the
      // promotion as unattributed, which is the honest state.
      noteSwallowed("documents.promote#audit", cause);
    }
    return ok(
      c,
      parseWire(documentSnapshotRouteTable.promoteSnapshot.response, result, "snapshot promotion"),
    );
  });
}
