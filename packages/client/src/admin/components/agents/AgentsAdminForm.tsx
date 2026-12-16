import { useActions, useStateValue } from "@json-render/react";
import { useEffect, useMemo, useState } from "react";
import {
  type AdminAccessState,
  routeAccessState,
  useAdminSession,
} from "../../../auth/admin-access";
import type { AgentBudgetStatus, AgentTask, RegisteredAgent } from "../../../auth/agents";
import type { ScopeCatalogEntry } from "../../../auth/document-scope";
import {
  type AuthSessionStatus,
  PERMISSIONS,
  sessionHasPermission,
} from "../../../auth/team-users";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Button } from "../../../components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "../../../components/ui/card";
import { Input } from "../../../components/ui/input";
import { ADMIN_STATE } from "../../../core/admin-state";
import { useMountAction } from "../../../core/components/MountAction";
import type { ComponentCtx } from "../../../core/components/types";
import { mergeCatalogError, useCatalogSubmit } from "../../../core/use-catalog-submit";
import { flattenFoldersForSelect } from "../../folder-tree";
import { AdminWriteScope } from "../shared/AdminWriteScope";
import { DataTable } from "../shared/DataTable";
import type { AgentsAdminLabels } from "./agents-admin-labels";
import { CreateTaskForm } from "./create-task-form";
import { parseOrchestrateOutput } from "./orchestrate-output";
import { RegistryCard } from "./registry-card";
import { taskColumns } from "./task-columns";
import { TaskDetail } from "./task-detail";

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

  useMountAction("loadAgentsAdmin");
  useMountAction("loadAgentBudget");
  useMountAction("listScopeCollections");

  // SRV-EX-09: the spend situation and the policy editor. Loaded once on mount; saved field by field.
  const budget = useStateValue(ADMIN_STATE.agents.budget) as AgentBudgetStatus | null | undefined;
  const budgetSaved =
    (useStateValue(ADMIN_STATE.agents.budgetSaved) as boolean | undefined) ?? false;
  const [budgetDraft, setBudgetDraft] = useState<Partial<AgentBudgetStatus["policy"]>>({});

  const registry =
    (useStateValue(ADMIN_STATE.agents.registry) as RegisteredAgent[] | undefined) ?? [];
  const tasks = (useStateValue(ADMIN_STATE.agents.tasks) as AgentTask[] | undefined) ?? [];
  const tasksNextCursor = useStateValue(ADMIN_STATE.agents.tasksNextCursor) as
    | string
    | null
    | undefined;
  const tasksCursors =
    (useStateValue(ADMIN_STATE.agents.tasksCursors) as Array<string | null> | undefined) ?? [null];
  const registryNextCursor = useStateValue(ADMIN_STATE.agents.registryNextCursor) as
    | string
    | null
    | undefined;
  const registryCursors =
    (useStateValue(ADMIN_STATE.agents.registryCursors) as Array<string | null> | undefined) ??
    [null];
  // Server-scoped one-row probe: a non-admin with no owned agent gets the ownership notice.
  const hasOwnedAgents =
    (useStateValue(ADMIN_STATE.agents.hasOwnedAgents) as boolean | undefined) ?? false;
  const loading = (useStateValue(ADMIN_STATE.agents.loading) as boolean | undefined) ?? true;
  const loadError = useStateValue(ADMIN_STATE.agents.error) as string | null | undefined;
  const mintedToken = useStateValue(ADMIN_STATE.agents.mintedToken) as string | null | undefined;
  const mintedExpires = useStateValue(ADMIN_STATE.agents.mintedTokenExpiresAt) as
    | string
    | null
    | undefined;
  const selectedTaskId = useStateValue(ADMIN_STATE.agents.selectedTaskId) as
    | string
    | null
    | undefined;
  const selectedTaskDetail = useStateValue(ADMIN_STATE.agents.selectedTaskDetail) as
    | AgentTask
    | null
    | undefined;

  const folders =
    (useStateValue(ADMIN_STATE.scope.collections) as ScopeCatalogEntry[] | undefined) ?? [];
  const [slug, setSlug] = useState("");
  const [label, setLabel] = useState("");
  const [selectedAgentId, setSelectedAgentId] = useState<string>("");
  const [folderSlug, setFolderSlug] = useState("");
  const [taskPrompt, setTaskPrompt] = useState("");
  const [taskAgentId, setTaskAgentId] = useState("");

  const canManageAllTasks = sessionHasPermission(session, PERMISSIONS.AGENT_MANAGE);
  const ownedAgentIds = useMemo(
    () =>
      new Set(
        registry.filter((agent) => agent.ownerUserId === session?.userId).map((agent) => agent.id),
      ),
    [registry, session?.userId],
  );
  const canSeeTasks = canManageAllTasks || hasOwnedAgents;
  const canCreateTask = canSeeTasks;
  const creatableAgents = useMemo(
    () => (canManageAllTasks ? registry : registry.filter((agent) => ownedAgentIds.has(agent.id))),
    [canManageAllTasks, registry, ownedAgentIds],
  );
  // The server scopes a non-admin's task list to owned agents; ownership itself now comes from the
  // registry's `mine` probe, not from whichever registry page happened to be loaded.
  const canReviewTask = (_task: AgentTask): boolean => canSeeTasks;
  const folderCatalog = useMemo(
    () =>
      folders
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
  const orchestrateOutput = useMemo(
    () =>
      selectedTaskDetail?.type === "orchestrate"
        ? parseOrchestrateOutput(selectedTaskDetail.output)
        : null,
    [selectedTaskDetail],
  );
  const columns = taskColumns({
    labels,
    catalog,
    selectedTaskId,
    execute,
    canReviewTask,
  });

  useEffect(() => {
    if (registry.length > 0 && !selectedAgentId) {
      setSelectedAgentId(registry[0]!.id);
    }
  }, [registry, selectedAgentId]);

  useEffect(() => {
    if (creatableAgents.length > 0 && !taskAgentId) {
      setTaskAgentId(creatableAgents[0]!.id);
    }
  }, [creatableAgents, taskAgentId]);

  useEffect(() => {
    const status = selectedTaskDetail?.status;
    if (!selectedTaskId || (status !== "pending" && status !== "running")) return;
    const timer = window.setInterval(() => {
      void execute({ action: "loadAgentTaskDetail", params: { taskId: selectedTaskId } });
    }, 2000);
    return () => window.clearInterval(timer);
  }, [execute, selectedTaskDetail?.status, selectedTaskId]);

  function nextTasksPage(): void {
    if (!tasksNextCursor) return;
    void execute({
      action: "loadAgentsAdmin",
      params: {
        cursor: tasksNextCursor,
        cursors: [...tasksCursors, tasksNextCursor],
        registryCursor: registryCursors[registryCursors.length - 1] ?? null,
        registryCursors,
      },
    });
  }

  function previousTasksPage(): void {
    if (tasksCursors.length <= 1) return;
    const history = tasksCursors.slice(0, -1);
    void execute({
      action: "loadAgentsAdmin",
      params: {
        cursor: history[history.length - 1] ?? null,
        cursors: history,
        registryCursor: registryCursors[registryCursors.length - 1] ?? null,
        registryCursors,
      },
    });
  }

  function nextRegistryPage(): void {
    if (!registryNextCursor) return;
    void execute({
      action: "loadAgentsAdmin",
      params: {
        cursor: tasksCursors[tasksCursors.length - 1] ?? null,
        cursors: tasksCursors,
        registryCursor: registryNextCursor,
        registryCursors: [...registryCursors, registryNextCursor],
      },
    });
  }

  function previousRegistryPage(): void {
    if (registryCursors.length <= 1) return;
    const history = registryCursors.slice(0, -1);
    void execute({
      action: "loadAgentsAdmin",
      params: {
        cursor: tasksCursors[tasksCursors.length - 1] ?? null,
        cursors: tasksCursors,
        registryCursor: history[history.length - 1] ?? null,
        registryCursors: history,
      },
    });
  }

  if (loading) {
    return <p className="text-sm text-muted-foreground">{labels.loadingLabel}</p>;
  }

  return (
    <div className="space-y-6">
      {loadError ? (
        <Alert variant="destructive">
          <AlertDescription>{loadError}</AlertDescription>
        </Alert>
      ) : null}
      {error ? (
        <Alert variant="destructive">
          <AlertDescription>{mergeCatalogError(error, loadError)}</AlertDescription>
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

      <p className="flex flex-wrap gap-4 text-sm text-muted-foreground">
        <a
          href={labels.reviewPanelHref}
          className="underline underline-offset-2 hover:text-foreground"
        >
          {labels.reviewPanelLinkLabel}
        </a>
        <a
          href={labels.policyPanelHref}
          className="underline underline-offset-2 hover:text-foreground"
        >
          {labels.policyPanelLinkLabel}
        </a>
      </p>

      <RegistryCard
        labels={labels}
        registry={registry}
        catalog={catalog}
        slug={slug}
        setSlug={setSlug}
        label={label}
        setLabel={setLabel}
        selectedAgentId={selectedAgentId}
        setSelectedAgentId={setSelectedAgentId}
        folderSlug={folderSlug}
        setFolderSlug={setFolderSlug}
        folderCatalog={folderCatalog}
        folderOptions={folderOptions}
        registryNextCursor={registryNextCursor}
        registryCursors={registryCursors}
        loading={loading}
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
            <>
              {canCreateTask && creatableAgents.length > 0 ? (
                <CreateTaskForm
                  labels={labels}
                  catalog={catalog}
                  creatableAgents={creatableAgents}
                  taskPrompt={taskPrompt}
                  setTaskPrompt={setTaskPrompt}
                  taskAgentId={taskAgentId}
                  setTaskAgentId={setTaskAgentId}
                />
              ) : null}

              <DataTable
                columns={columns}
                rows={tasks}
                rowKey={(row) => row.id}
                emptyMessage={labels.emptyTasksMessage}
              />
              {tasks.length > 0 || tasksCursors.length > 1 ? (
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={loading || tasksCursors.length <= 1}
                    onClick={previousTasksPage}
                  >
                    {labels.previousLabel}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={loading || !tasksNextCursor}
                    onClick={nextTasksPage}
                  >
                    {labels.nextLabel}
                  </Button>
                </div>
              ) : null}

              {selectedTaskDetail ? (
                <TaskDetail
                  labels={labels}
                  selectedTaskDetail={selectedTaskDetail}
                  orchestrateOutput={orchestrateOutput}
                  execute={execute}
                />
              ) : null}
            </>
          )}
          <CardContent className="space-y-4 pt-0">
            <div className="space-y-2">
              <h4 className="text-sm font-medium">{labels.budgetSectionTitle}</h4>
              <p className="text-sm text-muted-foreground">
                {labels.budgetSpendLabel}: {budget ? budget.spend.toLocaleString() : "—"} /{" "}
                {budget ? budget.policy.monthlyBudget.toLocaleString() : "—"} ·{" "}
                {budget?.state ?? ""}
              </p>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <label htmlFor="budget-monthly" className="space-y-1 text-sm">
                <span>{labels.budgetBudgetLabel}</span>
                <Input
                  type="number"
                  value={budgetDraft.monthlyBudget ?? budget?.policy.monthlyBudget ?? ""}
                  onChange={(event) =>
                    setBudgetDraft({ ...budgetDraft, monthlyBudget: Number(event.target.value) })
                  }
                />
              </label>
              <label htmlFor="budget-run-ceiling" className="space-y-1 text-sm">
                <span>{labels.budgetRunCeilingLabel}</span>
                <Input
                  type="number"
                  value={budgetDraft.runCeiling ?? budget?.policy.runCeiling ?? ""}
                  onChange={(event) =>
                    setBudgetDraft({ ...budgetDraft, runCeiling: Number(event.target.value) })
                  }
                />
              </label>
              <label htmlFor="budget-warn" className="space-y-1 text-sm">
                <span>{labels.budgetWarnLabel}</span>
                <Input
                  type="number"
                  value={budgetDraft.warnAtPercent ?? budget?.policy.warnAtPercent ?? ""}
                  onChange={(event) =>
                    setBudgetDraft({ ...budgetDraft, warnAtPercent: Number(event.target.value) })
                  }
                />
              </label>
              <label htmlFor="budget-inflight" className="space-y-1 text-sm">
                <span>{labels.budgetInflightLabel}</span>
                <select
                  className="h-9 rounded-md border bg-background px-2 text-sm"
                  value={
                    budgetDraft.inflightOnExhaustion ??
                    budget?.policy.inflightOnExhaustion ??
                    "stop"
                  }
                  onChange={(event) =>
                    setBudgetDraft({
                      ...budgetDraft,
                      inflightOnExhaustion: event.target.value as "stop" | "finish",
                    })
                  }
                >
                  <option value="stop">{labels.budgetInflightStopLabel}</option>
                  <option value="finish">{labels.budgetInflightFinishLabel}</option>
                </select>
              </label>
            </div>
            <div className="flex items-center gap-3">
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  void submit({ action: "saveAgentBudget", params: { policy: budgetDraft } });
                }}
              >
                {labels.budgetSaveLabel}
              </Button>
              {budgetSaved ? (
                <span className="text-xs text-muted-foreground">{labels.budgetSavedLabel}</span>
              ) : null}
            </div>
          </CardContent>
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
