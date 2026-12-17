import {
  type CollectionAgentBinding,
  type CollectionTeamBinding,
  type ScopeCatalogEntry,
  bindCollectionTeamEditors,
  bindCollectionTeamPublishers,
  createScopeCollection,
  createScopeTeam,
  deleteScopeCollection,
  deleteScopeTeam,
  fetchScopeAgentBindings,
  fetchScopeBindings,
  fetchScopeCollections,
  fetchScopeTeams,
  grantTeamEditor,
  grantTeamPublisher,
  revokeTeamEditor,
  revokeTeamPublisher,
  unbindCollectionAgentEditors,
  unbindCollectionTeamEditors,
  unbindCollectionTeamPublishers,
} from "../../auth/document-scope";
import { ADMIN_STATE } from "../admin-state";
import type { CursorPager } from "../../lib/pagination";
import { ActionPager, applyPagerQuery, pageCursors } from "./action-pager";
import { actionError } from "./action-error";
import type { CatalogActionHandler, CatalogSetState } from "./types";
import { reloadTeamUsersPage } from "./team-pager";

/** Stable codes for failures without a server message; `ScopeAdminForm` maps them to its label props. */
export const SCOPE_ERROR_CODES = {
  loadFolders: "scope.foldersLoadFailed",
  loadTeams: "scope.teamsLoadFailed",
  loadScope: "scope.loadScopeFailed",
} as const;

const STATE = ADMIN_STATE.scope;
type ScopeListKey = "collections" | "teams" | "bindings" | "agentBindings";
type EmptyQuery = Record<string, never>;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const collectionsPager = new ActionPager<ScopeCatalogEntry, EmptyQuery>(
  async ({ cursor, limit, signal }) =>
    fetchScopeCollections({
      ...(limit !== undefined ? { limit } : {}),
      cursor,
      signal,
    }),
  (state, setState) => {
    setState(STATE.collections, [...state.items]);
    setState(STATE.collectionsNextCursor, state.nextCursor);
    setState(STATE.collectionsPageCursors, pageCursors(state));
  },
);

const teamsPager = new ActionPager<ScopeCatalogEntry, EmptyQuery>(
  async ({ cursor, limit, signal }) =>
    fetchScopeTeams({
      ...(limit !== undefined ? { limit } : {}),
      cursor,
      signal,
    }),
  (state, setState) => {
    setState(STATE.teams, [...state.items]);
    setState(STATE.teamsNextCursor, state.nextCursor);
    setState(STATE.teamsPageCursors, pageCursors(state));
  },
);

const bindingsPager = new ActionPager<CollectionTeamBinding, EmptyQuery>(
  async ({ cursor, limit, signal }) =>
    fetchScopeBindings({
      ...(limit !== undefined ? { limit } : {}),
      cursor,
      signal,
    }),
  (state, setState) => {
    setState(STATE.bindings, [...state.items]);
    setState(STATE.bindingsNextCursor, state.nextCursor);
    setState(STATE.bindingsPageCursors, pageCursors(state));
  },
);

const agentBindingsPager = new ActionPager<CollectionAgentBinding, EmptyQuery>(
  async ({ cursor, limit, signal }) =>
    fetchScopeAgentBindings({
      ...(limit !== undefined ? { limit } : {}),
      cursor,
      signal,
    }),
  (state, setState) => {
    setState(STATE.agentBindings, [...state.items]);
    setState(STATE.agentBindingsNextCursor, state.nextCursor);
    setState(STATE.agentBindingsPageCursors, pageCursors(state));
  },
);

function attachScopeList(list: ScopeListKey, setState: CatalogSetState) {
  switch (list) {
    case "collections":
      return collectionsPager.attach(setState, {});
    case "teams":
      return teamsPager.attach(setState, {});
    case "bindings":
      return bindingsPager.attach(setState, {});
    case "agentBindings":
      return agentBindingsPager.attach(setState, {});
  }
}

async function loadScopeList(
  list: ScopeListKey,
  setState: CatalogSetState,
  mode: "reload" | "restart" | "next" | "previous",
): Promise<unknown> {
  const pager = attachScopeList(list, setState) as CursorPager<unknown, EmptyQuery>;
  if (mode === "next") await pager.next();
  else if (mode === "previous") await pager.previous();
  else await applyPagerQuery(pager, {}, mode === "restart" ? "restart" : "reload");
  return pager.getState().error;
}

async function reloadScopeListOrThrow(
  list: ScopeListKey,
  setState: CatalogSetState,
): Promise<void> {
  const error = await loadScopeList(list, setState, "reload");
  if (error) throw error;
}

async function refreshScopeCatalog(setState: CatalogSetState): Promise<void> {
  await Promise.all([
    reloadScopeListOrThrow("collections", setState),
    reloadScopeListOrThrow("teams", setState),
    reloadScopeListOrThrow("bindings", setState),
    reloadScopeListOrThrow("agentBindings", setState),
  ]);
}

/** Test-only reset of the module-scoped scope pagers between action tests. */
export function resetScopePagersForTests(): void {
  collectionsPager.reset();
  teamsPager.reset();
  bindingsPager.reset();
  agentBindingsPager.reset();
}

export const scopeActions = {
  listScopeCollections: (async (_params, setState) => {
    setState(STATE.loading, true);
    setState(STATE.error, null);
    try {
      const error = await loadScopeList("collections", setState, "reload");
      if (error) throw error;
    } catch (err) {
      setState(STATE.error, actionError(err, SCOPE_ERROR_CODES.loadFolders));
    } finally {
      setState(STATE.loading, false);
    }
  }) satisfies CatalogActionHandler,

  listScopeTeams: (async (_params, setState) => {
    setState(STATE.loading, true);
    setState(STATE.error, null);
    try {
      const error = await loadScopeList("teams", setState, "reload");
      if (error) throw error;
    } catch (err) {
      setState(STATE.error, actionError(err, SCOPE_ERROR_CODES.loadTeams));
    } finally {
      setState(STATE.loading, false);
    }
  }) satisfies CatalogActionHandler,

  changeScopePage: (async (params, setState) => {
    const { list, direction } = params as {
      list: ScopeListKey;
      direction: "next" | "previous";
    };
    setState(STATE.loading, true);
    setState(STATE.error, null);
    try {
      const error = await loadScopeList(list, setState, direction);
      if (error) throw error;
    } catch (err) {
      setState(
        STATE.error,
        actionError(
          err,
          list === "collections"
            ? SCOPE_ERROR_CODES.loadFolders
            : list === "teams"
              ? SCOPE_ERROR_CODES.loadTeams
              : SCOPE_ERROR_CODES.loadScope,
        ),
      );
    } finally {
      setState(STATE.loading, false);
    }
  }) satisfies CatalogActionHandler,

  loadScopeAdmin: (async (_params, setState) => {
    setState(STATE.loading, true);
    setState(STATE.error, null);
    try {
      await Promise.all([
        reloadScopeListOrThrow("collections", setState),
        reloadScopeListOrThrow("teams", setState),
        reloadScopeListOrThrow("bindings", setState),
        reloadScopeListOrThrow("agentBindings", setState),
        reloadTeamUsersPage(setState, "reload"),
      ]);
    } catch (err) {
      setState(STATE.error, actionError(err, SCOPE_ERROR_CODES.loadScope));
    } finally {
      setState(STATE.loading, false);
    }
  }) satisfies CatalogActionHandler,

  createScopeCollection: (async (params, setState) => {
    const { slug, label, parentId } = params as {
      slug: string;
      label?: string;
      parentId?: string | null;
    };
    await createScopeCollection(slug.trim(), label?.trim(), parentId ?? null);
    await refreshScopeCatalog(setState);
  }) satisfies CatalogActionHandler,

  createScopeTeam: (async (params, setState) => {
    const { slug, label } = params as { slug: string; label?: string };
    await createScopeTeam(slug.trim(), label?.trim());
    await refreshScopeCatalog(setState);
  }) satisfies CatalogActionHandler,

  bindCollectionTeamEditors: (async (params, setState) => {
    const { collection, team } = params as { collection: string; team: string };
    await bindCollectionTeamEditors(collection.trim(), team.trim());
    await refreshScopeCatalog(setState);
  }) satisfies CatalogActionHandler,

  bindCollectionTeamPublishers: (async (params, setState) => {
    const { collection, team } = params as { collection: string; team: string };
    await bindCollectionTeamPublishers(collection.trim(), team.trim());
    await refreshScopeCatalog(setState);
  }) satisfies CatalogActionHandler,

  unbindCollectionTeamEditors: (async (params, setState) => {
    const { collection, team } = params as { collection: string; team: string };
    await unbindCollectionTeamEditors(collection.trim(), team.trim());
    await refreshScopeCatalog(setState);
  }) satisfies CatalogActionHandler,

  unbindCollectionTeamPublishers: (async (params, setState) => {
    const { collection, team } = params as { collection: string; team: string };
    await unbindCollectionTeamPublishers(collection.trim(), team.trim());
    await refreshScopeCatalog(setState);
  }) satisfies CatalogActionHandler,

  unbindCollectionAgentEditors: (async (params, setState) => {
    const { collection, agent } = params as { collection: string; agent: string };
    await unbindCollectionAgentEditors(collection.trim(), agent.trim());
    await refreshScopeCatalog(setState);
  }) satisfies CatalogActionHandler,

  deleteScopeCollection: (async (params, setState) => {
    const { slug } = params as { slug: string };
    await deleteScopeCollection(slug.trim());
    await refreshScopeCatalog(setState);
  }) satisfies CatalogActionHandler,

  deleteScopeTeam: (async (params, setState) => {
    const { slug } = params as { slug: string };
    await deleteScopeTeam(slug.trim());
    await refreshScopeCatalog(setState);
  }) satisfies CatalogActionHandler,

  grantTeamEditor: (async (params, setState) => {
    const { team, userId } = params as { team: string; userId: string };
    await grantTeamEditor(team.trim(), userId);
    await refreshScopeCatalog(setState);
  }) satisfies CatalogActionHandler,

  revokeTeamEditor: (async (params, _setState) => {
    const { team, userId } = params as { team: string; userId: string };
    await revokeTeamEditor(team.trim(), userId);
  }) satisfies CatalogActionHandler,

  grantTeamPublisher: (async (params, setState) => {
    const { team, userId } = params as { team: string; userId: string };
    await grantTeamPublisher(team.trim(), userId);
    await refreshScopeCatalog(setState);
  }) satisfies CatalogActionHandler,

  revokeTeamPublisher: (async (params, _setState) => {
    const { team, userId } = params as { team: string; userId: string };
    await revokeTeamPublisher(team.trim(), userId);
  }) satisfies CatalogActionHandler,
};
