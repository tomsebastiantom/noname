import {
  createUserIdentityResolver,
  type UserDirectory,
  type UserIdentityResolver,
} from "../user-identity";
import { findZitadelUserById, findZitadelUserIdByEmail } from "./users";

/** The kernel ZITADEL user reads behind the shared identity cache (analytics replay and the agent registry). */
export function createZitadelUserDirectory(): UserDirectory {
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

/** One construction site for the cached resolver every server surface shares. */
export function createZitadelIdentityResolver(): UserIdentityResolver {
  return createUserIdentityResolver(createZitadelUserDirectory());
}
