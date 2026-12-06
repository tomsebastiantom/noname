import { findZitadelUserById, findZitadelUserIdByEmail } from "../../../kernel/auth/zitadel/users";
import type { ReplayUserDirectory } from "../replay-identity";

/**
 * The ZITADEL directory the replay list reads through.
 *
 * It lives under `analytics/adapters/` and imports the **kernel** user reads, not `domains/auth/.../adapters/zitadel/users`
 * — a domain importing another domain's adapter is exactly the layering `kernel/layering-guard.test.ts` forbids. The auth
 * adapter keeps the same by-id/by-email names for its own callers, delegating to the same kernel functions, so there is one
 * implementation of each read.
 */
export function createZitadelReplayUserDirectory(): ReplayUserDirectory {
  return {
    async findById(orgId, userId) {
      const identity = await findZitadelUserById(orgId, userId);
      return identity
        ? { userId: identity.userId, email: identity.email, displayName: identity.displayName }
        : null;
    },
    findIdByEmail(orgId, email) {
      return findZitadelUserIdByEmail(orgId, email);
    },
  };
}
