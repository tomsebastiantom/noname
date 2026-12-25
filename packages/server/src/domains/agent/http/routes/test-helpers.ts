import { vi } from "vitest";
import type { UserIdentity, UserIdentityResolver } from "../../../../kernel/auth/user-identity";

/**
 * In-memory directory double for agent route tests. Only ids present in `directory` resolve (the same
 * miss semantics as the real resolver); the returned spies keep call arguments assertable.
 */
export function testIdentityResolver(
  directory: Record<string, { displayName?: string | null; email?: string | null }> = {},
) {
  const lookup = (userId: string): UserIdentity | null => {
    const entry = directory[userId];
    if (!entry) return null;
    return { userId, displayName: entry.displayName ?? null, email: entry.email ?? null };
  };
  return {
    resolve: vi.fn(async (_orgId: string, userId: string) => lookup(userId)),
    resolveMany: vi.fn(async (_orgId: string, userIds: string[]) =>
      Object.fromEntries(userIds.map((userId) => [userId, lookup(userId)])),
    ),
    findIdByEmail: vi.fn(async () => null),
  } satisfies UserIdentityResolver;
}
