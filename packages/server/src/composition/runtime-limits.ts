import type { LlmEffectiveLimits } from "@noname/contracts";
import type { LlmDomain } from "../domains/llm";
import {
  createRedisLimiterClient,
  createTenantRuntimeLimiter,
  type ResolvedRuntimeLimits,
  type RuntimeTierLimits,
  type TenantRuntimeLimiter,
} from "../kernel/runtime/redis-limiter";

/**
 * AR-F1 / LLM RFC composition: the one tenant runtime limiter shared by the agent worker, the
 * workflow resume sweep and MCP tools/call.
 *
 * The limiter is a mechanism only; its rate/concurrency values come from the `llm` policy
 * (`getEffectivePolicy` — the single authority for limits). The worker passes explicit limits
 * derived from the run's resolved selection (org + user + credential tiers) so per-user and per-key
 * ceilings apply to the run; workflow/MCP/channel-only callers resolve the org + agent/channel
 * effective limits here. State lives on the shared queue Redis (`REDIS_URL`).
 */
export function createRuntimeLimits(llm: Pick<LlmDomain, "service">): {
  limiter: TenantRuntimeLimiter;
  close(): Promise<void>;
} {
  const redis = createRedisLimiterClient();

  function tierOf(limits: LlmEffectiveLimits | null | undefined): RuntimeTierLimits {
    return {
      ratePerMinute: limits?.ratePerMinute ?? null,
      concurrency: limits?.concurrency ?? null,
    };
  }

  /**
   * The effective limits of the path an org would use by default: platform-only orgs use the
   * platform path; an org with eligible BYOK credentials uses the tenant-owned path (platform caps
   * never apply to BYOK); an override forcing platform selects the platform path.
   */
  function pickPathLimits(
    dto: Awaited<ReturnType<LlmDomain["service"]["getEffectivePolicy"]>>,
  ): LlmEffectiveLimits | null {
    const path = dto.platformForced
      ? dto.platform
      : dto.byok.available
        ? dto.byok
        : dto.platform.available
          ? dto.platform
          : null;
    return path?.limits ?? null;
  }

  const limiter = createTenantRuntimeLimiter({
    redis,
    async resolveLimits(input): Promise<ResolvedRuntimeLimits> {
      const dto = await llm.service.getEffectivePolicy({
        orgId: input.orgId,
        userId: input.userId ?? null,
        agentType: input.agentType ?? null,
        channel: input.channel ?? null,
      });
      const tier = tierOf(pickPathLimits(dto));
      // Org and scope carry the same resolved (min-of-layers) value, so the effective ceiling is
      // exactly what the llm policy resolved; user/credential tiers are supplied by the agent worker
      // from the selected run's limits.
      return { org: tier, scope: tier };
    },
  });
  return { limiter, close: () => redis.close() };
}
