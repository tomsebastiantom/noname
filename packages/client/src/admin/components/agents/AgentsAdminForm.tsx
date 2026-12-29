import { useActions, useStateValue } from "@json-render/react";
import type { AgentReviewQueueCounts } from "@noname/contracts";
import { useEffect, useMemo, useState } from "react";
import {
  type AdminAccessState,
  routeAccessState,
  useAdminSession,
} from "../../../auth/admin-access";
import type { AgentTask, RegisteredAgent } from "../../../auth/agents";
import type { ScopeCatalogEntry } from "../../../auth/document-scope";
import {
  type AuthSessionStatus,
  PERMISSIONS,
  sessionHasPermission,
} from "../../../auth/team-users";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Badge } from "../../../components/ui/badge";
import { Button } from "../../../components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "../../../components/ui/card";
import { ADMIN_STATE } from "../../../core/admin-state";
import { useMountAction } from "../../../core/components/MountAction";
import type { ComponentCtx } from "../../../core/components/types";
import { useCatalogSubmit } from "../../../core/use-catalog-submit";
import { flattenFoldersForSelect } from "../../folder-tree";
import { useAdminManifest } from "../../../platform/admin-manifest";
import { AdminWriteScope } from "../shared/AdminWriteScope";
import { AdminListState } from "../shared/AdminListState";
import { DataTable } from "../shared/DataTable";
import type { AgentsAdminLabels } from "./agents-admin-labels";
import { RegistryCard } from "./registry-card";
import { taskColumns } from "./task-columns";

/**
 * The panel body receives the **wrapper's single** session read. It used to fetch `/session` itself, so a failed read
 * emptied the ownership set and rendered the ownership role message (AUTH-03 one level down) while doubling the request
 * per mount. Ownership scoping still needs a verified identity — it just must not call an unknown one a denial.
 */
type AgentsAdminFormBodyProps = ComponentCtx<AgentsAdminLabels> & {
  session: AuthSessionStatus | null;
  writeState: AdminAccessState;
};

function AgentsAdminFormBody({ props, session, writeState }: AgentsAdminFormBodyProps) {
  const labels = props;
  const catalog = useCatalogSubmit();
  const { submit, error, success } = catalog;
  const { execute } = useActions();
  const manifest = useAdminManifest();

  useMountAction("loadAgentsAdmin");
  useMountAction("listScopeCollections");

  const registryValue = useStateValue(ADMIN_STATE.agents.registry) as RegisteredAgent[] | undefined;
  const registry = useMemo(() => registryValue ?? [], [registryValue]);
  const tasks = (useStateValue(ADMIN_STATE.agents.tasks) as AgentTask[] | undefined) ?? [];
  const tasksNextCursor = useStateValue(ADMIN_STATE.agents.tasksNextCursor) as
    string | null | undefined;
  const tasksCursors = (useStateValue(ADMIN_STATE.agents.tasksCursors) as
    Array<string | null> | undefined) ?? [null];
  const registryNextCursor = useStateValue(ADMIN_STATE.agents.registryNextCursor) as
    string | null | undefined;
  const registryCursors = (useStateValue(ADMIN_STATE.agents.registryCursors) as
    Array<string | null> | undefined) ?? [null];
  // Server-scoped one-row probe: a non-admin with no owned agent gets the ownership notice.
  const hasOwnedAgents =
    (useStateValue(ADMIN_STATE.agents.hasOwnedAgents) as boolean | undefined) ?? false;
  const loading = (useStateValue(ADMIN_STATE.agents.loading) as boolean | undefined) ?? true;
  const tasksLoading =
    (useStateValue(ADMIN_STATE.agents.tasksLoading) as boolean | undefined) ?? false;
  const registryLoading =
    (useStateValue(ADMIN_STATE.agents.registryLoading) as boolean | undefined) ?? false;
  const tasksError = useStateValue(ADMIN_STATE.agents.tasksError) as string | null | undefined;
  const registryError = useStateValue(ADMIN_STATE.agents.registryError) as
    string | null | undefined;
  const loadError = useStateValue(ADMIN_STATE.agents.error) as string | null | undefined;
  const mintedToken = useStateValue(ADMIN_STATE.agents.mintedToken) as string | null | undefined;
  const mintedExpires = useStateValue(ADMIN_STATE.agents.mintedTokenExpiresAt) as
    string | null | undefined;
  const folders = useStateValue(ADMIN_STATE.scope.collections) as ScopeCatalogEntry[] | undefined;
  const reviewCounts = useStateValue(ADMIN_STATE.agentReview.counts) as
    AgentReviewQueueCounts | undefined;
  const [slug, setSlug] = useState("");
  const [label, setLabel] = useState("");
  const [agentType, setAgentType] = useState("");
  const [selectedAgentId, setSelectedAgentId] = useState<string>("");
  const [folderSlug, setFolderSlug] = useState("");

  const canManageAllTasks = sessionHasPermission(session, PERMISSIONS.AGENT_MANAGE);
  const canSeeTasks = canManageAllTasks || hasOwnedAgents;
  // The server scopes a non-admin's task list to owned agents; ownership itself now comes from the
  // registry's `mine` probe, not from whichever registry page happened to be loaded.
  const folderCatalog = useMemo(
    () =>
      (folders ?? [])
        .filter((entry): entry is ScopeCatalogEntry & { id: string } => Boolean(entry.id))
        .map((entry) => ({
          id: entry.id,
          slug: entry.slug,
          label: entry.label,
          parentId: entry.parentId ?? null,
        })),
    [folders],
  );
  const folderOptions = useMemo(() => flattenFoldersForSelect(folderCatalog), [folderCatalog]);
  const columns = taskColumns(labels);
  const routes = manifest.manifest?.routes ?? null;
  const reviewRoute = routes?.find((route) => route.path === labels.reviewPanelHref) ?? null;
  const policyRoute = routes?.find((route) => route.path === labels.policyPanelHref) ?? null;

  useEffect(() => {
    if (registry.length > 0 && !selectedAgentId) {
      setSelectedAgentId(registry[0]!.id);
    }
  }, [registry, selectedAgentId]);

  function nextTasksPage(): void {
    if (!tasksNextCursor) return;
    void execute({ action: "nextAgentTasksPage" });
  }

  function previousTasksPage(): void {
    if (tasksCursors.length <= 1) return;
    void execute({ action: "previousAgentTasksPage" });
  }

  function nextRegistryPage(): void {
    if (!registryNextCursor) return;
    void execute({ action: "nextAgentRegistryPage" });
  }

  function previousRegistryPage(): void {
    if (registryCursors.length <= 1) return;
    void execute({ action: "previousAgentRegistryPage" });
  }

  if (loading) {
    return (
      <AdminListState
        loading
        itemCount={0}
        loadingLabel={labels.loadingLabel}
        emptyMessage={labels.emptyRegistryMessage}
      >
        {null}
      </AdminListState>
    );
  }

  return (
    <div className="space-y-6">
      {loadError ? (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center gap-2">
            <span>{loadError}</span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void execute({ action: "loadAgentsAdmin" })}
            >
              {labels.retryLabel}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      {error ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      {success ? (
        <Alert>
          <AlertDescription>{success}</AlertDescription>
        </Alert>
      ) : null}
      {mintedToken ? (
        <Alert>
          <AlertDescription className="space-y-2">
            <p className="font-medium">{labels.mintSuccessMessage}</p>
            <code className="block break-all rounded bg-muted px-2 py-1 text-xs">
              {mintedToken}
            </code>
            {mintedExpires ? (
              <p className="text-xs text-muted-foreground">
                {labels.tokenExpiresLabel}: {new Date(mintedExpires).toLocaleString()}
              </p>
            ) : null}
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void submit({ action: "clearMintedAgentToken", params: {} })}
            >
              {labels.dismissLabel}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      {/* The route-available landing entry stays visible at 0; the top-bar entry is the
          actionable-only surface (deliberate decision recorded in L134). */}
      {reviewRoute || policyRoute ? (
        <div className="flex flex-wrap gap-4 text-sm text-muted-foreground">
          {reviewRoute ? (
            <a
              href={reviewRoute.path}
              className="underline underline-offset-2 hover:text-foreground"
            >
              {labels.reviewPanelLinkLabel}
              {reviewCounts ? (
                <Badge variant="outline" className="ml-2">
                  {reviewCounts.actionable}
                </Badge>
              ) : null}
            </a>
          ) : null}
          {policyRoute ? (
            <a
              href={policyRoute.path}
              className="underline underline-offset-2 hover:text-foreground"
            >
              {labels.policyPanelLinkLabel}
            </a>
          ) : null}
        </div>
      ) : null}

      <RegistryCard
        labels={labels}
        registry={registry}
        catalog={catalog}
        slug={slug}
        setSlug={setSlug}
        label={label}
        setLabel={setLabel}
        agentType={agentType}
        setAgentType={setAgentType}
        selectedAgentId={selectedAgentId}
        setSelectedAgentId={setSelectedAgentId}
        folderSlug={folderSlug}
        setFolderSlug={setFolderSlug}
        folderCatalog={folderCatalog}
        folderOptions={folderOptions}
        registryNextCursor={registryNextCursor}
        registryCursors={registryCursors}
        loading={registryLoading}
        error={registryError ?? null}
        onRetry={() => void execute({ action: "loadAgentsAdmin" })}
        onNextRegistryPage={nextRegistryPage}
        onPreviousRegistryPage={previousRegistryPage}
      />

      <Card>
        <CardHeader>
          <CardTitle>{labels.tasksSectionTitle}</CardTitle>
          <CardDescription>{labels.tasksSectionDescription}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          {writeState === "unavailable" || writeState === "loading" ? null : !canSeeTasks ? (
            <Alert>
              <AlertDescription>{labels.tasksForbiddenLabel}</AlertDescription>
            </Alert>
          ) : (
            <AdminListState
              loading={tasksLoading}
              error={tasksError ?? null}
              itemCount={tasks.length}
              loadingLabel={labels.loadingLabel}
              retryLabel={labels.retryLabel}
              onRetry={() => void execute({ action: "loadAgentsAdmin" })}
              emptyMessage={labels.emptyTasksMessage}
              pagination={
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={tasksLoading || tasksCursors.length <= 1}
                    onClick={previousTasksPage}
                  >
                    {labels.previousLabel}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={tasksLoading || !tasksNextCursor}
                    onClick={nextTasksPage}
                  >
                    {labels.nextLabel}
                  </Button>
                </div>
              }
            >
              <DataTable columns={columns} rows={tasks} rowKey={(row) => row.id} />
            </AdminListState>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

/**
 * The page opens because the projection included it; the write scope only narrows the agent controls
 * (ADMIN-ACCESS §5.1). **One** session read for the whole panel: the wrapper owns it and passes the session to the body,
 * which used to fetch its own copy and print the ownership role message when that copy failed.
 */
export function AgentsAdminForm(props: ComponentCtx<AgentsAdminLabels>) {
  const { loading, session, retry } = useAdminSession();
  const writeState = routeAccessState("agents", loading, session);
  return (
    <AdminWriteScope state={writeState} onRetry={retry}>
      <AgentsAdminFormBody {...props} session={session} writeState={writeState} />
    </AdminWriteScope>
  );
}
