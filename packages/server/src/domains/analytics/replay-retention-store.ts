import { noteSwallowed } from "../../platform/swallowed";
import type {
  ReplayRetentionPolicy,
  ReplayRetentionUpdate,
  ReplayStoredPolicy,
} from "./replay-retention";
import {
  defaultRetentionPolicy,
  REPLAY_RETENTION_BYTES_BOUNDS,
  REPLAY_RETENTION_DAYS_BOUNDS,
  ReplayRetentionError,
  type ResolvedRetentionPolicy,
  resolveRetentionPolicy,
  resolveRetentionUpdate,
  unreadablePolicyError,
} from "./replay-retention";

/**
 * Where a tenant's replay policy lives, as a port: `get`/`put` of one small JSON object per org.
 *
 * It is the same object store the chunks use (`replays/{orgId}/retention.json`) — see the decision record. Nothing else in the
 * repo owns per-org replay configuration, and adding a Postgres column would need a migration this lane does not own.
 *
 * `readPolicy` must answer **null only when the object does not exist** and throw for anything else: that difference is what
 * lets a destructive path tell "no policy yet, the default applies" from "the policy could not be read, do not delete".
 */
export interface ReplayPolicyStorage {
  readPolicy(orgId: string): Promise<unknown | null>;
  writePolicy(orgId: string, policy: ReplayStoredPolicy): Promise<void>;
}

/**
 * Cache-aside with a short TTL, the same shape `tenant-settings.service.ts` uses:
 *
 * - the list route reads the policy on every request, and a session read is already the expensive part;
 * - a **write** evicts, and the fence generation stops an in-flight fill from re-storing the pre-write value;
 * - the TTL is short because a purge run on another replica uses the same policy, and a stale window would let it delete
 *   recordings the tenant has just extended;
 * - an unhealthy resolution is cached for **5 s**, not 30: it must be retried soon (the bucket may be back), and it must never
 *   masquerade as a healthy read;
 * - the map is bounded and cleared wholesale when it grows past a tenant-count ceiling, so a pathological org-id stream cannot
 *   grow it without limit.
 */
const POLICY_CACHE_TTL_MS = 30_000;
const UNHEALTHY_CACHE_TTL_MS = 5_000;
const CACHE_MAX_ENTRIES = 5_000;

type CacheEntry = { resolution: ResolvedRetentionPolicy; expiresAt: number };

const cache = new Map<string, CacheEntry>();
const generation = new Map<string, number>();
const inFlight = new Map<string, Promise<ResolvedRetentionPolicy>>();

function currentGeneration(orgId: string): number {
  return generation.get(orgId) ?? 0;
}

export function invalidateReplayRetention(orgId: string): void {
  generation.set(orgId, currentGeneration(orgId) + 1);
  cache.delete(orgId);
}

export function resetReplayRetentionCacheForTests(): void {
  cache.clear();
  generation.clear();
  inFlight.clear();
}

export interface ReplayRetentionStore {
  /** The displayed policy. Falls back to the default for display, but carries `state` so a caller can say the purge is blocked. */
  get(orgId: string): Promise<ReplayRetentionPolicy>;
  /** The policy a **destructive** path may use: throws `REPLAY_RETENTION_STORAGE_UNAVAILABLE` unless the stored object is usable. */
  resolveForPurge(orgId: string): Promise<ReplayRetentionPolicy>;
  put(orgId: string, update: ReplayRetentionUpdate | unknown): Promise<ReplayRetentionPolicy>;
}

export function createReplayRetentionStore(
  storage: ReplayPolicyStorage | null,
): ReplayRetentionStore {
  async function load(orgId: string): Promise<ResolvedRetentionPolicy> {
    if (!storage) {
      // No store: nothing is persisted, so "missing" is the honest answer for display. `resolveForPurge` refuses separately —
      // a purge without a bucket cannot delete blobs, and the apply route answers `storage_unavailable` before it gets here.
      return { policy: { ...defaultRetentionPolicy(), state: "unreadable" }, state: "unreadable" };
    }
    try {
      const stored = await storage.readPolicy(orgId);
      return resolveRetentionPolicy(stored);
    } catch (cause) {
      noteSwallowed("analytics.replay-retention-read", cause);
      return { policy: { ...defaultRetentionPolicy(), state: "unreadable" }, state: "unreadable" };
    }
  }

  async function resolution(orgId: string): Promise<ResolvedRetentionPolicy> {
    const now = Date.now();
    const cached = cache.get(orgId);
    if (cached && cached.expiresAt > now) return cached.resolution;
    if (cached) cache.delete(orgId);

    const pending = inFlight.get(orgId);
    if (pending) return pending;

    const fillGeneration = currentGeneration(orgId);
    const task = load(orgId).then((resolved) => {
      if (currentGeneration(orgId) === fillGeneration) {
        if (cache.size >= CACHE_MAX_ENTRIES) cache.clear();
        cache.set(orgId, {
          resolution: resolved,
          expiresAt:
            Date.now() + (resolved.state === "ok" ? POLICY_CACHE_TTL_MS : UNHEALTHY_CACHE_TTL_MS),
        });
      }
      return resolved;
    });

    inFlight.set(orgId, task);
    try {
      return await task;
    } finally {
      inFlight.delete(orgId);
    }
  }

  return {
    async get(orgId) {
      return (await resolution(orgId)).policy;
    },

    async resolveForPurge(orgId) {
      if (!storage) {
        throw new ReplayRetentionError(
          "REPLAY_RETENTION_STORAGE_UNAVAILABLE",
          "Replay retention cannot run: the object store is not configured (R2_BUCKET/R2_ENDPOINT), so neither the policy nor the recordings it governs can be read or deleted.",
          {},
        );
      }
      const resolved = await resolution(orgId);
      if (resolved.state !== "ok") throw unreadablePolicyError(resolved.state, orgId);
      return resolved.policy;
    },

    async put(orgId, update) {
      if (!storage) {
        throw new ReplayRetentionError(
          "REPLAY_RETENTION_STORAGE_UNAVAILABLE",
          "Replay retention cannot be saved: the object store is not configured (R2_BUCKET/R2_ENDPOINT), so there is nowhere to keep the policy or the recordings it governs.",
          { bounds: { days: REPLAY_RETENTION_DAYS_BOUNDS, bytes: REPLAY_RETENTION_BYTES_BOUNDS } },
        );
      }

      const current = await resolution(orgId);
      const next = resolveRetentionUpdate(current.policy, update, current.state);
      await storage.writePolicy(orgId, {
        retentionDays: next.retentionDays,
        maxBytes: next.maxBytes,
        updatedAt: next.updatedAt ?? new Date().toISOString(),
      });
      // Evict+invalidate rather than pre-warm: the value just written is the value the next read must see, and the
      // generation bump is what makes a concurrent in-flight fill safe.
      invalidateReplayRetention(orgId);
      return next;
    },
  };
}
