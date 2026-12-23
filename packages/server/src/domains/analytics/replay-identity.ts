/**
 * Analytics' historical names for the shared identity resolver. The implementation lives in
 * `kernel/auth/user-identity.ts` so the agent registry uses the same cache and single-flight read.
 */
export type {
  UserDirectory as ReplayUserDirectory,
  UserIdentity as ReplayUserIdentity,
  UserIdentityResolver as ReplayIdentityResolver,
} from "../../kernel/auth/user-identity";
export {
  createUserIdentityResolver as createReplayIdentityResolver,
  resetUserIdentityCacheForTests as resetReplayIdentityCacheForTests,
} from "../../kernel/auth/user-identity";
