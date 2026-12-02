/**
 * Single entry point for auth's HTTP middleware: guards, deny-unless helpers, the platform-operator
 * guard, the access-token source, token verification and edge-assertion identity.
 *
 * The exports are enumerated rather than `export *` so the surface is intentional: a new export in
 * one of the modules does not become public API by accident. Callers import from here; tests keep
 * mocking the specific module, and the re-export preserves interception.
 */

export { denyUnless } from "../../../kernel/auth/http/deny-unless";
export {
  authSubjectFromActor,
  grantProjectIdForOrg,
  isStoreAdmin,
  requireActorPermission,
  requireAuthenticatedActor,
  requireAuthenticatedUser,
  requireHumanPermission,
  requirePermission,
} from "../../../kernel/auth/http/guards";
export {
  type PlatformOperator,
  requirePlatformOperator,
} from "../../../kernel/auth/http/platform-guard";
export { bearerToken, resolveAccessToken } from "../../../kernel/auth/http/token-source";
export { verifiedTokenPayload, verifiedUserId } from "../../../kernel/auth/http/verified-token";
export {
  ASSERTED_IDENTITY_KEY,
  type AssertionCheck,
  EDGE_ASSERTION_HEADER,
  type EdgeAssertionConfig,
  edgeAssertionConfigFromEnv,
  resetAssertionKeyCache,
  verifyAssertionHeader,
  warmEdgeAssertionKeys,
} from "../../../platform/edge-assertion";
export {
  denyUnlessCollectionAccess,
  denyUnlessDocumentAccess,
} from "./deny-unless-document-access";
export { getAssertedIdentity } from "./edge-assertion";
