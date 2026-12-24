import type { LlmEffectiveLimits } from "@noname/contracts";
import type { LlmDomain } from "../domains/llm";
import {
  createRedisLimiterClient,
  createTenantRuntimeLimiter,
  type ResolvedRuntimeLimits,
  type RuntimeLimitsResolver,
  type RuntimeTierLimits,
  type TenantRuntimeLimiter,
} from "../kernel/runtime/redis-limiter";

/**
 * AR-F1 / LLM RFC composition: the one tenant runtime limiter shared by the agent worker, the
 * workflow resume sweep and MCP tools/call.
 *
 * The limiter is a mechanism only; its rate/concurrency values come from the `llm` policy
 * (`selection.resolveActivePathLimits` — the single authority for path/default/limit resolution).
 * The worker/enqueue pass explicit limits derived from the run's resolved selection (org + user +
 * credential tiers) so per-user and per-key ceilings apply to the run; workflow/MCP/channel-only
 * callers resolve the active path's org + agent/channel (+ user when named) tiers here, with a short
 * TTL cache so one sweep/MCP burst does not re-read the policy tables per acquire (review round 1
 * P2-6/P2-7).
 *
 * The org tier is the un-narrowed org/platform limit (`activePathLimits.org`); agent/channel
 * narrowing is the separate `scope` tier and user/member narrowing the `user` tier, so an agent
 * override never narrows unrelated runs through the shared `rate:org`/`lease:org` keys
 * (review round 1 P1-2).
 */
function tierOf(limits: LlmEffectiveLimits | null | undefined): RuntimeTierLimits {
  return {
    ratePerMinute: limits?.ratePerMinute ?? null,
    concurrency: limits?.concurrency ?? null,
  };
}

/** Default cache TTL for channel-only limit resolution; short enough to see policy edits quickly. */
export const RUNTIME_LIMITS_CACHE_TTL_MS = 5_000;
const MAX_CACHE_ENTRIES = 512;

export function createRuntimeLimitsResolver(
  llm: Pick<LlmDomain, "selection">,
  options: { ttlMs?: number; now?: () => number } = {},
): RuntimeLimitsResolver {
  const ttlMs = options.ttlMs ?? RUNTIME_LIMITS_CACHE_TTL_MS;
  const now = options.now ?? (() => Date.now());
  const cache = new Map<string, { at: number; limits: ResolvedRuntimeLimits }>();

  return async function resolveLimits(input): Promise<ResolvedRuntimeLimits> {
    const key = [input.orgId, input.agentType ?? "", input.channel ?? "", input.userId ?? ""].join(
      "\u0000",
    );
    const cached = ttlMs > 0 ? cache.get(key) : undefined;
    const at = now();
    if (cached && at - cached.at < ttlMs) return cached.limits;
    const resolved = await llm.selection.resolveActivePathLimits({
      orgId: input.orgId,
      agentType: input.agentType ?? null,
      channel: input.channel ?? null,
      userId: input.userId ?? null,
    });
    const limits: ResolvedRuntimeLimits = {
      org: tierOf(resolved.org),
      scope: tierOf(resolved.scope),
      ...(input.userId ? { user: tierOf(resolved.user) } : {}),
      credential: null,
    };
    if (ttlMs > 0) {
      if (cache.size >= MAX_CACHE_ENTRIES) cache.clear();
      cache.set(key, { at, limits });
    }
    return limits;
  };
}

export function createRuntimeLimits(llm: Pick<LlmDomain, "selection">): {
  limiter: TenantRuntimeLimiter;
  close(): Promise<void>;
} {
  const redis = createRedisLimiterClient();
  const limiter = createTenantRuntimeLimiter({
    redis,
    resolveLimits: createRuntimeLimitsResolver(llm),
  });
  return { limiter, close: () => redis.close() };
}
