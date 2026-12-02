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
  AuthService,
  AuthSubject,
  LoginCredentials,
  LoginResult,
  RelationTuple,
  ResourcePermission,
} from "../../kernel/auth/ports";
export { createTupleWriter } from "./adapters/create-authorization";
export {
  denyUnlessCollectionAccess,
  denyUnlessDocumentAccess,
} from "./http/deny-unless-document-access";
export { createAuthProviderPublishHandler } from "./providers/publish";
