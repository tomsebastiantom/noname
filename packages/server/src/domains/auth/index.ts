export { denyUnless } from "../../kernel/auth/http/deny-unless";
export {
  authSubjectFromActor,
  requireActorPermission,
  requireAuthenticatedActor,
  requireAuthenticatedUser,
  requireHumanPermission,
  requirePermission,
} from "../../kernel/auth/http/guards";
export {
  type PlatformOperator,
  requirePlatformOperator,
} from "../../kernel/auth/http/platform-guard";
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
