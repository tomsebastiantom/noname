/**
 * Per-recipient frequency cap (RFC-COMMS-004 §6.3).
 *
 * The tenant-wide admission control (RFC-001 §5.2) protects the platform from one busy tenant. This
 * protects a *person* from one busy tenant: "no more than N marketing messages a day", regardless of
 * how many triggers fired.
 *
 * Counted per (org, contact, category, local day) in Redis, so a tenant cannot send the same person
 * ten emails by fanning out ten different triggers. Transactional and service mail are exempt — a
 * receipt is not marketing, and capping it would be a bug, not a courtesy.
 *
 * Fails **open** on infrastructure errors, like admission and the breaker: a Redis outage must not
 * silently stop marketing for everyone.
 */

import { noteSwallowed } from "../../platform/swallowed";
import type { Counter } from "./admission";

export interface FatigueDecision {
  allowed: boolean;
  /** How many messages this person has already received in the window, including this one. */
  count: number;
  limit: number;
}

export type FatigueCap = (input: {
  orgId: string;
  contactId: string;
  category: string;
  now?: Date;
}) => Promise<FatigueDecision>;

const DEFAULT_DAILY_CAP = 3;

function configuredLimit(): number {
  const raw = Number(process.env.COMMS_MARKETING_DAILY_CAP ?? "");
  if (!Number.isFinite(raw) || raw < 1) return DEFAULT_DAILY_CAP;
  return Math.floor(raw);
}

function dayKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function createFatigueCap(deps: { counter: Counter; limit?: number }): FatigueCap {
  const limit = deps.limit ?? configuredLimit();

  return async function fatigueCap(input) {
    const now = input.now ?? new Date();
    // 48 hours: the key must outlive its day even with a timezone offset on either side.
    const key = `comms:fatigue:${input.orgId}:${input.contactId}:${input.category}:${dayKey(now)}`;

    try {
      const count = await deps.counter.increment(key, 48 * 60 * 60 * 1000);
      return { allowed: count <= limit, count, limit };
    } catch (cause) {
      noteSwallowed("notifications.fatigue-store", cause);
      return { allowed: true, count: 0, limit };
    }
  };
}
