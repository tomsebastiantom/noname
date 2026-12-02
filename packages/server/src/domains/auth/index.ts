export { createTupleWriter } from "./adapters/create-authorization";
export { denyUnless } from "./http/deny-unless";
export {
  denyUnlessCollectionAccess,
  denyUnlessDocumentAccess,
} from "./http/deny-unless-document-access";
export {
  authSubjectFromActor,
  requireActorPermission,
  requireAuthenticatedActor,
  requireAuthenticatedUser,
  requireHumanPermission,
  requirePermission,
} from "./http/guards";
export { type PlatformOperator, requirePlatformOperator } from "./http/platform-guard";
export type {
  AuthNamespace,
  AuthorizationPort,
  AuthService,
  AuthSubject,
  LoginCredentials,
  LoginResult,
  RelationTuple,
  ResourcePermission,
} from "./ports";
export { createAuthProviderPublishHandler } from "./providers/publish";
