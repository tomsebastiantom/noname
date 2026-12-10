import type { StaffRole } from "@noname/auth";

/**
 * The last-active-admin guard (ADMIN-ACCESS-AND-USER-MANAGEMENT-UX §5.5).
 *
 * Team & access require `auth:manage`/`scope:manage`, and only a store **admin** may grant another admin
 * (`roleAssignmentRefusal`). If the last active admin is demoted, deactivated or removed, nobody left in the tenant
 * can create one: the lockout is unrecoverable from the product, so the transition 1 → 0 is refused rather than
 * warned about. Medusa blocks removing the last Super Admin for the same reason.
 *
 * The rule is pure — the route supplies the roster it read from the IdP, this decides, and `withOrgAdminLock` keeps
 * the read-check-write sequence of one org from interleaving.
 */

/** The ZITADEL state of a user who may sign in. A pending invite is `USER_STATE_INITIAL` and does not count. */
export const USER_STATE_ACTIVE = "USER_STATE_ACTIVE";

/** The state `deactivate` produces, recorded in audit rows as the "after" fact. */
export const USER_STATE_INACTIVE = "USER_STATE_INACTIVE";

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

  const activeAdmins = check.roster.filter(isActiveAdmin);
  return activeAdmins.length <= 1 ? LAST_ADMIN_REFUSAL : null;
}

/**
 * Serialize one org's roster read → guard → write.
 *
 * The race the guard has to survive is two admins demoting each other at the same time: both read "2 admins" and
 * both write, reaching zero. Serializing the whole sequence per org in this process makes the second caller read the
 * first one's result.
 *
 * **Residual risk (recorded, not hidden):** this is an in-process lock. With more than one API replica, two replicas
 * can still interleave. The correct multi-replica fix is a row lock or a Postgres advisory lock held around the
 * `users` aggregate, which is a separate, larger slice; the evidence and Postgres precedent are in the progress
 * ledger (`docs/progress/L57.md`, Decisions). It is deliberately not a schema/migration change in this lane.
 */
const orgTails = new Map<string, Promise<void>>();

export async function withOrgAdminLock<T>(orgId: string, work: () => Promise<T>): Promise<T> {
  const previous = orgTails.get(orgId) ?? Promise.resolve();

  // Run after the previous holder settles, whether it resolved or rejected: one failed action must not wedge the
  // org's queue. The caller still sees its own failure (`run` rejects), while the stored tail never does.
  const run = previous.then(
    () => work(),
    () => work(),
  );
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  orgTails.set(orgId, tail);

  try {
    return await run;
  } finally {
    if (orgTails.get(orgId) === tail) orgTails.delete(orgId);
  }
}
