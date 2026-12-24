/**
 * Fixed-window limiter used by the delegated-token mint path (`registry-service.ts`).
 *
 * Per-agent run rate/concurrency limits moved to the `llm` policy and the shared Redis limiter
 * (`kernel/runtime/redis-limiter.ts`, RFC-LLM-PROVIDER-KEYS-MODELS-AND-LIMITS 6.3); this
 * process-local window remains only for token minting, where a per-replica cap is sufficient.
 */

/** The outcome of taking a slot: allowed, or refused with how long the caller must wait. */
export type LimiterVerdict = { ok: true } | { ok: false; retryAfterMs: number };

export interface FixedWindowLimiter {
  /** Consume one slot for `key` under `limit` per window. A non-positive limit means "no limit" here. */
  take(key: string, limit: number): LimiterVerdict;
  /** Drop every bucket. Tests only: the window is wall-clock. */
  reset(): void;
}

export function createFixedWindowLimiter(
  windowMs = 60_000,
  now: () => number = () => Date.now(),
): FixedWindowLimiter {
  const buckets = new Map<string, { count: number; resetAt: number }>();
  return {
    take(key, limit) {
      if (!Number.isFinite(limit) || limit <= 0) return { ok: true };
      const at = now();
      const bucket = buckets.get(key);
      if (!bucket || bucket.resetAt <= at) {
        buckets.set(key, { count: 1, resetAt: at + windowMs });
        return { ok: true };
      }
      if (bucket.count >= limit) return { ok: false, retryAfterMs: bucket.resetAt - at };
      bucket.count += 1;
      return { ok: true };
    },
    reset() {
      buckets.clear();
    },
  };
}
