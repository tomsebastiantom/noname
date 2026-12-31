export {
  type ActorType,
  AGENT_ALLOWED_PERMISSIONS,
  type AgentActor,
  type AuthActor,
  actorHasPermission,
  type HumanActor,
  intersectAgentPermissions,
  type ServiceActor,
} from "./actors";
export {
  ACTION_PERMISSIONS,
  ADMIN_ROUTE_PERMISSIONS,
  assertCapabilityPermissionReferences,
  COMPONENT_PERMISSIONS,
  matchesPermissionRule,
  type PermissionRule,
  STAFF_PERMISSION_ANY,
  verticalPermissionReferences,
} from "./capabilities";
export {
  catalogPackSignatureInput,
  type PackVerification,
  type SignedPack,
  verifyCatalogPack,
} from "./catalog-pack";
export {
  HMAC_HEADER,
  HMAC_IDENTITY_MAX_SKEW_SECONDS,
  HMAC_ISSUED_AT_HEADER,
  type HmacIdentity,
  type HmacVerification,
  hmacIdentityPayload,
  signHmacIdentity,
  verifyHmacIdentity,
} from "./edge/hmac-identity";
export {
  assertionClaimsExpiry,
  EDGE_ASSERTION_ALG,
  EDGE_ASSERTION_HEADER,
  EDGE_ASSERTION_VERSION,
  type EdgeAssertionClaims,
  type EdgeAssertionFailure,
  type EdgeAssertionVerification,
  edgeAssertionJwk,
  importEdgePrivateKey,
  importEdgePublicKey,
  importEdgePublicKeyJwk,
  signEdgeAssertion,
  verifyEdgeAssertion,
} from "./edge-assertion";
export { EDIT_MODE_FORBIDDEN_ERROR, isEditModeUrl } from "./edit-mode";
export { accessTokenFromRequest } from "./http/request-token";
export { orgIdFromTokenPayload } from "./jwt/claims";
export { decodeAccessTokenPayload, userIdFromAccessToken } from "./jwt/decode";
export {
  allowProjectIdFallbackFromEnv,
  type RoleClaimOptions,
  type RoleLookupOptions,
  roleGrantsFromClaim,
  roleGrantsFromTokenPayload,
  roleKeysFromTokenPayload,
  roleKeysGrantedInOrg,
  rolesFromTokenPayload,
  tokenCarriesAnyProjectRoleClaim,
  tokenCarriesProjectRoleClaim,
  type ZitadelRoleGrant,
  zitadelProjectRolesClaimKey,
} from "./jwt/roles";
export {
  type AccessTokenHeader,
  type JwkResolver,
  type VerifyAccessTokenOptions,
  verifyAccessToken,
} from "./jwt/verify";
export {
  type AuthContextOptions,
  type EdgeIdentityOptions,
  permissionsFromJwt,
  resolveAuthContextFromVerifiedPayload,
  resolveIdentityFromTokenPayload,
  resolveRolesFromTokenPayload,
  rolesFromJwt,
  staffUiRoleFromJwt,
  /** @deprecated use staffUiRoleFromJwt */
  teamRoleFromJwt,
  verticalPermissionsFromJwt,
  verticalRoleKeysFromJwt,
} from "./oidc/resolve-auth-context";
export { fetchUserinfo, roleGrantsFromUserinfo, rolesFromUserinfo } from "./oidc/userinfo";
export {
  canDraft,
  canDraftFromPermissions,
  expandPermissions,
  expandPermissionsFromKeys,
  hasPermission,
  isPermissionKey,
  isPlatformRole,
  isStaffRole,
  PERMISSIONS,
  type PermissionKey,
  PLATFORM_ONLY_PERMISSIONS,
  PLATFORM_ROLES,
  type PlatformRole,
  permissionsForServiceRoles,
  primaryRoleFromKeys,
  primaryTeamRole,
  ROLE_PERMISSIONS,
  SERVICE_ROLE_PERMISSIONS,
  STAFF_ROLES,
  type StaffRole,
} from "./permissions";
export {
  ACCESS_MANAGER_ASSIGNABLE_ROLES,
  type AccessManagerAssignableRole,
  canAssignRole,
  isAccessManagerAssignableRole,
} from "./role-assignment";
export { canJoinTeamEditorSlot, canJoinTeamPublisherSlot } from "./team-slot-validation";
export {
  buildSessionClearCookieHeaders,
  buildSessionSetCookieHeaders,
  decryptSessionCookie,
  encodeSessionCookieChunks,
  encryptSessionCookieData,
  hasSessionCookie,
  isValidSessionCookieData,
  MAX_SESSION_COOKIE_CHUNKS,
  normalizeSessionHost,
  parseSessionCookieKeys,
  readCsrfCookie,
  readSessionCookieHeader,
  SESSION_COOKIE_NAME,
  SESSION_COOKIE_SURFACE,
  SESSION_COOKIE_VERSION,
  SESSION_CSRF_COOKIE_NAME,
  type SessionCookieContext,
  type SessionCookieRead,
  type SessionDecodeFailure,
  type SessionDecodeResult,
  type SessionKey,
  type SessionKeyring,
  type SessionCookieData,
  sessionCookieMaxAgeSeconds,
} from "./session/cookie-codec";
export {
  DEFAULT_SESSION_ABSOLUTE_SECONDS,
  DEFAULT_SESSION_IDLE_SECONDS,
  DEFAULT_SESSION_REFRESH_LEEWAY_SECONDS,
  DEFAULT_SESSION_TOUCH_INTERVAL_SECONDS,
  parsePositiveIntEnv,
  sessionAccessExpiresAt,
  sessionDeadlines,
  sessionDeadlineOf,
  sessionNeedsRefresh,
  sessionNeedsTouch,
  touchSession,
} from "./session/policy";
export { randomSessionToken } from "./session/random";
export {
  FIRST_ADMIN_ROLE_KEYS,
  PLATFORM_ONLY_PROJECT_ROLE_KEYS,
  TENANT_SERVICE_ROLE_KEYS,
  type TenantProjectRoleSpec,
  tenantProjectRoleKeys,
  tenantProjectRoleSpec,
} from "./tenant-roles";
export {
  isKnownPermission,
  isVerticalRole,
  type PermissionName,
  registeredVerticalRolePermissions,
  registerVerticalManifest,
  type VerticalManifest,
  VerticalManifestError,
  type VerticalManifestRule,
  type VerticalPermission,
  type VerticalPermissionKey,
  verticalPermissionOwner,
  verticalPermissionsForRoleKeys,
  verticalRoleOwner,
} from "./vertical-permissions";
export { type WriteAudit, withWriteAudit, writeAuditFromActor } from "./write-audit";
