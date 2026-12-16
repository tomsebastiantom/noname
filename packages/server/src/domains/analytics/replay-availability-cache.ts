import type { ReplayChunkExistence } from "./replay-storage";

/**
 * A small, bounded, single-flight cache for replay blob existence probes.
 *
 * A list page is bounded, but every refresh used to HEAD every session's first chunk again. The cache is deliberately
 * short-lived and never stores `unavailable`: an outage must be retried, and a missing result is still allowed to age out
 * after a retention run. `clear()` bumps a generation so an in-flight probe started before an apply cannot repopulate
 * the cache with a stale "present".
 */
export interface ReplayAvailabilityCacheOptions {
  ttlMs?: number;
  maxEntries?: number;
  now?: () => number;
}

export interface ReplayAvailabilityCache {
  get(key: string): ReplayChunkExistence | undefined;
  resolve(
    key: string,
    probe: (key: string) => Promise<ReplayChunkExistence>,
  ): Promise<ReplayChunkExistence>;
  clear(): void;
}

export function createReplayAvailabilityCache(
  options: ReplayAvailabilityCacheOptions = {},
): ReplayAvailabilityCache {
  const ttlMs = options.ttlMs ?? 30_000;
  const maxEntries = options.maxEntries ?? 20_000;
  const now = options.now ?? Date.now;
  const entries = new Map<string, { state: ReplayChunkExistence; expiresAt: number }>();
  const inFlight = new Map<string, Promise<ReplayChunkExistence>>();
  let generation = 0;

  function set(key: string, state: ReplayChunkExistence) {
    if (entries.size >= maxEntries) {
      const oldest = entries.keys().next().value as string | undefined;
      if (oldest !== undefined) entries.delete(oldest);
    }
    entries.delete(key);
    entries.set(key, { state, expiresAt: now() + ttlMs });
  }

  function get(key: string): ReplayChunkExistence | undefined {
    const entry = entries.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= now()) {
      entries.delete(key);
      return undefined;
    }
    // Refresh recency for the bounded Map (LRU eviction).
    entries.delete(key);
    entries.set(key, entry);
    return entry.state;
  }

  return {
    get,
    async resolve(key, probe) {
      const cached = get(key);
      if (cached) return cached;
      const pending = inFlight.get(key);
      if (pending) return pending;
      const startedGeneration = generation;
      const request = probe(key)
        .then((state) => {
          if (startedGeneration === generation && state !== "unavailable") set(key, state);
          return state;
        })
        .finally(() => {
          if (inFlight.get(key) === request) inFlight.delete(key);
        });
      inFlight.set(key, request);
      return request;
    },
    clear() {
      generation += 1;
      entries.clear();
      inFlight.clear();
    },
  };
}

/** The module's process-wide mutable state, in one named object rather than a loose binding (SRV-C-06). */
const moduleState: { sharedCache: ReplayAvailabilityCache | null } = { sharedCache: null };

/** Process-wide list cache; the scheduled sweep and the manual apply invalidate the same instance. */
export function sharedReplayAvailabilityCache(): ReplayAvailabilityCache {
  moduleState.sharedCache ??= createReplayAvailabilityCache();
  return moduleState.sharedCache;
}

export function invalidateReplayAvailabilityCache(): void {
  moduleState.sharedCache?.clear();
}

export function resetReplayAvailabilityCacheForTests(): void {
  moduleState.sharedCache = null;
}
