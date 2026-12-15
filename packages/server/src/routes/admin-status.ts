import { matchesPermissionRule, STAFF_PERMISSION_ANY } from "@noname/auth";
import { adminStatusSchema } from "@noname/contracts";
import type { Hono } from "hono";
import {
  getClickHouseReadiness,
  getClickHouseSchemaStatus,
} from "../domains/analytics/adapters/clickhouse";
import { requireAuthenticatedActor } from "../kernel/auth/http/guards";
import { parseWire } from "../kernel/http/parsed-response";
import { error, ok } from "../kernel/http/respond";
import { isDraining } from "../kernel/runtime/lifecycle";
import { getRedisFanoutStatus } from "../kernel/runtime/redis-fanout-status";
import { buildAdminStatus } from "../platform/admin-status";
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

    const databaseOk = await options.probe.current();
    const redis = getRedisFanoutStatus();
    const analytics = getClickHouseReadiness();
    const schema = getClickHouseSchemaStatus();
    const schemaBehind = schema !== null && schema.pending.length > 0;
    const payload = buildAdminStatus({
      databaseOk,
      draining: isDraining(),
      redis,
      analytics,
      analyticsSchemaBehind: schemaBehind,
      checkedAt: new Date().toISOString(),
    });
    return ok(c, parseWire(adminStatusSchema, payload, "admin status"));
  });
}
