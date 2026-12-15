import type { AdminStatusDto } from "@noname/contracts";
import {
  getClickHouseReadiness,
  getClickHouseSchemaStatus,
} from "../domains/analytics/adapters/clickhouse";
import { isDraining } from "../kernel/runtime/lifecycle";
import { getRedisFanoutStatus } from "../kernel/runtime/redis-fanout-status";
import { buildAdminStatus } from "../platform/admin-status";

/** Read the coarse admin status once — shared by `/api/admin/status` and the overview aggregate. */
export async function readAdminStatus(probe: {
  current(): Promise<boolean>;
}): Promise<AdminStatusDto> {
  const databaseOk = await probe.current();
  const redis = getRedisFanoutStatus();
  const analytics = getClickHouseReadiness();
  const schema = getClickHouseSchemaStatus();
  const schemaBehind = schema !== null && schema.pending.length > 0;
  return buildAdminStatus({
    databaseOk,
    draining: isDraining(),
    redis,
    analytics,
    analyticsSchemaBehind: schemaBehind,
    checkedAt: new Date().toISOString(),
  });
}
