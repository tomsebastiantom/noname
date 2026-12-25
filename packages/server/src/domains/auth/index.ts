// One middleware surface (check:surface): re-export the guards/deny/platform entry point, not the deep modules.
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
  AuthorizationService,
  IdentityService,
  LoginCredentials,
  LoginResult,
} from "./ports";
export { createAuthProviderPublishHandler } from "./providers/publish";
export type {
  SetPasswordLinkIssuer,
  SetPasswordLinks,
  SetPasswordMailFlow,
  SetPasswordMailPort,
} from "./set-password-link";
export { SET_PASSWORD_INVITE_REDIRECT } from "./set-password-policy";
