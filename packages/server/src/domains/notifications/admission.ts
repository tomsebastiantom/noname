/**
 * Per-tenant admission control (RFC-COMMS-001 §5.2).
 *
 * BullMQ's `rateLimit` is per worker, not per tenant, so fairness cannot live in the worker. It
 * lives here: a fixed window per tenant per lane. The point is not precision, it is that one tenant
 * sending 100/s cannot consume the platform — the others keep their share.
 *
 * Fail-open on infrastructure errors: a Redis outage must not stop password resets. The alternative
 * (fail-closed) turns a cache failure into a communications outage.
 */

import { noteSwallowed } from "../../platform/swallowed";
import type { CommsLane } from "./delivery/queue";

export type AdmissionDecision = { ok: true } | { ok: false; retryAfterMs: number };

export type Admission = (orgId: string, lane: CommsLane) => Promise<AdmissionDecision>;

export interface Counter {
  /** Increments the counter, setting its TTL on first use. Returns the value after increment. */
  increment(key: string, ttlMs: number): Promise<number>;
}

export const DEFAULT_LIMITS = {
  /** Transactional/service: generous, but not the whole platform. */
  txPerWindow: 40,
  /** Marketing/bulk: a broadcast trickles; a receipt does not wait behind it. */
  bulkPerWindow: 20,
  windowMs: 1000,
} as const;

export function createAdmission(deps: {
  counter: Counter;
  limits?: Partial<typeof DEFAULT_LIMITS>;
  now?: () => number;
}): Admission {
  const { counter } = deps;
  const limits = { ...DEFAULT_LIMITS, ...deps.limits };
  const now = deps.now ?? Date.now;

  return async function admit(orgId, lane) {
    const limit = lane === "tx" ? limits.txPerWindow : limits.bulkPerWindow;
    const windowIndex = Math.floor(now() / limits.windowMs);
    const key = `comms:admit:${orgId}:${lane}:${windowIndex}`;

    try {
      const count = await counter.increment(key, limits.windowMs * 2);
      if (count <= limit) return { ok: true };
      // Retry inside the next window rather than at its end: a delayed job is a job that still sends.
      return { ok: false, retryAfterMs: Math.ceil(limits.windowMs / 2) };
    } catch (cause) {
      noteSwallowed("notifications.admission-store", cause);
      return { ok: true };
    }
  };
}
