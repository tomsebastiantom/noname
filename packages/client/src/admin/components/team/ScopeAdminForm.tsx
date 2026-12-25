import { useActions, useStateValue } from "@json-render/react";
import { useEffect, useMemo, useState } from "react";
import { useAdminRouteState } from "../../../auth/admin-access";
import type {
  CollectionAgentBinding,
  CollectionTeamBinding,
  ScopeCatalogEntry,
  TeamMemberEntry,
} from "../../../auth/document-scope";
import { fetchTeamMembers } from "../../../auth/document-scope";
import type { TeamUser } from "../../../auth/team-users";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { useCursorPager } from "../../../components/use-cursor-pager";
import type { CoreActionName } from "../../../core/actions";
import { SCOPE_ERROR_CODES } from "../../../core/actions/scope";
import { ADMIN_STATE } from "../../../core/admin-state";
import type { ComponentCtx } from "../../../core/components/types";
import { mergeCatalogError, useCatalogSubmit } from "../../../core/use-catalog-submit";
import { flattenFoldersForSelect } from "../../folder-tree";
import { AdminWriteScope } from "../shared/AdminWriteScope";
import { BindingsSection } from "./scope/bindings-section";
import { FoldersSection } from "./scope/folders-section";
import type { ScopeAdminLabels } from "./scope/labels";
import { MembershipSection } from "./scope/membership-section";
import { TeamsSection } from "./scope/teams-section";

export function ScopeAdminForm({ props }: ComponentCtx<ScopeAdminLabels>) {
  const labels = props;
  const section = props.section ?? "folder-access";
  const access = useAdminRouteState("access");
  const catalog = useCatalogSubmit();
  const { submit, run, executeAction, pending, error, success, reset } = catalog;
  const { execute } = useActions();

  const collections =
    (useStateValue(ADMIN_STATE.scope.collections) as ScopeCatalogEntry[] | undefined) ?? [];
  const uniqueCollections = useMemo(() => {
    const bySlug = new Map<string, ScopeCatalogEntry>();
    for (const entry of collections) {
      if (!bySlug.has(entry.slug)) bySlug.set(entry.slug, entry);
    }
    return [...bySlug.values()].sort((a, b) => a.label.localeCompare(b.label));
  }, [collections]);
  const teams = (useStateValue(ADMIN_STATE.scope.teams) as ScopeCatalogEntry[] | undefined) ?? [];
  const bindings =
    (useStateValue(ADMIN_STATE.scope.bindings) as CollectionTeamBinding[] | undefined) ?? [];
  const agentBindings =
    (useStateValue(ADMIN_STATE.scope.agentBindings) as CollectionAgentBinding[] | undefined) ?? [];
  const collectionsNextCursor = useStateValue(ADMIN_STATE.scope.collectionsNextCursor) as
    | string
    | null
    | undefined;
  const collectionsPageCursors = useStateValue(ADMIN_STATE.scope.collectionsPageCursors) as
    | Array<string | null>
    | undefined;
  const teamsNextCursor = useStateValue(ADMIN_STATE.scope.teamsNextCursor) as
    | string
    | null
    | undefined;
  const teamsPageCursors = useStateValue(ADMIN_STATE.scope.teamsPageCursors) as
    | Array<string | null>
    | undefined;
  const bindingsNextCursor = useStateValue(ADMIN_STATE.scope.bindingsNextCursor) as
    | string
    | null
    | undefined;
  const bindingsPageCursors = useStateValue(ADMIN_STATE.scope.bindingsPageCursors) as
    | Array<string | null>
    | undefined;
  const agentBindingsNextCursor = useStateValue(ADMIN_STATE.scope.agentBindingsNextCursor) as
    | string
    | null
    | undefined;
  const agentBindingsPageCursors = useStateValue(ADMIN_STATE.scope.agentBindingsPageCursors) as
    | Array<string | null>
    | undefined;
  const users = (useStateValue(ADMIN_STATE.team.users) as TeamUser[] | undefined) ?? [];
  const usersNextCursor = useStateValue(ADMIN_STATE.team.nextCursor) as string | null | undefined;
  const usersPageCursors = useStateValue(ADMIN_STATE.team.pageCursors) as
    | Array<string | null>
    | undefined;
  const appliedUserSearch = (useStateValue(ADMIN_STATE.team.query) as string | undefined) ?? "";
  const usersPageSignature = JSON.stringify(usersPageCursors ?? [null]);
  const loading = (useStateValue(ADMIN_STATE.scope.loading) as boolean | undefined) ?? true;
  const rawLoadError = useStateValue(ADMIN_STATE.scope.error) as string | null | undefined;
  const loadError =
    rawLoadError === SCOPE_ERROR_CODES.loadFolders
      ? labels.foldersLoadFailedMessage
      : rawLoadError === SCOPE_ERROR_CODES.loadTeams
        ? labels.teamsLoadFailedMessage
        : rawLoadError === SCOPE_ERROR_CODES.loadScope
          ? labels.loadFailedMessage
          : rawLoadError;

  const [collection, setCollection] = useState("marketing");
  const [team, setTeam] = useState("marketing-team");
  const [newFolderSlug, setNewFolderSlug] = useState("");
  const [newFolderParentId, setNewFolderParentId] = useState("");
  const [newTeamSlug, setNewTeamSlug] = useState("");
  const [selectedUserIds, setSelectedUserIds] = useState<string[]>([]);
  const [publisherSlot, setPublisherSlot] = useState(false);
  const [memberSearch, setMemberSearch] = useState("");
  const membersQuery = useMemo(() => ({ team: section === "teams" ? team : "" }), [section, team]);
  const membersPager = useCursorPager<TeamMemberEntry, { team: string }>({
    query: membersQuery,
    fetchPage: async ({ query, cursor, limit, signal }) => {
      const slug = query.team.trim();
      if (!slug) return { items: [], nextCursor: null };
      return fetchTeamMembers(slug, {
        ...(limit !== undefined ? { limit } : {}),
        cursor,
        signal,
      });
    },
  });
  const teamMembers = membersPager.state.items as TeamMemberEntry[];
  const membersLoading = membersPager.state.loading;

  // A selection names rows the operator can currently see. Any page or server-search change replaces
  // that page, so hidden ids from the previous page must not survive into Grant.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset the visible-row selection when its page or filters change
  useEffect(() => {
    setSelectedUserIds([]);
  }, [team, appliedUserSearch, usersPageSignature]);

  function changeScopePage(
    list: "collections" | "teams" | "bindings" | "agentBindings",
    direction: "next" | "previous",
  ) {
    void execute({ action: "changeScopePage", params: { list, direction } });
  }

  function changeUsersPage(direction: "next" | "previous") {
    setSelectedUserIds([]);
    void execute({ action: "changeTeamUsersPage", params: { direction } });
  }

  const usersById = useMemo(() => new Map(users.map((user) => [user.userId, user])), [users]);

  function toggleSelectedUser(userId: string) {
    setSelectedUserIds((prev) =>
      prev.includes(userId) ? prev.filter((id) => id !== userId) : [...prev, userId],
    );
  }

  function clearSelectedUsers() {
    setSelectedUserIds([]);
  }

  function searchUsers() {
    setSelectedUserIds([]);
    void execute({ action: "searchTeamUsers", params: { q: memberSearch.trim() } });
  }

  const folderOptions = flattenFoldersForSelect(
    uniqueCollections
      .filter((entry): entry is ScopeCatalogEntry & { id: string } => Boolean(entry.id))
      .map((entry) => ({
        id: entry.id,
        slug: entry.slug,
        label: entry.label,
        parentId: entry.parentId ?? null,
      })),
  );

  async function handleCreateFolder() {
    reset();
    const slug = newFolderSlug.trim();
    if (!slug) return;
    await submit({
      action: "createScopeCollection",
      params: {
        slug,
        label: slug,
        parentId: newFolderParentId.trim() ? newFolderParentId.trim() : null,
      },
      successMessage: labels.grantSuccessMessage,
    });
    setNewFolderSlug("");
    setNewFolderParentId("");
    setCollection(slug);
  }

  async function handleCreateTeam() {
    reset();
    const slug = newTeamSlug.trim();
    if (!slug) return;
    await submit({
      action: "createScopeTeam",
      params: { slug, label: slug },
      successMessage: labels.grantSuccessMessage,
    });
    setNewTeamSlug("");
    setTeam(slug);
  }

  async function handleToggleAccess(
    kind: "editors" | "publishers",
    enabled: boolean,
    collectionSlug: string,
    teamSlug: string,
  ) {
    reset();
    let action: CoreActionName;
    if (kind === "editors") {
      action = enabled ? "bindCollectionTeamEditors" : "unbindCollectionTeamEditors";
    } else {
      action = enabled ? "bindCollectionTeamPublishers" : "unbindCollectionTeamPublishers";
    }
    await submit({
      action,
      params: { collection: collectionSlug.trim(), team: teamSlug.trim() },
      successMessage: labels.grantSuccessMessage,
    });
  }

  function accessFor(collectionSlug: string, teamSlug: string) {
    const binding = bindings.find(
      (entry) => entry.collection === collectionSlug && entry.team === teamSlug,
    );
    return { editors: binding?.editors ?? false, publishers: binding?.publishers ?? false };
  }

  const selectedAccess = accessFor(collection.trim(), team.trim());

  async function handleDeleteFolder(slug: string) {
    if (!window.confirm(labels.deleteFolderConfirm)) return;
    reset();
    await submit({
      action: "deleteScopeCollection",
      params: { slug },
      successMessage: labels.deleteSuccessMessage,
    });
  }

  async function handleDeleteTeam(slug: string) {
    if (!window.confirm(labels.deleteTeamConfirm)) return;
    reset();
    await submit({
      action: "deleteScopeTeam",
      params: { slug },
      successMessage: labels.deleteSuccessMessage,
    });
  }

  function handleUnbindAgent(binding: CollectionAgentBinding) {
    reset();
    void submit({
      action: "unbindCollectionAgentEditors",
      params: {
        collection: binding.collection,
        agent: binding.agent,
      },
      successMessage: labels.revokeSuccessMessage,
    });
  }

  async function handleRevokeMember(userIdToRevoke: string, slot: "editors" | "publishers") {
    reset();
    await submit({
      action: slot === "editors" ? "revokeTeamEditor" : "revokeTeamPublisher",
      params: { team: team.trim(), userId: userIdToRevoke },
      successMessage: labels.revokeSuccessMessage,
    });
    void membersPager.pager.reload();
  }

  const grantButtonLabel =
    selectedUserIds.length === 1
      ? labels.grantOnePersonLabel
      : labels.grantManyPeopleLabel.replace("{count}", String(selectedUserIds.length));

  async function handleGrant() {
    const ids = selectedUserIds;
    if (ids.length === 0 || !team.trim()) return;
    reset();
    const action = publisherSlot ? "grantTeamPublisher" : "grantTeamEditor";
    await run(
      async () => {
        for (const userId of ids) {
          await executeAction(action, { team: team.trim(), userId });
        }
      },
      {
        successMessage: labels.grantSuccessMessage,
        onSuccess: async () => {
          setSelectedUserIds([]);
          setMemberSearch("");
          if (appliedUserSearch) await executeAction("searchTeamUsers", { q: "" });
          void membersPager.pager.reload();
        },
      },
    );
  }

  const displayError = mergeCatalogError(error, loadError);

  if (loading) {
    return <p className="text-muted-foreground">{labels.loadingLabel}</p>;
  }

  return (
    <div className="flex w-full min-w-0 flex-col gap-6">
      <p className="max-w-prose text-sm text-muted-foreground">
        {section === "teams" ? labels.teamsHelpText : labels.folderAccessHelpText}
      </p>

      {/* The page renders; only the write surface is an affordance (ADMIN-ACCESS §5.1). */}
      <AdminWriteScope state={access.state} onRetry={access.retry}>
        <div className="flex flex-col gap-6">
          {section === "teams" ? (
            <>
              <TeamsSection
                labels={labels}
                pending={pending}
                teams={teams}
                newTeamSlug={newTeamSlug}
                onNewTeamSlugChange={setNewTeamSlug}
                onCreateTeam={() => void handleCreateTeam()}
                onDeleteTeam={(slug) => void handleDeleteTeam(slug)}
                hasPreviousPage={(teamsPageCursors?.length ?? 1) > 1}
                hasNextPage={Boolean(teamsNextCursor)}
                onPreviousPage={() => changeScopePage("teams", "previous")}
                onNextPage={() => changeScopePage("teams", "next")}
              />

              <MembershipSection
                labels={labels}
                pending={pending}
                teams={teams}
                team={team}
                onTeamChange={setTeam}
                membersLoading={membersLoading}
                teamMembers={teamMembers}
                usersById={usersById}
                users={users}
                memberSearch={memberSearch}
                onMemberSearchChange={setMemberSearch}
                onSearchUsers={searchUsers}
                selectedUserIds={selectedUserIds}
                onToggleUser={toggleSelectedUser}
                onClearSelection={clearSelectedUsers}
                publisherSlot={publisherSlot}
                onPublisherSlotChange={setPublisherSlot}
                onRevokeMember={(userId, slot) => void handleRevokeMember(userId, slot)}
                onGrant={() => void handleGrant()}
                grantButtonLabel={grantButtonLabel}
                membersHasPreviousPage={membersPager.state.previousCursors.length > 0}
                membersHasNextPage={membersPager.state.nextCursor !== null}
                onMembersPreviousPage={() => void membersPager.pager.previous()}
                onMembersNextPage={() => void membersPager.pager.next()}
                usersHasPreviousPage={(usersPageCursors?.length ?? 1) > 1}
                usersHasNextPage={Boolean(usersNextCursor)}
                onUsersPreviousPage={() => changeUsersPage("previous")}
                onUsersNextPage={() => changeUsersPage("next")}
              />
            </>
          ) : (
            <>
              <FoldersSection
                labels={labels}
                pending={pending}
                uniqueCollections={uniqueCollections}
                folderOptions={folderOptions}
                newFolderSlug={newFolderSlug}
                onNewFolderSlugChange={setNewFolderSlug}
                newFolderParentId={newFolderParentId}
                onNewFolderParentIdChange={setNewFolderParentId}
                onCreateFolder={() => void handleCreateFolder()}
                onDeleteFolder={(slug) => void handleDeleteFolder(slug)}
                hasPreviousPage={(collectionsPageCursors?.length ?? 1) > 1}
                hasNextPage={Boolean(collectionsNextCursor)}
                onPreviousPage={() => changeScopePage("collections", "previous")}
                onNextPage={() => changeScopePage("collections", "next")}
              />

              <BindingsSection
                labels={labels}
                pending={pending}
                bindings={bindings}
                agentBindings={agentBindings}
                uniqueCollections={uniqueCollections}
                teams={teams}
                collection={collection}
                onCollectionChange={setCollection}
                team={team}
                onTeamChange={setTeam}
                selectedAccess={selectedAccess}
                onToggleAccess={(kind, enabled, collectionSlug, teamSlug) =>
                  void handleToggleAccess(kind, enabled, collectionSlug, teamSlug)
                }
                onUnbindAgent={handleUnbindAgent}
                bindingsHasPreviousPage={(bindingsPageCursors?.length ?? 1) > 1}
                bindingsHasNextPage={Boolean(bindingsNextCursor)}
                onBindingsPreviousPage={() => changeScopePage("bindings", "previous")}
                onBindingsNextPage={() => changeScopePage("bindings", "next")}
                agentBindingsHasPreviousPage={(agentBindingsPageCursors?.length ?? 1) > 1}
                agentBindingsHasNextPage={Boolean(agentBindingsNextCursor)}
                onAgentBindingsPreviousPage={() => changeScopePage("agentBindings", "previous")}
                onAgentBindingsNextPage={() => changeScopePage("agentBindings", "next")}
              />
            </>
          )}
        </div>
      </AdminWriteScope>

      {displayError && (
        <Alert variant="destructive">
          <AlertDescription>{displayError}</AlertDescription>
        </Alert>
      )}
      {success && (
        <Alert>
          <AlertDescription>{success}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}
