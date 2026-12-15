import { matchesPermissionRule, STAFF_PERMISSION_ANY } from "@noname/auth";
import { adminStatusSchema } from "@noname/contracts";
import type { Hono } from "hono";
import { readAdminStatus } from "../composition/admin-status";
import { requireAuthenticatedActor } from "../kernel/auth/http/guards";
import { parseWire } from "../kernel/http/parsed-response";
import { error, ok } from "../kernel/http/respond";
import type { DatabaseProbe } from "./health";

/**
 * `GET /api/admin/status` — infrastructure status for the admin overview.
 *
 * Staff-only (the same "any staff permission" rule as the overview itself). It reads the observability sources the
 * liveness/readiness routes already use; there is no second health implementation.
 */
export function mountAdminStatusRoute(app: Hono, options: { probe: DatabaseProbe }): void {
  app.get("/api/admin/status", async (c) => {
    const actor = await requireAuthenticatedActor(c);
    if (actor instanceof Response) return actor;
    if (actor.type !== "human") return error(c, "Forbidden", 403);
    if (!matchesPermissionRule({ any: STAFF_PERMISSION_ANY }, new Set(actor.permissions))) {
      return error(c, "Forbidden", 403);
    }

    const payload = await readAdminStatus(options.probe);
    return ok(c, parseWire(adminStatusSchema, payload, "admin status"));
  });
}
