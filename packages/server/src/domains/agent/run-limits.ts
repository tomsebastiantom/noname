import type { LlmEffectiveLimits } from "@noname/contracts";
import type { ResolvedRuntimeLimits, RuntimeTierLimits } from "../../kernel/runtime/redis-limiter";
import { type LlmPathLimits, type LlmRunSelection, runTokenCeilingOf } from "../llm";

/**
 * Map the `llm`-resolved run limits onto the agent runtime's mechanisms.
 *
 * The `llm` domain is the single limit authority (RFC §6.3); the run-tree envelope and the Redis
 * limiter are the mechanisms that execute its values. This module only maps shapes:
 * - the org limiter tier is the selection's un-narrowed `orgLimits` (org/platform layers only) so an
 *   agent/channel override narrows `scope` (and `user`), never unrelated org runs;
 * - the run-tree ceiling uses the one shared `runTokenCeilingOf` helper (`min(user, credential)`).
 */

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
 * Build the limiter's tier set from the selected run:
 * - `org`: org/platform layers only (shared org aggregate bucket/lease);
 * - `scope`: org + agent-type/channel layers;
 * - `user`: org + agent/channel + user/member layers (when a user acts);
 * - `credential`: org/agent/channel layers + the selected key's own cap.
 * `null` (uncapped) tiers contribute no Redis keys.
 */
export function runtimeLimitsFromSelection(selection: LlmRunSelection): ResolvedRuntimeLimits {
  const org = tierOf(selection.orgLimits);
  const scope = tierOf(selection.limits.org);
  return {
    org,
    scope,
    ...(selection.userId ? { user: tierOf(selection.limits.user) } : {}),
    credential: tierOf(selection.limits.credential),
  };
}
