import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { PERMISSIONS } from "@noname/auth";
import { Hono } from "hono";
import { getOrgId } from "../../../shared/org";
import { created, notFound, ok } from "../../../shared/respond";
import { requireHumanPermission } from "../../auth/http/middleware";
import type { ReportsService } from "../ports";

export function createReportsRoutes(service: ReportsService): Hono {
  const routes = new Hono();

  routes.post("/exports", async (c) => {
    const actor = await requireHumanPermission(c, PERMISSIONS.REPORTS_EXPORT);
    if (actor instanceof Response) return actor;
    const orgId = getOrgId(c);
    if (!orgId) return c.json({ error: "org required" }, 400);
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body.dataset !== "string") {
      return c.json({ error: "dataset is required" }, 400);
    }
    // The route gate is coarse (REPORTS_EXPORT); the dataset declares its own permission, and until now
    // nothing checked it, so a caller could export high-PII datasets they had no right to.
    const datasetPermission = service.datasetPermission(body.dataset);
    if (!datasetPermission) return c.json({ error: `Unknown dataset: ${body.dataset}` }, 400);
    const datasetAccess = await requireHumanPermission(c, datasetPermission);
    if (datasetAccess instanceof Response) return datasetAccess;
    const createdBy = "userId" in actor ? actor.userId : "service";
    const result = await service.createExport(orgId, createdBy, {
      dataset: body.dataset,
      filters:
        body.filters && typeof body.filters === "object"
          ? (body.filters as Record<string, unknown>)
          : undefined,
      idempotencyKey: typeof body.idempotencyKey === "string" ? body.idempotencyKey : undefined,
    });
    return created(c, result);
  });

  routes.get("/exports", async (c) => {
    const actor = await requireHumanPermission(c, PERMISSIONS.REPORTS_READ);
    if (actor instanceof Response) return actor;
    const orgId = getOrgId(c);
    if (!orgId) return c.json({ error: "org required" }, 400);
    return ok(c, { exports: await service.listExports(orgId) });
  });

  routes.get("/exports/:id/link", async (c) => {
    const actor = await requireHumanPermission(c, PERMISSIONS.REPORTS_READ);
    if (actor instanceof Response) return actor;
    const orgId = getOrgId(c);
    if (!orgId) return c.json({ error: "org required" }, 400);
    const { url, expiresAt } = await service.downloadLink(orgId, c.req.param("id"));
    return ok(c, { url, expiresAt: expiresAt.toISOString() });
  });

  routes.delete("/exports/:id", async (c) => {
    const actor = await requireHumanPermission(c, PERMISSIONS.REPORTS_EXPORT);
    if (actor instanceof Response) return actor;
    const orgId = getOrgId(c);
    if (!orgId) return c.json({ error: "org required" }, 400);
    const deleted = await service.deleteExport(orgId, c.req.param("id"));
    return deleted ? ok(c, deleted) : notFound(c, "Report export not found");
  });

  /**
   * The signed link's destination. No session: the token is the credential, and the row is the
   * authority (deleted exports and expired links fail in the service). Links are never single-use —
   * mail scanners prefetch them (REPORTS-001 §7.3).
   */
  routes.get("/download/:token", async (c) => {
    const forwarded = c.req.header("x-forwarded-for")?.split(",")[0]?.trim();
    const ipHash = forwarded
      ? createHash("sha256").update(forwarded).digest("hex").slice(0, 32)
      : undefined;
    const { stream, fileName, exportRow } = await service.openDownload(
      c.req.param("token"),
      ipHash,
    );
    return c.body(Readable.toWeb(stream) as ReadableStream, 200, {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${fileName}"`,
      "X-Report-Id": exportRow.id,
      "Cache-Control": "private, no-store",
    });
  });

  return routes;
}
