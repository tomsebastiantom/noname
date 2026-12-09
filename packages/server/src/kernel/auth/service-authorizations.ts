/**
 * Cache of ZITADEL project authorizations for machine tokens.
 *
 * A service account's token carries no project roles, so the guard lists its authorizations per request —
 * one ZITADEL round trip on every aggregate call, and every call on a busy integration paid it. Roles change
 * rarely; a 30s TTL bounds staleness while collapsing the steady state to one lookup per account/project.
 *
 * Failures are not cached: an outage must be retried on the next call, not remembered as "no roles".
 */

const CACHE_TTL_MS = 30_000;
const MAX_ENTRIES = 500;

type Entry = { roles: string[]; expiresAt: number };

const cache = new Map<string, Entry>();

export type ProjectAuthorizations = ReadonlyArray<{
  user?: { id?: string | null } | null;
  roles?: ReadonlyArray<{ key?: string | null }> | null;
}>;

function key(orgId: string, projectId: string, userId: string): string {
  return `${orgId}\u0000${projectId}\u0000${userId}`;
}

function prune(now: number): void {
  if (cache.size <= MAX_ENTRIES) return;
  for (const [entryKey, entry] of cache) {
    if (entry.expiresAt <= now) cache.delete(entryKey);
  }
  // Still over the cap: drop the oldest insertions (Map preserves insertion order).
  while (cache.size > MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

/** Role keys for one user on one project, served from a short-lived cache. */
export async function cachedProjectRoles(
  list: (orgId: string, projectId: string) => Promise<ProjectAuthorizations>,
  orgId: string,
  projectId: string,
  userId: string,
  now: () => number = Date.now,
): Promise<string[]> {
  const at = now();
  const entryKey = key(orgId, projectId, userId);
  const cached = cache.get(entryKey);
  if (cached && cached.expiresAt > at) return [...cached.roles];

  const rows = await list(orgId, projectId);
  const roles = (rows.find((row) => row.user?.id === userId)?.roles ?? [])
    .map((role) => role.key?.trim())
    .filter((role): role is string => Boolean(role));

  cache.set(entryKey, { roles, expiresAt: at + CACHE_TTL_MS });
  prune(at);
  return [...roles];
}

/** Test seam: the cache is process-wide by design. */
export function clearProjectRolesCache(): void {
  cache.clear();
}
