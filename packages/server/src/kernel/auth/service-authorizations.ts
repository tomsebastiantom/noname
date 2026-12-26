/**
 * Cache of ZITADEL project authorizations for machine tokens.
 *
 * A service account's token carries no project roles, so the guard lists its authorizations per request —
 * one ZITADEL round trip on every aggregate call, and every call on a busy integration paid it. Roles change
 * rarely; a 30s TTL bounds staleness while collapsing the steady state to one lookup per account/project.
 *
 * Successful role writes evict in-process immediately and announce `auth.project_roles.changed` so other replicas
 * evict too, following the `tenant_settings.updated` pattern: Redis fan-out is best-effort, so the TTL is the
 * backstop for a lost event (a write made outside this API, or an event lost while Redis is degraded) — never
 * invalidation alone. The fill fence below prevents an in-flight read that started before the write from re-storing
 * the old roles after it.
 *
 * Failures are not cached: an outage must be retried on the next call, not remembered as "no roles".
 */

import { eventBus } from "../runtime/event-bus";

export const PROJECT_ROLES_CACHE_TTL_MS = 30_000;
export const PROJECT_ROLES_CHANGED_EVENT = "auth.project_roles.changed";
const MAX_ENTRIES = 500;

type Entry = { roles: string[]; expiresAt: number };

const cache = new Map<string, Entry>();
/** Incremented by every eviction; an in-flight fill only stores when no eviction happened since it started. */
let invalidationGeneration = 0;
const moduleState: { invalidationWired: boolean } = { invalidationWired: false };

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

/** Evict one subject's roles and fence any fill that began before this call from re-storing stale roles. */
export function invalidateProjectRoles(orgId: string, projectId: string, userId: string): void {
  invalidationGeneration += 1;
  cache.delete(key(orgId, projectId, userId));
}

function wireInvalidation(): void {
  if (moduleState.invalidationWired) return;
  moduleState.invalidationWired = true;
  eventBus.subscribe(PROJECT_ROLES_CHANGED_EVENT, async (payload) => {
    const change = payload as {
      orgId?: unknown;
      projectId?: unknown;
      userId?: unknown;
    } | null;
    if (
      typeof change?.orgId === "string" &&
      change.orgId &&
      typeof change.projectId === "string" &&
      change.projectId &&
      typeof change.userId === "string" &&
      change.userId
    ) {
      invalidateProjectRoles(change.orgId, change.projectId, change.userId);
    }
  });
}

/** Tell other replicas to evict the one cache entry a successful role write changed (best-effort, with TTL backstop). */
export function announceProjectRolesChanged(
  orgId: string,
  projectId: string,
  userId: string,
): void {
  wireInvalidation();
  void eventBus.publish(PROJECT_ROLES_CHANGED_EVENT, { orgId, projectId, userId });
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

  wireInvalidation();
  const fillGeneration = invalidationGeneration;
  const rows = await list(orgId, projectId);
  const roles = (rows.find((row) => row.user?.id === userId)?.roles ?? [])
    .map((role) => role.key?.trim())
    .filter((role): role is string => Boolean(role));

  // An invalidation that raced this read wins: the caller still gets what the provider returned, but the stale
  // roles are not allowed to re-enter the cache for the rest of the TTL.
  if (invalidationGeneration === fillGeneration) {
    cache.set(entryKey, { roles, expiresAt: at + PROJECT_ROLES_CACHE_TTL_MS });
    prune(at);
  }
  return [...roles];
}

/** Test seam: the cache is process-wide by design. */
export function clearProjectRolesCache(): void {
  invalidationGeneration += 1;
  cache.clear();
}
