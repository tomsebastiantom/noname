import type { StaffRole } from "@noname/auth";

/**
 * The last-active-admin guard (ADMIN-ACCESS-AND-USER-MANAGEMENT-UX §5.5).
 *
 * Team & access require `auth:manage`/`scope:manage`, and only a store **admin** may grant another admin
 * (`roleAssignmentRefusal`). If the last active admin is demoted, deactivated or removed, nobody left in the tenant
 * can create one: the lockout is unrecoverable from the product, so the transition 1 → 0 is refused rather than
 * warned about. Medusa blocks removing the last Super Admin for the same reason.
 *
 * The rule is pure — the route supplies the roster it read from the IdP, this decides. Serializing the
 * read-check-write across API replicas is the injected `withOrgLock`'s job (`composition.ts`), not this module's: a
 * module-level mutex only orders one pod.
 */

/** The ZITADEL state of a user who may sign in. A pending invite is `USER_STATE_INITIAL` and does not count. */
export const USER_STATE_ACTIVE = "USER_STATE_ACTIVE";

/** The state `deactivate` produces, recorded in audit rows as the "after" fact. */
export const USER_STATE_INACTIVE = "USER_STATE_INACTIVE";

/** A ZITADEL lockout: unlockable through the provider's unlock endpoint; not the same transition as reactivation. */
export const USER_STATE_LOCKED = "USER_STATE_LOCKED";

/** The typed refusal every admin-removing action returns when it would leave the org with no active admin. */
export const LAST_ADMIN_REFUSAL =
  "Cannot remove the last active store admin — add another admin first";

/** The identity facts the rule needs from `listTeamUsers`; a name/email is irrelevant here. */
export interface AdminRosterEntry {
  userId: string;
  role: StaffRole | string;
  state: string;
}

/** The actions that can remove a person from the active-admin count. */
export type AdminRemovingAction = "change_role" | "remove_role" | "deactivate";

export interface LastAdminCheck {
  roster: readonly AdminRosterEntry[];
  targetUserId: string;
  action: AdminRemovingAction;
  /** The role a `change_role` assigns; ignored by the other actions. */
  nextRole?: string;
}

/** An active admin is a user who holds the admin role **and** may currently sign in. */
export function isActiveAdmin(entry: AdminRosterEntry): boolean {
  return entry.role === "admin" && entry.state === USER_STATE_ACTIVE;
}

/**
 * The refusal message, or null when the action is allowed.
 *
 * Inactive, suspended, deleted and invited users never count (a pending invite cannot grant anything), and a role
 * change that keeps the admin role does not remove anyone. Self-targeting needs no separate rule: it is allowed
 * exactly when at least one other active admin remains, which is the same 1 → 0 condition.
 */
export function lastAdminRefusal(check: LastAdminCheck): string | null {
  const target = check.roster.find((entry) => entry.userId === check.targetUserId);
  if (!target || !isActiveAdmin(target)) return null;
  if (check.action === "change_role" && check.nextRole === "admin") return null;

  // Count **people**, not array entries: a roster that listed the same admin twice would otherwise read as "another
  // admin remains" and allow the lockout.
  const activeAdminIds = new Set(check.roster.filter(isActiveAdmin).map((entry) => entry.userId));
  return activeAdminIds.size <= 1 ? LAST_ADMIN_REFUSAL : null;
}
