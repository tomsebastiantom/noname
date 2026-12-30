import { useActions, useStateValue } from "@json-render/react";
import { useMemo } from "react";
import { useAdminSession } from "../../../auth/admin-access";
import type { AgentTask } from "../../../auth/agents";
import { PERMISSIONS, sessionHasPermission } from "../../../auth/team-users";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Button } from "../../../components/ui/button";
import { ADMIN_STATE } from "../../../core/admin-state";
import { useMountAction } from "../../../core/components/MountAction";
import type { ComponentCtx } from "../../../core/components/types";
import { useAppQueryParam } from "../../../platform/app-url-state";
import { AdminWriteStateNotice } from "../shared/AdminWriteScope";
import { AdminListState } from "../shared/AdminListState";
import { DataTable } from "../shared/DataTable";
import type { AgentRunHistoryLabels } from "./agent-run-history-labels";
import { taskColumns } from "./task-columns";

/**
 * Run history and the read-only waiting-for-approval finder. The filter changes only which runs are listed;
 * decisions stay in the run, where the grouped call, arguments and target are visible.
 */
export function AgentRunHistory({ props }: ComponentCtx<AgentRunHistoryLabels>) {
  const labels = props;
  const { execute } = useActions();
  const { loading: sessionLoading, session, retry } = useAdminSession();
  const [status, setStatus] = useAppQueryParam("status", {
    normalize: (value) => (value === "awaiting_approval" ? "awaiting_approval" : null),
  });
  const waitingOnly = status === "awaiting_approval";
  const loadParams = useMemo(
    () => (waitingOnly ? { status: "awaiting_approval" as const } : {}),
    [waitingOnly],
  );
  useMountAction("loadAgentRunHistory", loadParams);

  const tasks = (useStateValue(ADMIN_STATE.agents.tasks) as AgentTask[] | undefined) ?? [];
  const tasksLoading =
    (useStateValue(ADMIN_STATE.agents.tasksLoading) as boolean | undefined) ?? true;
  const tasksError = useStateValue(ADMIN_STATE.agents.tasksError) as string | null | undefined;
  const tasksNextCursor = useStateValue(ADMIN_STATE.agents.tasksNextCursor) as
    string | null | undefined;
  const tasksCursors = (useStateValue(ADMIN_STATE.agents.tasksCursors) as
    Array<string | null> | undefined) ?? [null];
  const hasOwnedAgents =
    (useStateValue(ADMIN_STATE.agents.hasOwnedAgents) as boolean | undefined) ?? false;
  const agentsLoading = (useStateValue(ADMIN_STATE.agents.loading) as boolean | undefined) ?? true;
  const agentsError = useStateValue(ADMIN_STATE.agents.error) as string | null | undefined;
  const registryError = useStateValue(ADMIN_STATE.agents.registryError) as
    string | null | undefined;
  const canManageAllTasks = sessionHasPermission(session, PERMISSIONS.AGENT_MANAGE);
  const probePending = !canManageAllTasks && agentsLoading;
  const probeError = !canManageAllTasks ? (agentsError ?? registryError) : null;
  const canSeeTasks = canManageAllTasks || hasOwnedAgents;
  const columns = taskColumns(labels);

  function nextPage(): void {
    if (!tasksNextCursor) return;
    void execute({ action: "nextAgentTasksPage" });
  }

  function previousPage(): void {
    if (tasksCursors.length <= 1) return;
    void execute({ action: "previousAgentTasksPage" });
  }

  return (
    <div className="space-y-6">
      <div
        className="flex flex-wrap items-center gap-2"
        role="group"
        aria-label={labels.filterAriaLabel}
      >
        <Button
          type="button"
          size="sm"
          variant={waitingOnly ? "outline" : "secondary"}
          aria-pressed={!waitingOnly}
          onClick={() => setStatus(null, { replace: true })}
        >
          {labels.allRunsFilterLabel}
        </Button>
        <Button
          type="button"
          size="sm"
          variant={waitingOnly ? "secondary" : "outline"}
          aria-pressed={waitingOnly}
          onClick={() => setStatus("awaiting_approval", { replace: true })}
        >
          {labels.waitingForApprovalFilterLabel}
        </Button>
      </div>
      {waitingOnly ? (
        <p className="text-sm text-muted-foreground">{labels.waitingFilterDescription}</p>
      ) : null}

      {sessionLoading ? (
        <p className="text-sm text-muted-foreground">{labels.loadingLabel}</p>
      ) : session === null ? (
        <AdminWriteStateNotice state="unavailable" onRetry={retry} />
      ) : probePending ? (
        <p className="text-sm text-muted-foreground">{labels.loadingLabel}</p>
      ) : probeError ? (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center gap-3">
            <span>
              {labels.probeErrorLabel} {probeError}
            </span>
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
      ) : !canSeeTasks ? (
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
          onRetry={() => void execute({ action: "loadAgentRunHistory", params: loadParams })}
          emptyMessage={waitingOnly ? labels.filteredEmptyTasksMessage : labels.emptyTasksMessage}
          pagination={
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={tasksLoading || tasksCursors.length <= 1}
                onClick={previousPage}
              >
                {labels.previousLabel}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={tasksLoading || !tasksNextCursor}
                onClick={nextPage}
              >
                {labels.nextLabel}
              </Button>
            </div>
          }
        >
          <DataTable columns={columns} rows={tasks} rowKey={(row) => row.id} />
        </AdminListState>
      )}
    </div>
  );
}
