import {
  canDraftFromPermissions,
  hasPermission,
  PERMISSIONS,
  type PermissionKey,
  STAFF_ROLES,
  type StaffRole,
} from "@noname/auth";
import {
  type AuthSessionStatusDto,
  authSessionStatusSchema,
  type CursorPage,
  type InviteTeamUserResponse,
  inviteTeamUserResponseSchema,
  scopePath,
  scopeRouteTable,
  type TeamUserAccessEntry,
  type TeamUserDto,
  teamPath,
  teamRouteTable,
  teamUserAccessPageSchema,
  teamUsersPageSchema,
} from "@noname/contracts";
import { apiFetchDataParsed, apiFetchVoid } from "../lib/api";
import { buildPageUrl } from "../lib/pagination";
import type { AuthPageOptions } from "./document-scope";
import { requireStoreSlug } from "./org";
import { recordSessionIdentity } from "./session";

/** Roster pages also accept a bounded server search over email, display name and role. */
export interface AuthTeamUsersPageOptions extends AuthPageOptions {
  q?: string;
}

export type { TeamUserAccessEntry } from "@noname/contracts";
export type { StaffRole };

export const STAFF_ROLE_OPTIONS = STAFF_ROLES;

export type TeamUser = TeamUserDto;

export type AuthSessionStatus = AuthSessionStatusDto;

export function sessionHasPermission(
  session: AuthSessionStatus | null | undefined,
  permission: PermissionKey,
): boolean {
  const perms = session?.permissions ?? [];
  return hasPermission(perms as PermissionKey[], permission);
}

/** Draft access for visual editor (?edit=true). */
export function sessionCanDraft(session: AuthSessionStatus | null | undefined): boolean {
  return canDraftFromPermissions(session?.permissions ?? []);
}

/**
 * The collection catalogue is readable by Access managers or store admins. A document editor
 * without either permission keeps its current folder but must not request the catalogue (D-046).
 */
export function sessionCanBrowseFolders(session: AuthSessionStatus | null | undefined): boolean {
  return (
    sessionHasPermission(session, PERMISSIONS.SCOPE_MANAGE) ||
    sessionHasPermission(session, PERMISSIONS.AUTH_MANAGE)
  );
}

export { PERMISSIONS };

export async function fetchAuthSessionStatus(): Promise<AuthSessionStatus> {
  const storeSlug = requireStoreSlug();
  // Parsed: a session without a userId is now a contract failure, not a check after the fact.
  const session = await apiFetchDataParsed(
    teamPath(teamRouteTable.session, { orgId: storeSlug }),
    authSessionStatusSchema,
  );
  recordSessionIdentity({
    userId: session.userId,
    email: session.email,
    displayName: session.displayName,
  });
  return session;
}

function pageRequest(options: AuthPageOptions) {
  return {
    ...(options.limit !== undefined ? { limit: options.limit } : {}),
    ...(options.cursor !== undefined ? { cursor: options.cursor } : {}),
  };
}

function pageInit(options: AuthPageOptions): RequestInit {
  return options.signal ? { signal: options.signal } : {};
}

export async function fetchTeamUsers(
  options: AuthTeamUsersPageOptions = {},
): Promise<CursorPage<TeamUser>> {
  const storeSlug = requireStoreSlug();
  return apiFetchDataParsed(
    buildPageUrl(teamPath(teamRouteTable.users, { orgId: storeSlug }), pageRequest(options), {
      q: options.q?.trim() || undefined,
    }),
    teamUsersPageSchema,
    pageInit(options),
  );
}

export async function inviteTeamUser(input: {
  email: string;
  givenName?: string;
  familyName?: string;
  role: StaffRole;
}): Promise<InviteTeamUserResponse> {
  const storeSlug = requireStoreSlug();
  return apiFetchDataParsed(
    teamPath(teamRouteTable.invite, { orgId: storeSlug }),
    inviteTeamUserResponseSchema,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    },
  );
}

export async function updateTeamUserRole(userId: string, role: StaffRole): Promise<void> {
  const storeSlug = requireStoreSlug();
  await apiFetchVoid(teamPath(teamRouteTable.updateRole, { orgId: storeSlug, userId }), {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ role }),
  });
}

/**
 * The L57 lifecycle calls (L59) — one function per `teamRouteTable` descriptor, so no screen hand-builds a URL.
 *
 * Each throws the server's own refusal message (409 "already deactivated", 400 last-admin/cap) through `apiFetch`;
 * the drawer shows it verbatim rather than translating it into a role label.
 */
function lifecyclePath(
  route: Parameters<typeof teamPath>[0],
  userId: string,
  method: "POST" | "DELETE",
): Promise<void> {
  return apiFetchVoid(teamPath(route, { orgId: requireStoreSlug(), userId }), { method });
}

export function deactivateTeamUser(userId: string): Promise<void> {
  return lifecyclePath(teamRouteTable.deactivate, userId, "POST");
}

export function reactivateTeamUser(userId: string): Promise<void> {
  return lifecyclePath(teamRouteTable.reactivate, userId, "POST");
}

export function unlockTeamUser(userId: string): Promise<void> {
  return lifecyclePath(teamRouteTable.unlock, userId, "POST");
}

export function removeTeamUserFromStore(userId: string): Promise<void> {
  return lifecyclePath(teamRouteTable.removeRole, userId, "DELETE");
}

export function sendTeamUserPasswordReset(userId: string): Promise<void> {
  return lifecyclePath(teamRouteTable.passwordReset, userId, "POST");
}

export function updateTeamUserProfile(userId: string, displayName: string): Promise<void> {
  return apiFetchVoid(
    teamPath(teamRouteTable.updateProfile, { orgId: requireStoreSlug(), userId }),
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ displayName }),
    },
  );
}

export async function resetTeamUserMfa(userId: string): Promise<{ removed: boolean }> {
  const result = await apiFetchDataParsed(
    teamPath(teamRouteTable.resetMfa, { orgId: requireStoreSlug(), userId }),
    teamRouteTable.resetMfa.response,
    { method: "POST" },
  );
  return { removed: result.removed };
}

/**
 * The caller's own display-name edit (L59). No user id crosses the wire: the server derives the target from the
 * verified session, so this call cannot rename anyone else even if a caller changes the URL.
 */
export async function updateOwnProfile(displayName: string): Promise<void> {
  await apiFetchVoid(teamPath(teamRouteTable.updateOwnProfile, { orgId: requireStoreSlug() }), {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ displayName }),
  });
}

/**
 * The caller's own avatar pointer (H1), the account page's one media read.
 *
 * `/session` no longer carries avatar fields: a signed-in surface fetches this resource instead, so a profile-photo read
 * does not fail or slow every session. `{ avatarUrl: null, version: null }` means "no avatar — render initials".
 */
/** A person's read-only content access for the drawer: team memberships and the folders those teams edit. */
export function fetchTeamUserAccess(
  userId: string,
  options: AuthPageOptions = {},
): Promise<CursorPage<TeamUserAccessEntry>> {
  return apiFetchDataParsed(
    buildPageUrl(
      scopePath(scopeRouteTable.userAccess, { orgId: requireStoreSlug(), userId }),
      pageRequest(options),
    ),
    teamUserAccessPageSchema,
    pageInit(options),
  );
}

export async function fetchOwnAvatar(): Promise<{
  avatarUrl: string | null;
  version: string | null;
}> {
  const storeSlug = requireStoreSlug();
  return apiFetchDataParsed(
    teamPath(teamRouteTable.getOwnAvatar, { orgId: storeSlug }),
    teamRouteTable.getOwnAvatar.response,
  );
}

/**
 * Upload or replace the caller's own avatar (L60, RFC section 5).
 *
 * Multipart, self-only: there is no user id in the URL, so the server's target is the verified session. The response is
 * the stable route (`/api/auth/<store>/users/<id>/avatar?v=<version>`) and its version, never a storage URL. The account
 * page fetches that route with the session header and renders the bytes (see `AccountAvatar`), because an `<img src>` on
 * a real domain cannot carry the Authorization header.
 */
export async function uploadOwnAvatar(file: File): Promise<{ avatarUrl: string; version: string }> {
  const storeSlug = requireStoreSlug();
  const body = new FormData();
  body.append("file", file);
  return apiFetchDataParsed(
    teamPath(teamRouteTable.uploadAvatar, { orgId: storeSlug }),
    teamRouteTable.uploadAvatar.response,
    { method: "POST", body },
  );
}

/** Remove the caller's avatar and every stored version (L60). The server answers 204. */
export async function removeOwnAvatar(): Promise<void> {
  await apiFetchVoid(teamPath(teamRouteTable.removeAvatar, { orgId: requireStoreSlug() }), {
    method: "DELETE",
  });
}

/** The ZITADEL state of a user who may sign in (mirrors the server's decision; invites do not count). */
export const USER_STATE_ACTIVE = "USER_STATE_ACTIVE";

export function isActiveTeamAdmin(user: Pick<TeamUser, "role" | "state">): boolean {
  return user.role === "admin" && user.state === USER_STATE_ACTIVE;
}

/** Count people, not rows: the server de-duplicates by user id for the same reason. */
export function activeAdminCount(
  users: readonly Pick<TeamUser, "userId" | "role" | "state">[],
): number {
  return new Set(users.filter(isActiveTeamAdmin).map((user) => user.userId)).size;
}

/** A write the drawer offers; the server additionally decides whether it may run. */
export type TeamMemberWriteAction =
  | "change_role"
  | "deactivate"
  | "reactivate"
  | "unlock"
  | "remove_role"
  | "reset_mfa"
  | "password_reset"
  | "profile";

/**
 * Why a lifecycle control is disabled.
 *
 * A **code**, not copy: the drawer renders the spec's `lastAdminReason`/`protectedAdminReason`, so the sentence is
 * changeable/translatable without touching logic (the props contract's "no user-visible string literals in
 * components").
 */
export type TeamMemberWriteRefusal = "last_admin" | "protected_admin";

/**
 * The refusal code, or null when the control may be offered.
 *
 * This is an **affordance**, not an authority: the server re-checks the same rules (access-manager cap, last-admin
 * 1→0) inside the org lock and refuses there. The client copy exists so an operator sees the reason on the control
 * instead of a failed round-trip. The rules mirror `scope/role-assignment.ts` and `scope/last-admin.ts`.
 */
export function teamMemberWriteRefusal(input: {
  actor: AuthSessionStatus | null;
  /** Only a complete roster can answer the last-admin question; null means the server decides. */
  users: readonly TeamUser[] | null;
  target: TeamUser;
  action: TeamMemberWriteAction;
  nextRole?: StaffRole;
}): TeamMemberWriteRefusal | null {
  const { actor, users, target, action, nextRole } = input;
  if (!actor) return null;

  // The access-manager cap: only `auth:manage` may act on a store admin.
  if (target.role === "admin" && !sessionHasPermission(actor, PERMISSIONS.AUTH_MANAGE)) {
    return "protected_admin";
  }

  const removesAdmin =
    action === "deactivate" ||
    action === "remove_role" ||
    (action === "change_role" && nextRole !== "admin");
  if (!removesAdmin || !isActiveTeamAdmin(target)) return null;
  if (!users) return null;

  const otherActiveAdmins = activeAdminCount(
    users.filter((entry) => entry.userId !== target.userId),
  );
  return otherActiveAdmins <= 0 ? "last_admin" : null;
}

export function assignableStaffRoles(session: AuthSessionStatus | null | undefined): StaffRole[] {
  if (sessionHasPermission(session, PERMISSIONS.AUTH_MANAGE)) {
    return STAFF_ROLE_OPTIONS;
  }
  if (sessionHasPermission(session, PERMISSIONS.SCOPE_MANAGE)) {
    return STAFF_ROLE_OPTIONS.filter((role) => role !== "admin");
  }
  return [];
}
