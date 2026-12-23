import { noteSwallowed } from "../../platform/swallowed";

/**
 * `userId → { email, displayName }`, resolved server-side through the identity provider and cached.
 *
 * Cache-aside, like every other identity cache (Sentry's user cache, GitHub's profile cache): a miss costs one ZITADEL
 * call, a hit costs nothing, and a failure is suppressed for a few seconds so a burst of list reads cannot hammer a
 * failing IdP while a recovered ZITADEL is picked up again quickly. The caller decides how to render an unresolved id.
 */

export interface UserIdentity {
  userId: string;
  email: string | null;
  displayName: string | null;
}

export interface UserDirectory {
  findById(orgId: string, userId: string): Promise<UserIdentity | null>;
  /** Email → id, so a search stays an id filter instead of trusting client-supplied emails. */
  findIdByEmail(orgId: string, email: string): Promise<string | null>;
}

const IDENTITY_TTL_MS = 5 * 60_000;
const NEGATIVE_TTL_MS = 30_000;
/** Short on purpose: long enough to absorb a render burst, short enough that an outage does not pin the id fallback. */
const FAILURE_TTL_MS = 5_000;

type Entry = { identity: UserIdentity | null; expiresAt: number };

const cache = new Map<string, Entry>();
const inFlight = new Map<string, Promise<UserIdentity | null>>();

function cacheKey(orgId: string, userId: string): string {
  return `${orgId}:${userId}`;
}

export function resetUserIdentityCacheForTests(): void {
  cache.clear();
  inFlight.clear();
}

export interface UserIdentityResolver {
  resolve(orgId: string, userId: string): Promise<UserIdentity | null>;
  resolveMany(orgId: string, userIds: string[]): Promise<Record<string, UserIdentity | null>>;
  findIdByEmail(orgId: string, email: string): Promise<string | null>;
}

export function createUserIdentityResolver(directory: UserDirectory): UserIdentityResolver {
  async function resolve(orgId: string, userId: string): Promise<UserIdentity | null> {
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
        noteSwallowed("kernel.user-identity", cause);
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
      const out: Record<string, UserIdentity | null> = {};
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
        noteSwallowed("kernel.user-identity-email", cause);
        return null;
      }
    },
  };
}
