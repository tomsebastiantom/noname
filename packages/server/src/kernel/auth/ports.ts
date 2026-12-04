// ---- Authentication: login, MFA, OAuth, org and staff admin ----

export interface LoginCredentials {
  orgId: string;
  email: string;
  password: string;
  clientId: string;
  redirectUri: string;
  codeVerifier: string;
}

export interface LoginResult {
  accessToken: string;
  expiresIn: number;
  /** Human identity from the ID token — for collab presence labels (access tokens carry no claims). */
  email: string | null;
  displayName: string | null;
}

export interface LoginResponse {
  accessToken?: string;
  expiresIn?: number;
  mfaRequired?: boolean;
  sessionId?: string;
  sessionToken?: string;
  authRequestId?: string;
  /** Identity claims from the ID token — used for collab presence labels. */
  email?: string | null;
  displayName?: string | null;
}

export interface PasswordResetRequestInput {
  orgId: string;
  email: string;
}

export interface PasswordResetConfirmInput {
  orgId: string;
  userId: string;
  verificationCode: string;
  newPassword: string;
}

export interface RegisterInput {
  orgId: string;
  email: string;
  password: string;
  givenName?: string;
  familyName?: string;
}

export interface MfaVerifyInput {
  orgId: string;
  sessionId: string;
  sessionToken: string;
  authRequestId: string;
  totpCode: string;
  clientId: string;
  redirectUri: string;
  codeVerifier: string;
}

export interface MfaEnrollmentConfirmInput {
  orgId: string;
  userId: string;
  userToken: string;
  code: string;
}

export interface OAuthStartInput {
  orgId: string;
  provider: string;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
}

export interface OAuthCallbackInput {
  clientId: string;
  redirectUri: string;
  code: string;
  codeVerifier: string;
}

export interface AuthConfig {
  providers: string[];
  allowPassword: boolean;
  allowSignUp: boolean;
  allowPasswordReset: boolean;
  requireMfaForAdmin: boolean;
  providerLabels: Record<string, string>;
  providerIcons: Record<string, string>;
}

export interface AuthSessionStatus {
  requireMfaForAdmin: boolean;
  mfaEnrolled: boolean;
  userId: string;
  roles?: string[];
  permissions?: string[];
  teamRole?: "admin" | "editor" | null;
}

import type { StaffRole } from "@noname/auth";

export type { StaffRole };
export interface TeamUser {
  userId: string;
  email: string;
  displayName: string;
  state: string;
  role: StaffRole;
  mfaEnrolled: boolean;
}

export interface AuthConfigUpdate {
  providers?: string[];
  idpIds?: Record<string, string>;
  allowPassword?: boolean;
  allowSignUp?: boolean;
  allowPasswordReset?: boolean;
  requireMfaForAdmin?: boolean;
  googleOAuth?: {
    clientId: string;
    clientSecret: string;
  };
  githubOAuth?: {
    clientId: string;
    clientSecret: string;
  };
  appleOAuth?: {
    clientId: string;
    teamId: string;
    keyId: string;
    privateKey: string;
  };
}

export interface AuthService {
  login(input: LoginCredentials): Promise<LoginResponse>;
  verifyMfa(input: MfaVerifyInput): Promise<LoginResult>;
  startTotpEnrollment(input: {
    userId: string;
    userToken: string;
  }): Promise<{ uri: string; secret: string }>;
  confirmTotpEnrollment(input: MfaEnrollmentConfirmInput): Promise<void>;
  requestPasswordReset(input: PasswordResetRequestInput): Promise<void>;
  confirmPasswordReset(input: PasswordResetConfirmInput): Promise<void>;
  register(input: RegisterInput): Promise<{ userId: string }>;
  getConfig(orgId: string): Promise<AuthConfig>;
  updateConfig(orgId: string, patch: AuthConfigUpdate): Promise<AuthConfig>;
  getSessionStatus(orgId: string, userId: string): Promise<AuthSessionStatus>;
  listTeamUsers(orgId: string): Promise<TeamUser[]>;
  inviteTeamUser(
    orgId: string,
    input: { email: string; givenName?: string; familyName?: string; role: string },
  ): Promise<{ userId: string }>;
  /**
   * Set the person's project roles: a platform role, or a role a registered vertical declared (VER-03). The authority check happens in the route's guard; this
   * port only says which key to write.
   */
  updateTeamUserRole(orgId: string, userId: string, role: string): Promise<void>;
  startIdpLogin(input: OAuthStartInput): Promise<{ authorizeUrl: string }>;
  exchangeOAuthCallback(input: OAuthCallbackInput): Promise<LoginResult>;
}

// ---- Authorization: Keto vocabulary and the relation-tuple port ----
export type AuthSubjectType = "User" | "Agent";

/** Keto subject namespaces for relation tuples. */
export type TupleSubjectType = AuthSubjectType | "Team" | "Collection";

export type AuthNamespace = "Document" | "Team" | "Tag" | "Collection" | "Store" | "Agent";

export type ResourcePermission = "view" | "edit" | "publish";

export interface AuthSubject {
  type: AuthSubjectType;
  id: string;
}

export interface AuthorizationCheckInput {
  subject: AuthSubject;
  permission: ResourcePermission;
  namespace: AuthNamespace;
  objectId: string;
}

export interface TupleSubject {
  type: TupleSubjectType;
  id: string;
  /** Team subject_set relation when binding Collection → Team (e.g. editors, publishers). */
  relation?: string;
}

export interface RelationTuple {
  namespace: AuthNamespace;
  objectId: string;
  relation: string;
  subject: TupleSubject;
}

export interface RelationTupleFilter {
  namespace: AuthNamespace;
  objectId?: string;
  relation?: string;
  subjectSet?: { namespace: TupleSubjectType; object: string; relation: string };
}

export interface AuthorizationPort {
  check(input: AuthorizationCheckInput): Promise<boolean>;
  grant(tuple: RelationTuple): Promise<void>;
  revoke(tuple: RelationTuple): Promise<void>;
  /** Direct User subjects on namespace#editors (excludes subject_set). */
  listDirectUserEditors(namespace: AuthNamespace, objectId: string): Promise<AuthSubject[]>;
  /** Direct User subjects on namespace#publishers (excludes subject_set). */
  listDirectUserPublishers(namespace: AuthNamespace, objectId: string): Promise<AuthSubject[]>;
  listRelationTuples(filter: RelationTupleFilter): Promise<RelationTuple[]>;
}
