import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import type { AuthActor, PermissionName } from "@noname/auth";
import { PERMISSIONS } from "@noname/auth";
import { reportExportSchema, reportRouteTable } from "@noname/contracts";
import { Hono } from "hono";
import { parseWire } from "../../../kernel/http/parsed-response";
import { created, notFound, ok } from "../../../kernel/http/respond";
import { getOrgId } from "../../../platform/org";
import { requireActorPermission } from "../../auth/http/middleware";
import type { ExportGrant, ReportExportDTO, ReportsService } from "../ports";

/**
 * The wire projection of an export: everything a caller may see, and nothing about where the file is stored.
 *
 * `storageKey` is the object-store key; publishing it told a tenant where its file lives and made internal layout part of the
 * API surface. The projection takes the repository DTO and validates the result against the contract, whose object schema drops
 * keys it does not declare — so the field cannot reappear by accident.
 */
function parsePublicExport(exp: ReportExportDTO) {
  return parseWire(reportExportSchema, exp, "report export");
}

/**
 * Every name the actor holds, kernel and vertical alike.
 *
 * The dataset registry names permissions from both vocabularies (`commerce.orders` needs the commerce vertical's
 * `commerce:orders_view`, RFC §5), and `requireHumanPermission` returns only the kernel list — so a dataset typed
 * correctly could never be satisfied from a browser request. `requireActorPermission` checks both sets, which is why it
 * is the guard here; the human-only rule that `requireHumanPermission` added is kept explicitly below.
 */
async function requireHumanActor(
  c: Parameters<typeof requireActorPermission>[0],
  permission: PermissionName,
): Promise<(AuthActor & { userToken: string }) | Response> {
  const actor = await requireActorPermission(c, permission);
  if (actor instanceof Response) return actor;
  if (actor.type !== "human") return c.json({ error: "Forbidden" }, 403);
  return actor;
}

/**
 * The actor's grant, with the two vocabularies kept apart.
 *
 * Kernel permissions and vertical keys travel as separate fields because that is how `@noname/auth` models them
 * (`AuthActor.verticalPermissions`) and how the shared reader decides which set a name belongs to. Merging them here —
 * which an earlier version did — throws that decision away: a kernel claim carrying a vertical-shaped string would then
 * be indistinguishable from a real vertical grant.
 */
function grantOf(actor: AuthActor): ExportGrant {
  return {
    permissions: actor.permissions,
    verticalPermissions: actor.verticalPermissions ?? [],
  };
}

export function createReportsRoutes(service: ReportsService): Hono {
  const routes = new Hono();

  routes.post("/exports", async (c) => {
    const actor = await requireHumanActor(c, PERMISSIONS.REPORTS_EXPORT);
    if (actor instanceof Response) return actor;
    const orgId = getOrgId(c);
    if (!orgId) return c.json({ error: "org required" }, 400);
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body.dataset !== "string") {
      return c.json({ error: "dataset is required" }, 400);
    }
    // The route gate is coarse (REPORTS_EXPORT). The service enforces the dataset's own permission,
    // so workflow and any other caller cannot bypass it by skipping this route.
    const createdBy = "userId" in actor ? actor.userId : "service";
    const result = await service.createExport(
      orgId,
      createdBy,
      {
        dataset: body.dataset,
        filters:
          body.filters && typeof body.filters === "object"
            ? (body.filters as Record<string, unknown>)
            : undefined,
        idempotencyKey: typeof body.idempotencyKey === "string" ? body.idempotencyKey : undefined,
      },
      grantOf(actor),
    );
    return created(c, parsePublicExport(result));
  });

  routes.get("/exports", async (c) => {
    const actor = await requireHumanActor(c, PERMISSIONS.REPORTS_READ);
    if (actor instanceof Response) return actor;
    const orgId = getOrgId(c);
    if (!orgId) return c.json({ error: "org required" }, 400);
    const rows = await service.listExports(orgId);
    return ok(
      c,
      parseWire(
        reportRouteTable.list.response,
        { exports: rows.map((row) => parsePublicExport(row)) },
        "report exports",
      ),
    );
  });

  routes.get("/exports/:id/link", async (c) => {
    const actor = await requireHumanActor(c, PERMISSIONS.REPORTS_READ);
    if (actor instanceof Response) return actor;
    const orgId = getOrgId(c);
    if (!orgId) return c.json({ error: "org required" }, 400);
    const { url, expiresAt } = await service.downloadLink(orgId, c.req.param("id"), grantOf(actor));
    return ok(
      c,
      parseWire(
        reportRouteTable.link.response,
        { url, expiresAt: expiresAt.toISOString() },
        "report download link",
      ),
    );
  });

  routes.delete("/exports/:id", async (c) => {
    const actor = await requireHumanActor(c, PERMISSIONS.REPORTS_EXPORT);
    if (actor instanceof Response) return actor;
    const orgId = getOrgId(c);
    if (!orgId) return c.json({ error: "org required" }, 400);
    const deleted = await service.deleteExport(orgId, c.req.param("id"));
    return deleted ? ok(c, parsePublicExport(deleted)) : notFound(c, "Report export not found");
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
