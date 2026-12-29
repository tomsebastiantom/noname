import { useActions, useStateStore, useStateValue } from "@json-render/react";
import type { WorkflowDto } from "@noname/contracts/workflows";
import { useEffect, useMemo, useRef, useState } from "react";
import { useAdminSession } from "../../../auth/admin-access";
import type { WorkflowNotice } from "../../../core/actions/workflows";
import { ADMIN_STATE } from "../../../core/admin-state";
import type { ComponentCtx } from "../../../core/components/types";
import { workflowAuthoringGate, workflowListAffordances } from "../../../core/workflows/authoring";
import {
  forkDocument,
  forkName,
  groupGeneratedWorkflows,
  manualWorkflows,
  newestVersion,
  workflowStatus,
  workflowTime,
} from "../../../core/workflows/grouping";
import { navigateApp } from "../../../platform/app-navigation";
import { AdminPageActions } from "../shared/AdminPageSlots";
import { AdminListState } from "../shared/AdminListState";
import { DataTable } from "../shared/DataTable";
import { RunHistory } from "./RunHistory";
import { ModalDialog } from "./WorkflowDialogs";
import { fillWorkflowLabel, type WorkflowsAdminLabels } from "./workflows-admin-labels";

/**
 * The workflow admin list page (identity Option A + UX revamp L1/G1, 2026-12-15).
 *
 * One row per **workflow** (never per version): the display label is a label, the immutable id is the identity. Two
 * tabs split what the operator owns from what the state machine generated; a third keeps the run history reachable.
 * Clicking a workflow is a navigation to its own editor page (`/admin/workflows/:workflowId`). Generated workflows are
 * grouped by state machine, events collapsed, read-only, with View and Copy as workflow.
 */
export function WorkflowsAdmin({ props: labels }: Readonly<ComponentCtx<WorkflowsAdminLabels>>) {
  const { execute } = useActions();
  const executeRef = useRef(execute);
  executeRef.current = execute;
  const { set } = useStateStore();
  const { session: adminSession } = useAdminSession();
  const authoring = workflowAuthoringGate(adminSession?.permissions ?? []);
  const listActions = workflowListAffordances(authoring);

  const workflows = useStateValue<WorkflowDto[] | null>(ADMIN_STATE.workflows.workflows) ?? null;
  const listNextCursor = useStateValue<string | null>(ADMIN_STATE.workflows.listNextCursor) ?? null;
  const listCursors = useStateValue<Array<string | null>>(ADMIN_STATE.workflows.listCursors) ?? [
    null,
  ];
  const loading = useStateValue<boolean>(ADMIN_STATE.workflows.loading) ?? false;
  const error = useStateValue<string | null>(ADMIN_STATE.workflows.error) ?? null;
  const notice = useStateValue<WorkflowNotice | null>(ADMIN_STATE.workflows.notice) ?? null;
  const createdWorkflowId =
    useStateValue<string | null>(ADMIN_STATE.workflows.createdWorkflowId) ?? null;
  const startedRunId = useStateValue<string | null>(ADMIN_STATE.workflows.startedRunId) ?? null;

  const [tab, setTab] = useState<"mine" | "generated" | "runs">("mine");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [copying, setCopying] = useState<WorkflowDto | null>(null);
  const [copyName, setCopyName] = useState("");
  const [runToOpen, setRunToOpen] = useState<string | null>(null);

  useEffect(() => {
    if (!createdWorkflowId) return;
    set(ADMIN_STATE.workflows.createdWorkflowId, null);
    navigateApp(`/admin/workflows/${createdWorkflowId}`);
  }, [createdWorkflowId, set]);

  useEffect(() => {
    if (!startedRunId) return;
    setRunToOpen(startedRunId);
    setTab("runs");
    set(ADMIN_STATE.workflows.startedRunId, null);
  }, [startedRunId, set]);

  const manual = useMemo(() => (workflows ? manualWorkflows(workflows) : []), [workflows]);
  const generated = useMemo(
    () => (workflows ? groupGeneratedWorkflows(workflows) : []),
    [workflows],
  );

  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return manual.filter((workflow) => {
      const summary = workflowStatus(workflow);
      if (statusFilter === "live" && summary.liveVersion === null) return false;
      if (statusFilter === "draft" && summary.liveVersion !== null) return false;
      if (statusFilter === "retired" && summary.lifecycle !== "retired") return false;
      if (!needle) return true;
      const trigger = triggerEvent(workflow);
      return workflow.name.toLowerCase().includes(needle) || trigger.toLowerCase().includes(needle);
    });
  }, [manual, search, statusFilter]);

  const openWorkflow = (workflow: WorkflowDto) => {
    navigateApp(`/admin/workflows/${workflow.id}`);
  };

  /** Next/Previous are action-owned shared CursorPager moves; no history is chosen in the component. */
  const nextWorkflowsPage = () => {
    if (!listNextCursor) return;
    void executeRef.current({ action: "nextWorkflowsPage" });
  };

  const previousWorkflowsPage = () => {
    if (listCursors.length <= 1) return;
    void executeRef.current({ action: "previousWorkflowsPage" });
  };

  const noticeText = notice?.kind === "savedDraft" ? labels.draftSavedNotice : null;
  const hasFilters = search.trim().length > 0 || statusFilter !== "";
  const clearFilters = () => {
    setSearch("");
    setStatusFilter("");
  };
  const pagerFooter = (
    <nav className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      <button
        type="button"
        className="underline disabled:opacity-40"
        disabled={listCursors.length <= 1 || loading}
        onClick={previousWorkflowsPage}
      >
        {labels.previousLabel}
      </button>
      <button
        type="button"
        className="underline disabled:opacity-40"
        disabled={listNextCursor === null || loading}
        onClick={nextWorkflowsPage}
      >
        {labels.nextPageLabel}
      </button>
    </nav>
  );

  return (
    <section className="space-y-5">
      <nav className="flex flex-wrap gap-3 border-b border-border text-sm">
        <button
          type="button"
          className={`pb-1 ${tab === "mine" ? "border-b-2 border-foreground font-medium" : "text-muted-foreground"}`}
          onClick={() => setTab("mine")}
        >
          {labels.myWorkflowsTabLabel}
        </button>
        <button
          type="button"
          className={`pb-1 ${tab === "generated" ? "border-b-2 border-foreground font-medium" : "text-muted-foreground"}`}
          onClick={() => setTab("generated")}
        >
          {labels.generatedTabLabel}
        </button>
        {listActions.canViewRuns ? (
          <button
            type="button"
            className={`pb-1 ${tab === "runs" ? "border-b-2 border-foreground font-medium" : "text-muted-foreground"}`}
            onClick={() => setTab("runs")}
          >
            {labels.runHistoryTabLabel}
          </button>
        ) : null}
      </nav>

      {error && tab !== "mine" ? <p className="text-sm text-destructive">{error}</p> : null}
      {noticeText ? <p className="text-sm text-muted-foreground">{noticeText}</p> : null}

      {tab === "runs" && listActions.canViewRuns ? (
        <RunHistory
          workflows={workflows ?? []}
          openRunId={runToOpen}
          canManageRuns={listActions.canManageRuns}
          labels={labels}
        />
      ) : tab === "generated" ? (
        <GeneratedTab
          groups={generated}
          labels={labels}
          expanded={expanded}
          canDraft={listActions.canCopy}
          onToggle={(key) => setExpanded((current) => ({ ...current, [key]: !current[key] }))}
          onView={(workflow) => navigateApp(`/admin/workflows/${workflow.id}`)}
          onCopy={(workflow) => {
            setCopying(workflow);
            setCopyName(forkName(workflow.name));
          }}
          onRefresh={() => void executeRef.current({ action: "refreshWorkflows" })}
        />
      ) : (
        <div className="space-y-4">
          <AdminPageActions>
            {listActions.canCreate ? (
              <button
                type="button"
                className="rounded border border-border px-3 py-1 text-sm"
                onClick={() => navigateApp("/admin/workflows/new")}
              >
                {labels.newWorkflowLabel}
              </button>
            ) : null}
            <button
              type="button"
              className="text-sm underline"
              onClick={() => void executeRef.current({ action: "refreshWorkflows" })}
            >
              {labels.refreshLabel}
            </button>
          </AdminPageActions>

          <div className="flex flex-wrap items-end gap-2">
            <label className="text-sm">
              <span className="block text-muted-foreground">{labels.searchLabel}</span>
              <input
                className="rounded border border-border px-2 py-1"
                value={search}
                placeholder={labels.searchWorkflowPlaceholder}
                onChange={(event) => setSearch(event.target.value)}
              />
            </label>
            <label className="text-sm">
              <span className="block text-muted-foreground">{labels.statusFilterLabel}</span>
              <select
                className="rounded border border-border px-2 py-1"
                value={statusFilter}
                onChange={(event) => setStatusFilter(event.target.value)}
              >
                <option value="">{labels.statusFilterAnyLabel}</option>
                <option value="live">{labels.statusFilterLiveLabel}</option>
                <option value="draft">{labels.statusFilterDraftLabel}</option>
                <option value="retired">{labels.statusFilterRetiredLabel}</option>
              </select>
            </label>
          </div>

          <AdminListState
            loading={loading}
            error={error}
            itemCount={visible.length}
            hasFilters={hasFilters}
            loadingLabel={labels.loadingWorkflowsLabel}
            retryLabel={labels.retryLabel}
            onRetry={() => void executeRef.current({ action: "refreshWorkflows" })}
            emptyMessage={labels.emptyWorkflowsLabel}
            emptyAction={
              listActions.canCreate ? (
                <button
                  type="button"
                  className="rounded border border-border px-3 py-1 text-sm"
                  onClick={() => navigateApp("/admin/workflows/new")}
                >
                  {labels.newWorkflowLabel}
                </button>
              ) : null
            }
            noMatchesMessage={labels.noMatchingWorkflowsLabel}
            clearFiltersLabel={labels.clearFiltersLabel}
            onClearFilters={clearFilters}
            pagination={pagerFooter}
          >
            <DataTable
              rows={visible}
              rowKey={(workflow) => workflow.id}
              columns={[
                {
                  key: "name",
                  header: labels.nameColumnHeader,
                  cell: (workflow) => (
                    <span className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        className="font-medium underline"
                        onClick={() => openWorkflow(workflow)}
                      >
                        {workflow.name}
                      </button>
                      <span className="text-xs text-muted-foreground">
                        {statusPill(workflow, labels)}
                      </span>
                    </span>
                  ),
                },
                {
                  key: "trigger",
                  header: labels.triggerColumnHeader,
                  cell: (workflow) => (
                    <span className="font-mono text-xs">{triggerEvent(workflow) || "\u2014"}</span>
                  ),
                },
                {
                  key: "live",
                  header: labels.liveVersionColumnHeader,
                  cell: (workflow) => {
                    const summary = workflowStatus(workflow);
                    return summary.liveVersion !== null
                      ? fillWorkflowLabel(labels.liveVersionTemplate, {
                          version: summary.liveVersion,
                        })
                      : labels.noLiveVersionLabel;
                  },
                },
                {
                  key: "draft",
                  header: labels.draftColumnHeader,
                  cell: (workflow) => {
                    const summary = workflowStatus(workflow);
                    return summary.draftVersion !== null
                      ? fillWorkflowLabel(labels.versionLabelTemplate, {
                          version: summary.draftVersion,
                        })
                      : labels.noDraftLabel;
                  },
                },
                {
                  key: "updated",
                  header: labels.lastEditedColumnHeader,
                  cell: (workflow) => (
                    <span className="text-xs text-muted-foreground">
                      {workflowTime(workflow.updatedAt)}
                    </span>
                  ),
                },
                {
                  key: "open",
                  header: labels.openWorkflowLabel,
                  cell: (workflow) => (
                    <button
                      type="button"
                      className="text-xs underline"
                      onClick={() => openWorkflow(workflow)}
                    >
                      {labels.openWorkflowLabel}
                    </button>
                  ),
                },
              ]}
            />
          </AdminListState>
        </div>
      )}

      {tab === "generated" ? pagerFooter : null}

      {copying && listActions.canCopy ? (
        <ModalDialog
          title={fillWorkflowLabel(labels.copyDialogTitleTemplate, { name: copying.name })}
          labels={labels}
          onClose={() => setCopying(null)}
          footer={
            <>
              <button
                type="button"
                className="rounded border border-border px-3 py-1 text-sm"
                onClick={() => setCopying(null)}
              >
                {labels.dialogCancelLabel}
              </button>
              <button
                type="button"
                className="rounded border border-border px-3 py-1 text-sm"
                disabled={!copyName.trim()}
                onClick={() => {
                  const source = newestVersion(copying);
                  if (source) {
                    void executeRef.current({
                      action: "createWorkflow",
                      params: { document: forkDocument(source.document, copyName.trim()) },
                    });
                  }
                  setCopying(null);
                }}
              >
                {labels.copyConfirmLabel}
              </button>
            </>
          }
        >
          <p className="mb-2 text-xs text-muted-foreground">{labels.copyDialogHint}</p>
          <label className="block text-sm">
            <span className="block text-muted-foreground">{labels.copyNameLabel}</span>
            <input
              className="mt-1 w-full rounded border border-border px-2 py-1 text-sm"
              value={copyName}
              onChange={(event) => setCopyName(event.target.value)}
            />
          </label>
          <p className="mt-1 text-xs text-muted-foreground">{labels.duplicateNameHint}</p>
        </ModalDialog>
      ) : null}
    </section>
  );
}

/** The trigger event of a workflow: its newest version's document carries the authored trigger. */
export function triggerEvent(workflow: WorkflowDto): string {
  const document = newestVersion(workflow)?.document;
  const trigger = document?.trigger;
  return typeof trigger === "object" &&
    trigger !== null &&
    typeof (trigger as { event?: unknown }).event === "string"
    ? (trigger as { event: string }).event
    : "";
}

/** The human status of a workflow (not a version): Live v3 · draft v4, Draft, Retired. */
export function statusPill(workflow: WorkflowDto, labels: WorkflowsAdminLabels): string {
  const summary = workflowStatus(workflow);
  if (summary.lifecycle === "live-with-draft") {
    return fillWorkflowLabel(labels.liveWithDraftTemplate, {
      live: summary.liveVersion ?? 0,
      draft: summary.draftVersion ?? 0,
    });
  }
  if (summary.lifecycle === "live" && summary.liveVersion !== null) {
    return fillWorkflowLabel(labels.liveVersionTemplate, { version: summary.liveVersion });
  }
  if (summary.lifecycle === "draft") return labels.draftOnlyLabel;
  return labels.retiredStatusLabel;
}

function GeneratedTab({
  groups,
  labels,
  expanded,
  canDraft,
  onToggle,
  onView,
  onCopy,
  onRefresh,
}: {
  groups: ReturnType<typeof groupGeneratedWorkflows>;
  labels: WorkflowsAdminLabels;
  expanded: Record<string, boolean>;
  canDraft: boolean;
  onToggle: (key: string) => void;
  onView: (workflow: WorkflowDto) => void;
  onCopy: (workflow: WorkflowDto) => void;
  onRefresh: () => void;
}) {
  return (
    <div className="space-y-4">
      <p className="text-xs text-muted-foreground">{labels.generatedGroupsDescription}</p>
      <button type="button" className="text-sm underline" onClick={onRefresh}>
        {labels.refreshLabel}
      </button>
      {groups.length === 0 ? (
        <p className="text-sm text-muted-foreground">{labels.generatedGroupEmptyLabel}</p>
      ) : (
        <ul className="space-y-2">
          {groups.map((group) => {
            const open = expanded[group.stateMachine] ?? false;
            return (
              <li key={group.stateMachine} className="rounded border border-border p-2">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <button
                    type="button"
                    aria-expanded={open}
                    className="font-medium"
                    onClick={() => onToggle(group.stateMachine)}
                  >
                    {fillWorkflowLabel(labels.generatedMachineSummaryTemplate, {
                      stateMachine: group.stateMachine,
                      version: group.stateMachineVersion,
                      count: group.events.length,
                    })}
                  </button>
                  <span className="ml-auto text-xs text-muted-foreground">
                    {labels.readonlyLabel}
                  </span>
                </div>
                {open ? (
                  <ul className="mt-1 space-y-1 text-xs">
                    {group.events.map((entry) => (
                      <li
                        key={entry.workflow.id}
                        className="flex flex-wrap items-center gap-2 rounded border border-border/60 px-2 py-1"
                      >
                        <span className="font-mono">{entry.event}</span>
                        <span className="text-muted-foreground">{entry.workflow.name}</span>
                        <span className="text-muted-foreground">
                          {statusPill(entry.workflow, labels)}
                        </span>
                        <span className="ml-auto space-x-2">
                          <button
                            type="button"
                            className="underline"
                            onClick={() => onView(entry.workflow)}
                          >
                            {labels.viewLabel}
                          </button>
                          {canDraft ? (
                            <button
                              type="button"
                              className="underline"
                              onClick={() => onCopy(entry.workflow)}
                            >
                              {labels.copyAsWorkflowLabel}
                            </button>
                          ) : null}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-1 text-xs text-muted-foreground">
                    {fillWorkflowLabel(labels.collapsedEventsTemplate, {
                      count: group.events.length,
                    })}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
