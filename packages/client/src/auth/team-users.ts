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
  type TeamUserDto,
  teamPath,
  teamRouteTable,
  teamUsersSchema,
} from "@noname/contracts";
import { apiFetchDataParsed, apiFetchVoid } from "../lib/api";
import { requireStoreSlug } from "./org";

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

export { PERMISSIONS };

export async function fetchAuthSessionStatus(): Promise<AuthSessionStatus> {
  const storeSlug = requireStoreSlug();
  // Parsed: a session without a userId is now a contract failure, not a check after the fact.
  return apiFetchDataParsed(
    teamPath(teamRouteTable.session, { orgId: storeSlug }),
    authSessionStatusSchema,
  );
}

export async function fetchTeamUsers(): Promise<TeamUser[]> {
  const storeSlug = requireStoreSlug();
  return apiFetchDataParsed(teamPath(teamRouteTable.users, { orgId: storeSlug }), teamUsersSchema);
}

export async function inviteTeamUser(input: {
  email: string;
  givenName?: string;
  familyName?: string;
  role: StaffRole;
}): Promise<void> {
  const storeSlug = requireStoreSlug();
  await apiFetchVoid(teamPath(teamRouteTable.invite, { orgId: storeSlug }), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

export async function updateTeamUserRole(userId: string, role: StaffRole): Promise<void> {
  const storeSlug = requireStoreSlug();
  await apiFetchVoid(teamPath(teamRouteTable.updateRole, { orgId: storeSlug, userId }), {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ role }),
  });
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
