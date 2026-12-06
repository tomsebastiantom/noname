import { noteSwallowed } from "../../platform/swallowed";

/**
 * `userId → { email, displayName }`, resolved server-side through ZITADEL and cached.
 *
 * Why not the event's `meta.userEmail`: the recorder can send anything, and 0 of 155,199 analytics events carry an email
 * (the access token has no `email` claim), so the column was both untrusted and empty. The id in `meta.userId` is set by the
 * ingest route from the verified request actor (`enrichEventMeta`), so it is the only identity worth resolving — and the
 * directory read is where the human name comes from.
 *
 * Cache-aside, like every other identity cache (Sentry's user cache, GitHub's profile cache): a miss costs one ZITADEL call,
 * a hit costs nothing, and a **failure is suppressed for a few seconds** so a burst of list reads cannot hammer a failing IdP,
 * while a recovered ZITADEL is picked up again almost immediately. The fallback is the numeric id, which the DTO allows.
 */

export interface ReplayUserIdentity {
  userId: string;
  email: string | null;
  displayName: string | null;
}

export interface ReplayUserDirectory {
  findById(orgId: string, userId: string): Promise<ReplayUserIdentity | null>;
  /** Email → id, so a search stays an id filter instead of trusting event emails. */
  findIdByEmail(orgId: string, email: string): Promise<string | null>;
}

const IDENTITY_TTL_MS = 5 * 60_000;
const NEGATIVE_TTL_MS = 30_000;
/** Short on purpose: long enough to absorb a render burst, short enough that an outage does not pin the id fallback. */
const FAILURE_TTL_MS = 5_000;

type Entry = { identity: ReplayUserIdentity | null; expiresAt: number };

const cache = new Map<string, Entry>();
const inFlight = new Map<string, Promise<ReplayUserIdentity | null>>();

function cacheKey(orgId: string, userId: string): string {
  return `${orgId}:${userId}`;
}

export function resetReplayIdentityCacheForTests(): void {
  cache.clear();
  inFlight.clear();
}

export interface ReplayIdentityResolver {
  resolve(orgId: string, userId: string): Promise<ReplayUserIdentity | null>;
  resolveMany(orgId: string, userIds: string[]): Promise<Record<string, ReplayUserIdentity | null>>;
  findIdByEmail(orgId: string, email: string): Promise<string | null>;
}

export function createReplayIdentityResolver(
  directory: ReplayUserDirectory,
): ReplayIdentityResolver {
  async function resolve(orgId: string, userId: string): Promise<ReplayUserIdentity | null> {
    const key = cacheKey(orgId, userId);
    const now = Date.now();
    const cached = cache.get(key);
    if (cached && cached.expiresAt > now) return cached.identity;

    const pending = inFlight.get(key);
    if (pending) return pending;

    const load = (async () => {
      try {
        const identity = await directory.findById(orgId, userId);
        cache.set(key, {
          identity,
          expiresAt: Date.now() + (identity ? IDENTITY_TTL_MS : NEGATIVE_TTL_MS),
        });
        return identity;
      } catch (cause) {
        noteSwallowed("analytics.replay-identity", cause);
        // Suppress repeat lookups for a few seconds (a render burst, a retry) but never for the full identity TTL: the id
        // fallback must not outlive a transient ZITADEL failure.
        cache.set(key, { identity: null, expiresAt: Date.now() + FAILURE_TTL_MS });
        return null;
      }
    })();

    inFlight.set(key, load);
    try {
      return await load;
    } finally {
      inFlight.delete(key);
    }
  }

  return {
    resolve,

    async resolveMany(orgId, userIds) {
      const unique = [...new Set(userIds.filter((id) => typeof id === "string" && id.length > 0))];
      const out: Record<string, ReplayUserIdentity | null> = {};
      await Promise.all(
        unique.map(async (userId) => {
          out[userId] = await resolve(orgId, userId);
        }),
      );
      return out;
    },

    async findIdByEmail(orgId, email) {
      try {
        return await directory.findIdByEmail(orgId, email);
      } catch (cause) {
        noteSwallowed("analytics.replay-identity-email", cause);
        return null;
      }
    },
  };
}
