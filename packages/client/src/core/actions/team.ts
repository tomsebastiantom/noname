import { invalidateSessionSnapshot } from "../../auth/session-snapshot";
import {
  deactivateTeamUser,
  inviteTeamUser,
  reactivateTeamUser,
  removeTeamUserFromStore,
  resetTeamUserMfa,
  type StaffRole,
  sendTeamUserPasswordReset,
  unlockTeamUser,
  updateOwnProfile,
  updateTeamUserProfile,
  updateTeamUserRole,
} from "../../auth/team-users";
import { ApiFailureError } from "../../lib/api";
import { ADMIN_STATE } from "../admin-state";
import {
  changeTeamUsersPage as changeTeamUsersPageRequest,
  reloadTeamUsersPage,
  searchTeamUsersPage,
} from "./team-pager";
import type { CatalogActionHandler, CatalogSetState } from "./types";

async function refreshTeamUsers(setState: CatalogSetState): Promise<void> {
  await reloadTeamUsersPage(setState, "reload");
}

/** How the roster re-read went after a mutation the client could not get an answer for. */
export type TeamRosterReconcile = "refreshed" | "unreadable";

/** The discriminant on `UnconfirmedTeamMutationError`. A string, not `instanceof`: an error crosses the renderer. */
export const UNCONFIRMED_MUTATION_CODE = "TEAM_MUTATION_UNCONFIRMED";

/**
 * A mutation whose outcome the client could not establish (BUG-ADMIN-1).
 *
 * Not a failure and not a success: the request may have committed on the origin after the edge gave up on it, so
 * the drawer must say so rather than repeat an upstream error as if it were a refusal — or, worse, report a bare
 * failure for a change that happened. `reconcile` says whether the roster that follows is the server's answer
 * (`refreshed`) or still the old one (`unreadable`, so the operator is told to reload).
 */
export class UnconfirmedTeamMutationError extends Error {
  readonly code = UNCONFIRMED_MUTATION_CODE;

  constructor(
    readonly reconcile: TeamRosterReconcile,
    options?: { cause?: unknown },
  ) {
    // Machine message only: the surface resolves `reconcile` to its own label copy.
    super(`${UNCONFIRMED_MUTATION_CODE}:${reconcile}`, options);
    this.name = "UnconfirmedTeamMutationError";
  }
}

/** Read the reconcile state off a thrown value, or null when it is an ordinary error. */
export function unconfirmedReconcileOf(cause: unknown): TeamRosterReconcile | null {
  if (cause === null || typeof cause !== "object") return null;
  const candidate = cause as { code?: unknown; reconcile?: unknown };
  if (candidate.code !== UNCONFIRMED_MUTATION_CODE) return null;
  return candidate.reconcile === "refreshed" || candidate.reconcile === "unreadable"
    ? candidate.reconcile
    : null;
}

/**
 * Whether a failed mutation may still have committed.
 *
 * A **4xx** is the server saying no: nothing ran, so its message is the answer. Everything else is an unknown
 * outcome — a 5xx, a 408, or a transport error that carries no status at all — because the origin keeps running
 * after the edge abandons the request (the edge forwards origin calls with a 10 s budget and then answers 503
 * `origin_timeout`, `packages/workers/src/routes/proxy.ts`). That is exactly how a committed deactivate came back
 * as a failure. 401 is excluded: the request never reached the handler.
 */
function isUnansweredFailure(cause: unknown): boolean {
  if (cause instanceof ApiFailureError) {
    if (cause.status === 401) return false;
    if (cause.status === 408) return true;
    return cause.status >= 500;
  }
  return true;
}

/**
 * Run one roster mutation and reconcile the roster whatever the outcome (BUG-ADMIN-1).
 *
 * Before this helper each action was `await mutate(); await refreshTeamUsers(...)`, which made the refresh a
 * *continuation of success*: a rejected mutation skipped the re-read and left the list showing the state the
 * server had already left. Three outcomes, three honest answers:
 *
 * 1. **Success** — the re-read is the confirmation; the action resolves and the drawer shows its success copy.
 *    If the re-read fails here the read error propagates: the write happened, and claiming either success with a
 *    stale list or a failure would be a lie this module cannot resolve.
 * 2. **A refusal (4xx)** — re-read first (another admin may have changed things too), then re-throw the server's
 *    own message verbatim; the drawer already renders refusals unchanged.
 * 3. **No answer (5xx / timeout / network)** — re-read, then throw `UnconfirmedTeamMutationError` so the surface
 *    says "couldn't confirm" with the roster's actual state behind it, never "failed" and never "succeeded".
 */
async function reconcileRosterMutation<T>(
  setState: CatalogSetState,
  mutate: () => Promise<T>,
): Promise<T | undefined> {
  let result: T | undefined;
  let failure: { cause: unknown } | null = null;
  try {
    result = await mutate();
  } catch (cause) {
    failure = { cause };
  }

  let reconcile: TeamRosterReconcile = "refreshed";
  try {
    await refreshTeamUsers(setState);
  } catch (cause) {
    reconcile = "unreadable";
    // The mutation is known to have succeeded; the read is the only failure. Report that read, as before.
    if (!failure) throw cause;
  }

  if (!failure) return result;
  if (!isUnansweredFailure(failure.cause)) throw failure.cause;
  throw new UnconfirmedTeamMutationError(reconcile, { cause: failure.cause });
}

export const teamActions = {
  changeTeamUsersPage: (async (params, setState) => {
    const { direction } = params as { direction: "next" | "previous" };
    await changeTeamUsersPageRequest(setState, direction);
  }) satisfies CatalogActionHandler,

  searchTeamUsers: (async (params, setState) => {
    const { q } = params as { q?: string };
    await searchTeamUsersPage(setState, q ?? "");
  }) satisfies CatalogActionHandler,

  inviteTeamUser: (async (params, setState) => {
    const { email, givenName, familyName, role } = params as {
      email: string;
      givenName?: string;
      familyName?: string;
      role: StaffRole;
    };
    setState(ADMIN_STATE.team.inviteWarnings, []);
    const result = await reconcileRosterMutation(setState, () =>
      inviteTeamUser({ email, givenName, familyName, role }),
    );
    const warnings = result?.warnings ?? [];
    if (warnings.length > 0) {
      setState(
        ADMIN_STATE.team.inviteWarnings,
        warnings.map((warning) => warning.message),
      );
    }
  }) satisfies CatalogActionHandler,

  updateTeamUserRole: (async (params, setState) => {
    const { userId, role } = params as { userId: string; role: StaffRole };
    await reconcileRosterMutation(setState, () => updateTeamUserRole(userId, role));
  }) satisfies CatalogActionHandler,

  /**
   * L59 lifecycle actions. Each mutates through the L57 route and then re-reads the roster, so the drawer's state,
   * role, MFA badge and the last-admin affordances all reflect the server's answer rather than an optimistic copy.
   *
   * The re-read happens **whatever the outcome** (BUG-ADMIN-1): an edge timeout may hide a committed write, so a
   * rejected await must not be treated as "nothing changed". See `reconcileRosterMutation`.
   */
  deactivateTeamUser: (async (params, setState) => {
    const { userId } = params as { userId: string };
    await reconcileRosterMutation(setState, () => deactivateTeamUser(userId));
  }) satisfies CatalogActionHandler,

  reactivateTeamUser: (async (params, setState) => {
    const { userId } = params as { userId: string };
    await reconcileRosterMutation(setState, () => reactivateTeamUser(userId));
  }) satisfies CatalogActionHandler,

  unlockTeamUser: (async (params, setState) => {
    const { userId } = params as { userId: string };
    await reconcileRosterMutation(setState, () => unlockTeamUser(userId));
  }) satisfies CatalogActionHandler,

  removeTeamUserFromStore: (async (params, setState) => {
    const { userId } = params as { userId: string };
    await reconcileRosterMutation(setState, () => removeTeamUserFromStore(userId));
  }) satisfies CatalogActionHandler,

  resetTeamUserMfa: (async (params, setState) => {
    const { userId } = params as { userId: string };
    await reconcileRosterMutation(setState, async () => {
      await resetTeamUserMfa(userId);
    });
  }) satisfies CatalogActionHandler,

  sendTeamUserPasswordReset: (async (params, setState) => {
    const { userId } = params as { userId: string };
    await reconcileRosterMutation(setState, () => sendTeamUserPasswordReset(userId));
  }) satisfies CatalogActionHandler,

  updateTeamUserProfile: (async (params, setState) => {
    const { userId, displayName } = params as { userId: string; displayName: string };
    await reconcileRosterMutation(setState, () => updateTeamUserProfile(userId, displayName));
  }) satisfies CatalogActionHandler,

  /**
   * The account page's own display-name edit. No roster refresh: the caller is not necessarily staff, and the page
   * re-renders from the value it just saved. The shared `/session` snapshot is invalidated so the next read agrees.
   */
  updateOwnProfile: (async (params) => {
    const { displayName } = params as { displayName: string };
    await updateOwnProfile(displayName);
    invalidateSessionSnapshot();
  }) satisfies CatalogActionHandler,
};
