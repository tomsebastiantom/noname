import { fetchTeamUsers, type TeamUser } from "../../auth/team-users";
import type { CursorPager } from "../../lib/pagination";
import { ADMIN_STATE } from "../admin-state";
import { ActionPager, applyPagerQuery, pageCursors } from "./action-pager";
import type { CatalogSetState } from "./types";

type TeamUsersQuery = { q?: string };

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * One shared roster pager for both the team page and the content-access page. They render the same
 * `ADMIN_STATE.team.*` slice, so they must share one cursor history rather than overwrite each other.
 */
export const teamUsersPager = new ActionPager<TeamUser, TeamUsersQuery>(
  async ({ query, cursor, limit, signal }) =>
    fetchTeamUsers({
      ...(limit !== undefined ? { limit } : {}),
      ...(query.q ? { q: query.q } : {}),
      cursor,
      signal,
    }),
  (state, setState) => {
    setState(ADMIN_STATE.team.users, [...state.items]);
    setState(ADMIN_STATE.team.nextCursor, state.nextCursor);
    setState(ADMIN_STATE.team.pageCursors, pageCursors(state));
    setState(ADMIN_STATE.team.query, state.query.q ?? "");
    setState(ADMIN_STATE.team.loading, state.loading);
    setState(ADMIN_STATE.team.error, state.error ? messageOf(state.error) : null);
  },
);

export function attachTeamUsersPager(
  setState: CatalogSetState,
): CursorPager<TeamUser, TeamUsersQuery> {
  return teamUsersPager.attach(setState, {});
}

/**
 * Reload the current roster page (or restart at page one). Throws the pager's error so a mutation
 * reconcile can distinguish "the server answered" from "the roster is unreadable"; the mirrored
 * `ADMIN_STATE.team.error` is still written for display.
 */
export async function reloadTeamUsersPage(
  setState: CatalogSetState,
  mode: "reload" | "restart" = "reload",
): Promise<void> {
  const pager = attachTeamUsersPager(setState);
  await applyPagerQuery(pager, pager.getState().query, mode);
  const error = pager.getState().error;
  if (error) throw error;
}

export async function changeTeamUsersPage(
  setState: CatalogSetState,
  direction: "next" | "previous",
): Promise<void> {
  const pager = attachTeamUsersPager(setState);
  await (direction === "next" ? pager.next() : pager.previous());
}

/** Apply a server-side roster search: a changed term resets to page one and clears the old history. */
export async function searchTeamUsersPage(setState: CatalogSetState, q: string): Promise<void> {
  const pager = attachTeamUsersPager(setState);
  const query = q.trim();
  await applyPagerQuery(pager, query ? { q: query } : {}, "restart");
}

export function resetTeamUsersPagerForTests(): void {
  teamUsersPager.reset();
}
