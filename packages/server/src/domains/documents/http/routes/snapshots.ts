import { PERMISSIONS, type PermissionKey } from "@noname/auth";
import { documentSnapshotRouteTable } from "@noname/contracts";
import type { Context, Hono } from "hono";
import { parseWire } from "../../../../kernel/http/parsed-response";
import { created, notFound, ok } from "../../../../kernel/http/respond";
import { getOrgId } from "../../../../platform/org";
import { requireActorPermission } from "../../../auth/http/middleware";
import type { DocumentsRouteDeps } from "../../deps";

/**
 * Preview changesets (PREVIEW-IMPLEMENTATION-PLAN Â§2.1).
 *
 * A snapshot groups every document a preview needs â€” layout **and** content â€” because a layout-only
 * preview renders new structure with old data, which is worse than no preview. Publishing copies the
 * selected drafts into `preview`; promote copies the set back to `live` in one transaction. Neither
 * operation mutates the drafts.
 */
export function registerSnapshotRoutes(routes: Hono, deps: DocumentsRouteDeps): void {
  const { storage } = deps;

  const authorize = async (c: Context, permission: PermissionKey) => {
    const actor = await requireActorPermission(c, permission);
    if (actor instanceof Response) return actor;
    const orgId = getOrgId(c);
    if (!orgId) return c.json({ error: "org id required" }, 400);
    const createdBy =
      "userId" in actor ? actor.userId : "agentId" in actor ? `agent:${actor.agentId}` : "machine";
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
    return ok(
      c,
      parseWire(
        documentSnapshotRouteTable.snapshots.response,
        { snapshots: await storage.listSnapshots(actor.orgId) },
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
    return ok(
      c,
      parseWire(
        documentSnapshotRouteTable.publishSnapshot.response,
        await storage.publishToPreview(actor.orgId, snapshot.id, documentIds),
        "snapshot publication",
      ),
    );
  });

  routes.post("/snapshots/:id/promote", async (c) => {
    const actor = await authorize(c, PERMISSIONS.CONTENT_PUBLISH);
    if (actor instanceof Response) return actor;
    const snapshot = await storage.getSnapshot(actor.orgId, c.req.param("id"));
    if (!snapshot) return notFound(c, "Snapshot not found");
    return ok(
      c,
      parseWire(
        documentSnapshotRouteTable.promoteSnapshot.response,
        await storage.promoteSnapshot(actor.orgId, snapshot.id),
        "snapshot promotion",
      ),
    );
  });
}
