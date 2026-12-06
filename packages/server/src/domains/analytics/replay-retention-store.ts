import type {
  ReplayRetentionPolicy,
  ReplayRetentionUpdate,
  ReplayStoredPolicy,
} from "./replay-retention";
import {
  effectiveRetentionPolicy,
  REPLAY_RETENTION_BYTES_BOUNDS,
  REPLAY_RETENTION_DAYS_BOUNDS,
  ReplayRetentionError,
  resolveRetentionUpdate,
} from "./replay-retention";

/**
 * Where a tenant's replay policy lives, as a port: `get`/`put` of one small JSON object per org.
 *
 * It is the same object store the chunks use (`replays/{orgId}/retention.json`) — see the decision record. Nothing else in the
 * repo owns per-org replay configuration, and adding a Postgres column would need a migration this lane does not own.
 */
export interface ReplayPolicyStorage {
  readPolicy(orgId: string): Promise<unknown | null>;
  writePolicy(orgId: string, policy: ReplayStoredPolicy): Promise<void>;
}

/**
 * Cache-aside with a short TTL, the same shape `tenant-settings.service.ts` uses:
 *
 * - the list route reads the policy on every request, and a session read is already the expensive part;
 * - a **write** evicts, and the fence generation stops an in-flight fill from re-storing the pre-write value — the bug
 *   `tenant-settings.service.ts` documents at length, and the reason this is not a plain `Map` read/write.
 * - the TTL is short because a purge run on another replica uses the same policy, and a stale window would let it delete
 *   recordings the tenant has just extended.
 */
const POLICY_CACHE_TTL_MS = 30_000;

type CacheEntry = { policy: ReplayRetentionPolicy; expiresAt: number };

const cache = new Map<string, CacheEntry>();
const generation = new Map<string, number>();
const inFlight = new Map<string, Promise<ReplayRetentionPolicy>>();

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
  get(orgId: string): Promise<ReplayRetentionPolicy>;
  put(orgId: string, update: ReplayRetentionUpdate | unknown): Promise<ReplayRetentionPolicy>;
}

export function createReplayRetentionStore(
  storage: ReplayPolicyStorage | null,
): ReplayRetentionStore {
  async function get(orgId: string): Promise<ReplayRetentionPolicy> {
    const now = Date.now();
    const cached = cache.get(orgId);
    if (cached && cached.expiresAt > now) return cached.policy;
    if (cached) cache.delete(orgId);

    const pending = inFlight.get(orgId);
    if (pending) return pending;

    const fillGeneration = currentGeneration(orgId);
    const load = (async () => {
      let stored: unknown = null;
      if (storage) {
        try {
          stored = await storage.readPolicy(orgId);
        } catch {
          // An unreadable policy object is not a reason to hide the surface: the default window applies and the purge
          // still runs with a bounded policy. The failure is visible on the next save (a 503 naming the store).
          stored = null;
        }
      }
      const policy = effectiveRetentionPolicy(stored);
      if (currentGeneration(orgId) === fillGeneration) {
        cache.set(orgId, { policy, expiresAt: Date.now() + POLICY_CACHE_TTL_MS });
      }
      return policy;
    })();

    inFlight.set(orgId, load);
    try {
      return await load;
    } finally {
      inFlight.delete(orgId);
    }
  }

  return {
    get,

    async put(orgId, update) {
      if (!storage) {
        throw new ReplayRetentionError(
          "REPLAY_RETENTION_STORAGE_UNAVAILABLE",
          "Replay retention cannot be saved: the object store is not configured (R2_BUCKET/R2_ENDPOINT), so there is nowhere to keep the policy or the recordings it governs.",
          { bounds: { days: REPLAY_RETENTION_DAYS_BOUNDS, bytes: REPLAY_RETENTION_BYTES_BOUNDS } },
        );
      }

      const current = await get(orgId);
      const next = resolveRetentionUpdate(current, update);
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
