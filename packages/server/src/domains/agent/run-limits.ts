import type { LlmEffectiveLimits } from "@noname/contracts";
import type { ResolvedRuntimeLimits, RuntimeTierLimits } from "../../kernel/runtime/redis-limiter";
import type { LlmPathLimits, LlmRunSelection } from "../llm";

/**
 * Map the `llm`-resolved run limits onto the agent runtime's mechanisms.
 *
 * The `llm` domain is the single limit authority (RFC §6.3); the run-tree envelope and the Redis
 * limiter are the mechanisms that execute its values. These two mappings are the only join, so the
 * worker's admission check, the envelope ceiling and the limiter cannot disagree.
 */

/**
 * The per-run token ceiling: `min(user.runTokens, credential.runTokens)` when a credential is
 * selected (the key's run cap is also bounded by the acting user's/member's run cap), else the
 * user/org run ceiling. Mirrors `evaluateLimitAdmission`'s run-scope rule.
 */
export function runTokenCeilingOf(limits: LlmPathLimits): number | null {
  const user = limits.user.runTokens;
  const credential = limits.credential.runTokens;
  if (user === null) return credential;
  if (credential === null) return user;
  return Math.min(user, credential);
}

/**
 * The run-tree envelope's `token_limit` is a non-null bigint. An uncapped llm policy maps to the
 * largest safe integer, which is "effectively unlimited" while keeping the envelope ledger and its
 * CHECK invariants intact.
 */
export const UNCAPPED_RUN_TOKEN_LIMIT = Number.MAX_SAFE_INTEGER;

export function runTreeTokenLimit(limits: LlmPathLimits): number {
  return runTokenCeilingOf(limits) ?? UNCAPPED_RUN_TOKEN_LIMIT;
}

function tierOf(limits: LlmEffectiveLimits): RuntimeTierLimits {
  return { ratePerMinute: limits.ratePerMinute, concurrency: limits.concurrency };
}

/**
 * Build the limiter's tier set from the selected run: org aggregate (which already includes
 * agent/channel narrowing), the acting user's/member's ceiling, and the selected credential's own
 * ceiling. `null` (uncapped) tiers contribute no Redis keys.
 */
export function runtimeLimitsFromSelection(selection: LlmRunSelection): ResolvedRuntimeLimits {
  const org = tierOf(selection.limits.org);
  return {
    org,
    scope: org,
    ...(selection.userId ? { user: tierOf(selection.limits.user) } : {}),
    credential: tierOf(selection.limits.credential),
  };
}
