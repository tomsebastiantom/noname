import type { PermissionKey, PlatformRole, StaffRole, VerticalPermissionKey } from "@noname/auth";
import type { CursorPage, InviteWarning, TeamUserAccessEntry } from "@noname/contracts";
import type { AuthSubject } from "../../kernel/auth/ports";
import type { TenantSettingsExecutor } from "../../kernel/documents/ports/tenant-settings-store";

/**
 * The auth domain's two ports (SRV-ID-05, second half).
 *
 * **Identity** answers *who this person is and how they proved it*: ZITADEL people, invitations, sessions, MFA,
 * password reset, the login configuration and IdP/OAuth login. **Authorization** answers *what an actor may
 * do*: the Keto relation tuples, the scope catalog those tuples key on, and the permission projection a
 * session carries.
 *
 * They are two interfaces rather than one service with a wide surface because they have two audiences. A route
 * that renders a login form must not be able to grant a relation tuple; a route that grants a tuple must not be
 * able to reset a password. Splitting the factory from the barrel (the row's first half) made the *build* a
 * separate concern; this is the seam inside the build.
 *
 * They live here, not in `kernel/auth/ports.ts`, because only this domain consumes them. The kernel keeps what
 * both sides and other domains genuinely need: the `AuthorizationPort` Keto tuple adapter, the subject
 * vocabulary it speaks, and the actor-resolution guards every route imports.
 */

// ---- Identity: people, sessions, MFA, login configuration, IdP ----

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

export interface LoginFlowResult {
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

/** The admin path's settings preflight is resolved before the org lock; the slug is part of the command. */
export interface AdminPasswordResetInput extends PasswordResetRequestInput {
  slug: string;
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

/**
 * Who may fetch a tenant's avatars (RFC D11–D13, `auth.avatarVisibility`).
 *
 * `team` is the cloud default: the read route requires a signed-in member of the store. `public` serves the same route
 * without auth and with a public cache — it is a **route policy**, never a bucket/public-object change.
 */
export type AvatarVisibility = "team" | "public";

export interface AuthConfig {
  providers: string[];
  allowPassword: boolean;
  allowSignUp: boolean;
  allowPasswordReset: boolean;
  requireMfaForAdmin: boolean;
  avatarVisibility: AvatarVisibility;
  providerLabels: Record<string, string>;
  providerIcons: Record<string, string>;
}

/**
 * The pointer to one person's avatar bytes (RFC D5).
 *
 * It is metadata, not a credential: `key` is a private-bucket object key and `version` is the cache-busting suffix the
 * public URL carries. Neither is ever a signed URL; a read mints its own short-lived grant (or streams the bytes).
 */
export interface AvatarRef {
  key: string;
  version: string;
}

/**
 * The avatar pointer projection (H1): the local, indexed read model that replaced the per-request ZITADEL metadata read.
 *
 * `(orgId, userId)` is the natural key and therefore the whole identity of a pointer row: one person has one avatar per
 * tenant, a replace mutates that row, and a remove deletes it. The store holds no bytes and no policy — it answers the
 * one question the read path needs, without an IdP round-trip.
 *
 * `delete` is tenant-scoped (remove avatar, deactivation); `deleteByUser` spans tenants for a hard account deletion,
 * where the org is not part of the command's identity.
 */
export interface AvatarPointerStore {
  get(orgId: string, userId: string): Promise<AvatarRef | null>;
  /** Point the person at one object. Replaces any existing pointer atomically. */
  upsert(orgId: string, userId: string, pointer: AvatarRef): Promise<void>;
  /**
   * Insert only when the person has no row. Returns `true` when this call inserted it, `false` when a row already
   * existed. The backfill uses it so an `--apply` run cannot overwrite a pointer a concurrent upload just moved.
   */
  insertIfAbsent(orgId: string, userId: string, pointer: AvatarRef): Promise<boolean>;
  /** Remove one tenant's pointer. Idempotent: deleting a missing row is not an error. */
  delete(orgId: string, userId: string): Promise<void>;
  /** Remove a person's pointer in every tenant (hard user deletion). */
  deleteByUser(userId: string): Promise<void>;
}

/** One stored avatar's bytes, as the read route needs them. */
export interface AvatarImage {
  bytes: Buffer;
  contentType: string;
  version: string;
}

/**
 * Avatar object storage (RFC D2).
 *
 * The auth domain's own port, implemented by an R2 adapter in composition. It is deliberately not the documents domain's
 * asset port: avatars have no document row, no draft/publish state and no public-bucket promotion, and auth must not
 * import the documents service to get storage. Only private objects are reachable through it.
 *
 * `deleteAllForUser` exists because the key is per-user versioned (RFC D1 `/avatars/v1/<org>/<user>/<version>`): deleting
 * the pointer's object alone would leave replaced versions behind if a replace's cleanup ever failed, and the RFC's
 * "delete removes all versions" is a property of the storage layout, not a hope about bookkeeping.
 */
export interface AvatarStorage {
  /** Write new bytes under a fresh version. Returns the pointer; nothing public is produced here. */
  put(input: {
    orgId: string;
    userId: string;
    bytes: Buffer;
    contentType: string;
  }): Promise<AvatarRef>;
  /** The private object's bytes, or `null` when the object is gone. Other storage failures propagate. */
  get(key: string): Promise<{ bytes: Buffer; contentType: string } | null>;
  /** Delete one version. Idempotent: deleting a missing object is not an error. */
  delete(key: string): Promise<void>;
  /** Delete every version for one person (remove-avatar, and user deletion/deactivation later). */
  deleteAllForUser(orgId: string, userId: string): Promise<void>;
}

/**
 * Identity facts about a session. Deliberately *not* the answer the `/session` route returns: what the caller
 * may do (`roles`, `permissions`, `teamRole`) is projected by the authorization service, and keeping those
 * fields off this type is what stops identity from answering an authority question.
 *
 * `email` and `displayName` are identity facts, which is why they belong here and not on the authority projection.
 * `null` is a real answer (the IdP has no value and the token carried none). The avatar is deliberately **not** part of
 * this answer (H1): it is a separate resource (`GET /me/avatar`) served from the local pointer projection, so a
 * profile-photo read cannot fail or slow the session.
 */
export interface IdentitySessionStatus {
  requireMfaForAdmin: boolean;
  /** `null` is a failed factors read — unknown, not "not enrolled". */
  mfaEnrolled: boolean | null;
  userId: string;
  email: string | null;
  displayName: string | null;
  /** The tenant policy in force, so the account page can word its hint for what actually happens (L60). */
  avatarVisibility: AvatarVisibility;
}

/**
 * The verified token claims that may stand in for an identity fact the IdP did not return.
 *
 * Supplied by the caller from a *verified* payload (never from a request body or query): it is a fallback for a
 * missing IdP value, not a second source of authority.
 */
export interface SessionIdentityClaims {
  email?: string | null;
  displayName?: string | null;
}

export interface TeamUser {
  userId: string;
  email: string;
  displayName: string;
  state: string;
  role: StaffRole;
  /** `null` is unknown: the factors read failed; the drawer renders it as such and audit omits the before fact. */
  mfaEnrolled: boolean | null;
}

/**
 * The decoded page window the auth routes hand to a service.
 *
 * The HTTP layer has already decoded and verified the opaque cursor against the collection kind and
 * query fingerprint; the service only applies the exclusive keyset position over the authoritative
 * ordered set. `position` is the tuple of the last item returned on the previous page.
 */
export interface AuthPageWindow {
  limit: number;
  position: readonly string[] | null;
}

/** A collections page: the standard window plus the optional server search. */
export interface AuthCollectionPageWindow extends AuthPageWindow {
  q?: string | null;
}

/** A team roster page: the standard window plus the optional server search over email/name/role. */
export interface AuthTeamUsersPageWindow extends AuthPageWindow {
  q?: string | null;
}

export interface AuthConfigUpdate {
  providers?: string[];
  idpIds?: Record<string, string>;
  allowPassword?: boolean;
  allowSignUp?: boolean;
  allowPasswordReset?: boolean;
  requireMfaForAdmin?: boolean;
  /** Tenant-wide avatar exposure (D11). Only an `auth:manage` caller may change it; the route audits the change. */
  avatarVisibility?: AvatarVisibility;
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

/**
 * The answer to "can this account still change its own photo?".
 *
 * `resolved: false` means the IdP no longer has the user; `resolved: true, state: null` means the user exists but the
 * read did not include a state. The route distinguishes those from a real `USER_STATE_INACTIVE`: an omitted state is a
 * 503 ("could not verify"), never a misleading 403 that says the account is deactivated.
 */
export interface TeamUserState {
  resolved: boolean;
  state: string | null;
}

export interface IdentityService {
  login(input: LoginCredentials): Promise<LoginFlowResult>;
  verifyMfa(input: MfaVerifyInput): Promise<LoginResult>;
  startTotpEnrollment(input: {
    userId: string;
    userToken: string;
  }): Promise<{ uri: string; secret: string }>;
  confirmTotpEnrollment(input: MfaEnrollmentConfirmInput): Promise<void>;
  requestPasswordReset(input: PasswordResetRequestInput): Promise<void>;
  /** Resolve the admin-reset auth gate and store slug **before** taking the org lock. */
  prepareAdminPasswordReset(orgId: string): Promise<{ slug: string }>;
  /**
   * Authenticated admin-initiated reset (strict): same guard/slug/lookup/code/mail path as `requestPasswordReset`,
   * but failures throw typed instead of returning the public constant success — absent user → NotFound,
   * code-request refusal → typed ZITADEL error, mail not queued/thrown → ServiceUnavailable. Callers audit
   * success only after this resolves. The public Forgot route keeps `requestPasswordReset` (no enumeration).
   */
  requestAdminPasswordReset(input: AdminPasswordResetInput): Promise<void>;
  confirmPasswordReset(input: PasswordResetConfirmInput): Promise<void>;
  register(input: RegisterInput): Promise<{ userId: string }>;
  getConfig(orgId: string): Promise<AuthConfig>;
  updateConfig(
    orgId: string,
    patch: AuthConfigUpdate,
    onWrite?: (nextVisibility: string, executor: TenantSettingsExecutor) => Promise<void>,
  ): Promise<AuthConfig>;
  getSessionStatus(
    orgId: string,
    userId: string,
    claims?: SessionIdentityClaims,
  ): Promise<IdentitySessionStatus>;
  listTeamUsers(orgId: string): Promise<TeamUser[]>;
  /** Keyed cursor page over the staff roster, ordered by `userId ASC`. */
  listTeamUsersPage(orgId: string, page: AuthTeamUsersPageWindow): Promise<CursorPage<TeamUser>>;
  /**
   * Invitation is identity, including the staff role it writes: a ZITADEL project role is an attribute of the
   * person in the IdP, not a Keto grant. *Who may hand out which role* is the authority question, and it is
   * answered by the route's role guard before this is called.
   */
  inviteTeamUser(
    orgId: string,
    input: { email: string; givenName?: string; familyName?: string; role: string },
  ): Promise<{ userId: string; warnings?: InviteWarning[] }>;
  /**
   * Set the person's project roles: a platform role, or a role a registered vertical declared (VER-03). The authority check happens in the route's guard; this
   * port only says which key to write.
   */
  updateTeamUserRole(orgId: string, userId: string, role: string): Promise<void>;

  // ---- Lifecycle: the actions an admin performs on a person's account (L57) ----

  /** Block sign-in without deleting anything; reversible with `reactivateUser`. */
  deactivateUser(orgId: string, userId: string): Promise<void>;
  reactivateUser(orgId: string, userId: string): Promise<void>;
  /** Lift a ZITADEL `LOCKED` lockout; `SUSPENDED` is a different state with no unlock transition here. */
  unlockUser(orgId: string, userId: string): Promise<void>;
  /**
   * Revoke the staff project roles while keeping the ZITADEL account and its storefront/customer access. The
   * account survives; only the grant that made them staff is cleared.
   */
  removeStaffRole(orgId: string, userId: string): Promise<void>;
  /** Remove the TOTP factor. `removed: false` when no factor was enrolled — the asked-for end state already held. */
  resetMfa(orgId: string, userId: string): Promise<{ removed: boolean }>;
  /** Change the IdP display name (the account surface's profile edit; the IdP owns identity, not our DB). */
  updateProfile(orgId: string, userId: string, input: { displayName: string }): Promise<void>;

  // ---- Avatars: the local pointer projection + the private bytes behind it (L60/H1) ----

  /**
   * The person's staff role in this org, or `null` for someone who is not staff.
   *
   * The upload route's "staff-only" check (RFC §12 recommendation) reads this rather than a content permission: an
   * avatar is a profile capability, not a CMS write, and a customer must not reach it through `content:draft_write`.
   */
  getTeamUserRole(orgId: string, userId: string): Promise<StaffRole | null>;
  /**
   * The person's ZITADEL state in this org, or `resolved: false` when the user does not resolve. Used by the
   * self-avatar writes: a deactivated account must not be able to recreate a photo with an unexpired token.
   */
  getTeamUserState(orgId: string, userId: string): Promise<TeamUserState>;
  /** The avatar pointer from the local projection, or `null` when there is none. */
  getAvatar(orgId: string, userId: string): Promise<AvatarRef | null>;
  /** The stored bytes for the pointer, or `null` when there is no pointer or the object is gone. */
  getAvatarImage(
    orgId: string,
    userId: string,
    expectedVersion?: string,
  ): Promise<AvatarImage | null>;
  /**
   * Validate, re-encode and store a new avatar and point the local projection at it. Returns the stored pointer and
   * the pointer it replaced; the caller finalizes **after** the lock's transaction commits (mirror + delete old),
   * so a rollback never leaves the old row naming deleted bytes.
   *
   * `options.pointers` is the transaction-bound store the route passes from inside the org lock. Using it for both the
   * replace read and the upsert keeps the pointer transaction on the connection the lock already holds; without it the
   * write would borrow a second pool connection while the lock holds one (H1 round 3).
   */
  uploadAvatar(
    orgId: string,
    userId: string,
    input: { bytes: Buffer; declaredMime: string },
    options?: { pointers?: AvatarPointerStore },
  ): Promise<{ stored: AvatarRef; previous: AvatarRef | null }>;
  /**
   * Post-commit delivery work for an upload: best-effort ZITADEL metadata mirror, then delete the previous object.
   * Must be called only after the pointer transaction committed; never throws (failures are recorded).
   */
  finalizeAvatarUpload(
    orgId: string,
    userId: string,
    stored: AvatarRef,
    previous: AvatarRef | null,
  ): Promise<void>;
  /** Best-effort cleanup of a new object whose pointer transaction did not commit. Never throws. */
  discardAvatarUpload(stored: AvatarRef): Promise<void>;
  /**
   * Clear the local pointer (then best-effort ZITADEL metadata) and delete every stored version. Returns the pointer
   * that was removed (for the audit row), or `null` when there was none. Idempotent: a second delete is a no-op that
   * still sweeps any orphaned versions.
   */
  removeAvatar(orgId: string, userId: string): Promise<AvatarRef | null>;
  /** The tenant's avatar exposure policy, read fresh so a switch to `team` is not hidden by the settings cache. */
  getAvatarVisibility(orgId: string): Promise<AvatarVisibility>;
  startIdpLogin(input: OAuthStartInput): Promise<{ authorizeUrl: string }>;
  exchangeOAuthCallback(input: OAuthCallbackInput): Promise<LoginResult>;
}

// ---- Authorization: Keto scopes, relation tuples, permission projection ----

/** What the session consumer gets from the projection: the caller's roles and the flat permission list. */
export interface SessionAuthority {
  roles: PlatformRole[];
  /**
   * One flat list: the client evaluates the same projection rules the server does (`matchesPermissionRule`), so a
   * vertical key such as `commerce:orders_view` has to arrive here or the orders panel would be projected away
   * from every session (VER-03 item 7).
   */
  permissions: (PermissionKey | VerticalPermissionKey)[];
  teamRole: PlatformRole | null;
}

export interface CollectionTeamBinding {
  collection: string;
  team: string;
  editors: boolean;
  publishers: boolean;
}

export interface CollectionAgentBinding {
  collection: string;
  agent: string;
}

export interface TeamMemberEntry {
  userId: string;
  editors: boolean;
  publishers: boolean;
}

/**
 * The scope catalog and the tuples that grant on it.
 *
 * Collections and teams are part of authorization rather than content: they exist to be the object a tuple
 * binds to. Creating one is a catalog write plus (for a nested folder) a `parents` tuple, which is why both
 * live behind this port instead of one half behind identity.
 */
export interface AuthorizationService {
  // Collections: the namespace tuples bind to.
  listCollections(
    orgId: string,
  ): Promise<{ id: string; slug: string; label: string; parentId: string | null }[]>;
  /** Keyed cursor page over collections, ordered by `slug ASC, id ASC`. */
  listCollectionsPage(
    orgId: string,
    page: AuthCollectionPageWindow,
  ): Promise<CursorPage<{ id: string; slug: string; label: string; parentId: string | null }>>;
  createCollection(
    orgId: string,
    slug: string,
    label: string,
    parentId?: string | null,
  ): Promise<void>;
  deleteCollection(orgId: string, slug: string): Promise<void>;

  // Teams: the group subject tuples bind to, and the slot rules that decide who may hold a slot.
  listTeams(orgId: string): Promise<{ slug: string; label: string }[]>;
  /** Keyed cursor page over teams, ordered by `slug ASC`. */
  listTeamsPage(
    orgId: string,
    page: AuthPageWindow,
  ): Promise<CursorPage<{ slug: string; label: string }>>;
  createTeam(orgId: string, slug: string, label: string): Promise<void>;
  deleteTeam(orgId: string, slug: string): Promise<void>;
  grantTeamEditor(orgId: string, team: string, userId: string): Promise<void>;
  revokeTeamEditor(orgId: string, team: string, userId: string): Promise<void>;
  grantTeamPublisher(orgId: string, team: string, userId: string): Promise<void>;
  revokeTeamPublisher(orgId: string, team: string, userId: string): Promise<void>;
  listTeamMembers(orgId: string, team: string): Promise<TeamMemberEntry[]>;
  /** Keyed cursor page over one team's members, ordered by `userId ASC`. */
  listTeamMembersPage(
    orgId: string,
    team: string,
    page: AuthPageWindow,
  ): Promise<CursorPage<TeamMemberEntry>>;

  // Bindings: Collection → Team / Collection → Agent subject sets.
  listCollectionTeamBindings(orgId: string): Promise<CollectionTeamBinding[]>;
  /** Keyed cursor page over collection → team bindings, ordered by `(collection, team)`. */
  listCollectionTeamBindingsPage(
    orgId: string,
    page: AuthPageWindow,
  ): Promise<CursorPage<CollectionTeamBinding>>;
  listCollectionAgentBindings(orgId: string): Promise<CollectionAgentBinding[]>;
  /** Keyed cursor page over collection → agent bindings, ordered by `(collection, agent)`. */
  listCollectionAgentBindingsPage(
    orgId: string,
    page: AuthPageWindow,
  ): Promise<CursorPage<CollectionAgentBinding>>;
  unbindCollectionAgentEditors(orgId: string, collection: string, agentSlug: string): Promise<void>;
  bindCollectionTeamEditors(orgId: string, collection: string, team: string): Promise<void>;
  bindCollectionTeamPublishers(orgId: string, collection: string, team: string): Promise<void>;
  unbindCollectionTeamEditors(orgId: string, collection: string, team: string): Promise<void>;
  unbindCollectionTeamPublishers(orgId: string, collection: string, team: string): Promise<void>;

  // Direct document grants, beside the collection inheritance the tuples express.
  listDocumentEditors(orgId: string, documentId: string): Promise<AuthSubject[]>;
  /** Keyed cursor page over one document's direct editors, ordered by `id ASC`. */
  listDocumentEditorsPage(
    orgId: string,
    documentId: string,
    page: AuthPageWindow,
  ): Promise<CursorPage<AuthSubject>>;
  grantDocumentEditor(orgId: string, documentId: string, userId: string): Promise<void>;
  revokeDocumentEditor(orgId: string, documentId: string, userId: string): Promise<void>;
  listDocumentPublishers(orgId: string, documentId: string): Promise<AuthSubject[]>;
  /** Keyed cursor page over one document's direct publishers, ordered by `id ASC`. */
  listDocumentPublishersPage(
    orgId: string,
    documentId: string,
    page: AuthPageWindow,
  ): Promise<CursorPage<AuthSubject>>;
  grantDocumentPublisher(orgId: string, documentId: string, userId: string): Promise<void>;
  revokeDocumentPublisher(orgId: string, documentId: string, userId: string): Promise<void>;

  /**
   * One page of a person's read-only content access: teams first, then the collections those teams
   * can edit, then documents granted directly to the person. This is a summary affordance, never an
   * authority check.
   */
  listUserAccessPage(
    orgId: string,
    userId: string,
    page: AuthPageWindow,
  ): Promise<CursorPage<TeamUserAccessEntry>>;

  /**
   * Project the caller's authority from a verified token: roles, the flat permission list and the primary team
   * role. It lives here, not in the route, because projecting permissions *is* the authorization decision the
   * client mirrors — and not on identity, because identity must not answer what the caller may do.
   */
  projectSessionAuthority(input: {
    userToken: string;
    payload: Record<string, unknown>;
    /** The org the request is acting for; role grants for another org are filtered out (D-005). */
    orgId: string;
  }): Promise<SessionAuthority>;
}
