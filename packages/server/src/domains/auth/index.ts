// One middleware surface (check:surface): re-export the guards/deny/platform entry point, not the deep modules.
export {
  authSubjectFromActor,
  denyUnless,
  type PlatformOperator,
  requireActorPermission,
  requireAuthenticatedActor,
  requireAuthenticatedUser,
  requireHumanPermission,
  requirePermission,
  requirePlatformOperator,
} from "./http/middleware";
export type {
  AuthNamespace,
  AuthorizationPort,
  AuthSubject,
  RelationTuple,
  ResourcePermission,
} from "../../kernel/auth/ports";
export {
  denyUnlessCollectionAccess,
  denyUnlessDocumentAccess,
} from "./http/deny-unless-document-access";
export type {
  AuthorizationService,
  IdentityService,
  LoginCredentials,
  LoginResult,
} from "./ports";
export { createAuthProviderPublishHandler } from "./providers/publish";
