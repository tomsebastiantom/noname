/**
 * Fixed-window limiters for the agent domain (F4 §5.4).
 *
 * There were two copies of this shape waiting to be written — the token-mint limiter in `registry-service.ts` and the
 * per-agent `runsPerMinute` F4 adds — so it lives here once and both callers take a slot from it. Process-local by
 * design: a shared (Redis) limiter is only needed once there is more than one replica, and turning a per-tenant cap
 * into a distributed one is a separate decision with its own failure modes (a Redis outage must not become "no limit").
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
