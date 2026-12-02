import { noteSwallowed } from "../../platform/swallowed";
/**
 * Circuit breaker per (org, provider) — RFC-COMMS-001 §5.4.
 *
 * A dead provider should cost one failed attempt per tenant, not one per message: after a few
 * retryable failures the provider is skipped for a cooldown window, and the next send goes straight
 * to the fallback. The breaker fails **open** on infrastructure errors, for the same reason admission
 * does: a Redis outage must not stop mail.
 */

export interface BreakerStore {
  increment(key: string, ttlMs: number): Promise<number>;
  read(key: string): Promise<number>;
  clear(key: string): Promise<void>;
}

export interface Breaker {
  isOpen(orgId: string, provider: string): Promise<boolean>;
  recordFailure(orgId: string, provider: string): Promise<void>;
  reset(orgId: string, provider: string): Promise<void>;
}

export const BREAKER_DEFAULTS = { threshold: 5, cooldownMs: 60_000 } as const;

export function breakerKey(orgId: string, provider: string): string {
  return `comms:breaker:${orgId}:${provider}`;
}

export function createBreaker(deps: {
  store: BreakerStore;
  threshold?: number;
  cooldownMs?: number;
}): Breaker {
  const { store } = deps;
  const threshold = deps.threshold ?? BREAKER_DEFAULTS.threshold;
  const cooldownMs = deps.cooldownMs ?? BREAKER_DEFAULTS.cooldownMs;
  const key = breakerKey;

  return {
    async isOpen(orgId, provider) {
      try {
        return (await store.read(key(orgId, provider))) >= threshold;
      } catch (cause) {
        noteSwallowed("notifications.breaker-read", cause);
        return false;
      }
    },

    async recordFailure(orgId, provider) {
      try {
        await store.increment(key(orgId, provider), cooldownMs);
      } catch (cause) {
        // Best-effort: the send already failed; the breaker is an optimisation, not a guarantee.
        noteSwallowed("notifications.breaker-increment", cause);
      }
    },

    async reset(orgId, provider) {
      try {
        await store.clear(key(orgId, provider));
      } catch (cause) {
        // Same reasoning.
        noteSwallowed("notifications.breaker-clear", cause);
      }
    },
  };
}
