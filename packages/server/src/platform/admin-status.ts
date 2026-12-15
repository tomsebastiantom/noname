import type { AdminStatusDto } from "@noname/contracts";
import type { AnalyticsSnapshot, FanoutSnapshot } from "./observability";

/**
 * The pure half of the admin overview's system-status read.
 *
 * Kept out of the route for the same reason `buildReadiness` is: the downgrade rules (database gates "down",
 * Redis/ClickHouse only "degraded", draining degrades) are testable without a server or an auth header.
 */
export type AdminStatusInput = {
  databaseOk: boolean;
  draining: boolean;
  redis: FanoutSnapshot;
  analytics: AnalyticsSnapshot;
  /** The ClickHouse schema the deploy owns has not been fully applied. */
  analyticsSchemaBehind: boolean;
  checkedAt: string;
};

export function buildAdminStatus(input: AdminStatusInput): AdminStatusDto {
  const components: AdminStatusDto["components"] = [
    { key: "database", status: input.databaseOk ? "ok" : "down" },
    { key: "event_bus", status: input.redis.degraded ? "degraded" : "ok" },
    {
      key: "analytics",
      status: input.analytics.ready && !input.analyticsSchemaBehind ? "ok" : "degraded",
    },
  ];
  const status: AdminStatusDto["status"] = !input.databaseOk
    ? "down"
    : input.draining || components.some((component) => component.status !== "ok")
      ? "degraded"
      : "ok";
  return {
    status,
    checkedAt: input.checkedAt,
    components,
  };
}
