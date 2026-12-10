import { setSessionIdentity } from "../../auth/session";
import {
  deactivateTeamUser,
  fetchTeamUsers,
  inviteTeamUser,
  reactivateTeamUser,
  removeTeamUserFromStore,
  resetTeamUserMfa,
  type StaffRole,
  sendTeamUserPasswordReset,
  updateOwnProfile,
  updateTeamUserProfile,
  updateTeamUserRole,
} from "../../auth/team-users";
import { ADMIN_STATE } from "../admin-state";
import type { CatalogActionHandler } from "./types";

async function refreshTeamUsers(setState: (path: string, value: unknown) => void): Promise<void> {
  const users = await fetchTeamUsers();
  setState(ADMIN_STATE.team.users, users);
}

export const teamActions = {
  listTeamUsers: (async (_params, setState) => {
    setState(ADMIN_STATE.team.loading, true);
    setState(ADMIN_STATE.team.error, null);
    try {
      await refreshTeamUsers(setState);
    } catch (err) {
      setState(ADMIN_STATE.team.error, err instanceof Error ? err.message : String(err));
    } finally {
      setState(ADMIN_STATE.team.loading, false);
    }
  }) satisfies CatalogActionHandler,

  inviteTeamUser: (async (params, setState) => {
    const { email, givenName, familyName, role } = params as {
      email: string;
      givenName?: string;
      familyName?: string;
      role: StaffRole;
    };
    await inviteTeamUser({ email, givenName, familyName, role });
    await refreshTeamUsers(setState);
  }) satisfies CatalogActionHandler,

  updateTeamUserRole: (async (params, setState) => {
    const { userId, role } = params as { userId: string; role: StaffRole };
    await updateTeamUserRole(userId, role);
    await refreshTeamUsers(setState);
  }) satisfies CatalogActionHandler,

  /**
   * L59 lifecycle actions. Each mutates through the L57 route and then re-reads the roster, so the drawer's state,
   * role, MFA badge and the last-admin affordances all reflect the server's answer rather than an optimistic copy.
   */
  deactivateTeamUser: (async (params, setState) => {
    const { userId } = params as { userId: string };
    await deactivateTeamUser(userId);
    await refreshTeamUsers(setState);
  }) satisfies CatalogActionHandler,

  reactivateTeamUser: (async (params, setState) => {
    const { userId } = params as { userId: string };
    await reactivateTeamUser(userId);
    await refreshTeamUsers(setState);
  }) satisfies CatalogActionHandler,

  removeTeamUserFromStore: (async (params, setState) => {
    const { userId } = params as { userId: string };
    await removeTeamUserFromStore(userId);
    await refreshTeamUsers(setState);
  }) satisfies CatalogActionHandler,

  resetTeamUserMfa: (async (params, setState) => {
    const { userId } = params as { userId: string };
    await resetTeamUserMfa(userId);
    await refreshTeamUsers(setState);
  }) satisfies CatalogActionHandler,

  sendTeamUserPasswordReset: (async (params, setState) => {
    const { userId } = params as { userId: string };
    await sendTeamUserPasswordReset(userId);
    await refreshTeamUsers(setState);
  }) satisfies CatalogActionHandler,

  updateTeamUserProfile: (async (params, setState) => {
    const { userId, displayName } = params as { userId: string; displayName: string };
    await updateTeamUserProfile(userId, displayName);
    await refreshTeamUsers(setState);
  }) satisfies CatalogActionHandler,

  /**
   * The account page's own display-name edit. No roster refresh: the caller is not necessarily staff, and the page
   * re-renders from the value it just saved. The session's stored identity is updated so the storefront bar agrees.
   */
  updateOwnProfile: (async (params) => {
    const { displayName } = params as { displayName: string };
    await updateOwnProfile(displayName);
    setSessionIdentity({ displayName });
  }) satisfies CatalogActionHandler,
};
