import type { TenantSettingsService } from "../kernel/documents/ports";
import {
  createRedisLimiterClient,
  createTenantRuntimeLimiter,
  type TenantRuntimeLimiter,
} from "../kernel/runtime/redis-limiter";
import { enterpriseRuntimeOverridesFromEnv } from "../kernel/runtime/runtime-policy";

/**
 * AR-F1 composition: the one tenant runtime limiter shared by the agent worker, the workflow
 * resume sweep and MCP tools/call. It reads the tenant policy through the existing cached tenant
 * settings service and keeps its state on the shared queue Redis (`REDIS_URL`).
 *
 * Extracted from bootstrap so the composition root gains one call and the deferred client close
 * lives beside the construction. The enterprise override env is parsed here, once at boot, so a
 * malformed operator policy fails the process instead of silently disabling the limit.
 */
export function createRuntimeLimits(tenantSettings: Pick<TenantSettingsService, "get">): {
  limiter: TenantRuntimeLimiter;
  close(): Promise<void>;
} {
  const redis = createRedisLimiterClient();
  const limiter = createTenantRuntimeLimiter({
    redis,
    settings: { get: (orgId) => tenantSettings.get(orgId) },
    enterprise: enterpriseRuntimeOverridesFromEnv(),
  });
  return { limiter, close: () => redis.close() };
}
