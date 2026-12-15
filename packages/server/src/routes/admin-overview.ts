import { matchesPermissionRule, STAFF_PERMISSION_ANY } from "@noname/auth";
import { adminOverviewPath, adminOverviewSchema } from "@noname/contracts";
import type { Hono } from "hono";
import { type AdminOverviewDeps, buildAdminOverview } from "../composition/admin-overview";
import { requireAuthenticatedActor } from "../kernel/auth/http/guards";
import { parseWire } from "../kernel/http/parsed-response";
import { error, ok } from "../kernel/http/respond";
import { getOrgId, getUserId } from "../platform/org";

/**
 * Mount `GET /api/admin/overview`.
 *
 * The route only authenticates and adapts; the sources, permission rules and section assembly live in
 * `composition/admin-overview.ts`.
 */
export function mountAdminOverviewRoute(app: Hono, deps: AdminOverviewDeps): void {
  app.get(adminOverviewPath, async (c) => {
    const actor = await requireAuthenticatedActor(c);
    if (actor instanceof Response) return actor;
    if (actor.type !== "human") return error(c, "Forbidden", 403);
    if (!matchesPermissionRule({ any: STAFF_PERMISSION_ANY }, new Set(actor.permissions))) {
      return error(c, "Forbidden", 403);
    }
    const orgId = getOrgId(c);
    if (!orgId) return error(c, "org required", 400);
    const userId = getUserId(c) || actor.userId;
    const payload = await buildAdminOverview({
      orgId,
      actor: {
        userId,
        permissions: actor.permissions,
        verticalPermissions: actor.verticalPermissions,
      },
      deps,
    });
    return ok(c, parseWire(adminOverviewSchema, payload, "admin overview"));
  });
}
