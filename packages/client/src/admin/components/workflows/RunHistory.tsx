import { useActions, useStateStore, useStateValue } from "@json-render/react";
import {
  WORKFLOW_RUN_STATUSES,
  type WorkflowDocumentDto,
  type WorkflowDto,
  type WorkflowRunDto,
  type WorkflowRunSummaryDto,
  type WorkflowRunViewDto,
} from "@noname/contracts/workflows";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { WorkflowRunNotice } from "../../../core/actions/workflows";
import { ADMIN_STATE } from "../../../core/admin-state";
import { workflowTime } from "../../../core/workflows/grouping";
import { isMissingRoute, loadWorkflow, loadWorkflowRuns } from "../../../core/workflows/wire";
import { formatApiError } from "../../../lib/api";
import { CursorPager } from "../../../lib/pagination";
import { navigateApp } from "../../../platform/app-navigation";
import { AdminListState } from "../shared/AdminListState";
import { DataTable } from "../shared/DataTable";
import {
  definitionForRun,
  describeExportExpiry,
  describeRunEvent,
  parkDescription,
  parkedSubWorkflow,
  runStatusTone,
  STATUS_TONE_CLASS,
  skippedSends,
  stepFactRows,
  stepStateLabel,
  stepTableCaption,
} from "./runs";
import { fillWorkflowLabel, type RunHistoryLabels } from "./workflows-admin-labels";

/**
 * Run history, and the four questions an operator opens a run to answer (RFC-WORKFLOW-001 §8):
 * what happened (the timeline), what each step produced (facts), why nothing was sent (`send_skipped`), and why it is
 * parked (`next_step_at` / the awaited event).
 *
 * The run list calls `GET /api/workflows/runs`, which is a declared handoff and not mounted at this revision. That is
 * shown as its own state with the exact route to add — plus an "open a run by id" field, so a run started through the
 * API can still be inspected here before the list endpoint lands.
 */

export interface RunHistoryProps {
  /** One row per workflow (id, label, versions newest first): the filter is by id, never by label. */
  workflows: WorkflowDto[];
  /** A run to open (e.g. one the workflow editor just started). */
  openRunId?: string | null;
  /** Resume/Cancel a run (`runtime:define`); reading a run needs only `runtime:read`. */
  canManageRuns: boolean;
  labels: RunHistoryLabels;
}

/** Every version row of every workflow, for the pinned-definition lookup (a run pins a version row's id). */
export function versionRowsOf(workflows: WorkflowDto[]): WorkflowDocumentDto[] {
  return workflows.flatMap((workflow) => workflow.versions);
}

function localTime(iso: string | null): string {
  return iso ? workflowTime(iso) : "—";
}

function RunStatus({ run }: Readonly<{ run: WorkflowRunDto }>) {
  return (
    <span className={`font-medium ${STATUS_TONE_CLASS[runStatusTone(run.status)]}`}>
      {run.status}
    </span>
  );
}

const PAGE_SIZE = 50;

/** The applied run-list filters (the pager's query identity; limit lives on the pager). */
interface RunFilters {
  workflowId?: string;
  status?: string;
}

export function RunHistory({
  workflows,
  openRunId,
  canManageRuns,
  labels,
}: Readonly<RunHistoryProps>) {
  const { execute } = useActions();
  const { set: setAdminState } = useStateStore();
  const setAdminStateRef = useRef(setAdminState);
  setAdminStateRef.current = setAdminState;
  const executeRef = useRef(execute);
  executeRef.current = execute;
  const detail = useStateValue<WorkflowRunViewDto | null>(ADMIN_STATE.workflows.runDetail) ?? null;
  const detailError = useStateValue<string | null>(ADMIN_STATE.workflows.runDetailError) ?? null;
  const detailLoading = useStateValue<boolean>(ADMIN_STATE.workflows.runDetailLoading) ?? false;
  const parkedChild = detail?.run.status === "waiting" ? parkedSubWorkflow(detail.events) : null;
  const runNotice =
    useStateValue<WorkflowRunNotice | null>(ADMIN_STATE.workflows.runNotice) ?? null;
  const [workflowId, setWorkflowId] = useState("");
  const [workflowIdFilter, setWorkflowIdFilter] = useState("");
  const [status, setStatus] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [runIdInput, setRunIdInput] = useState("");
  /**
   * A run can belong to a workflow that is not on the currently loaded workflow-list page.
   * Read that one workflow by id so its filter option and pinned definition remain available;
   * never walk the workflow pages to rebuild an unbounded list in the browser.
   */
  const [detailWorkflow, setDetailWorkflow] = useState<WorkflowDto | null>(null);
  const availableWorkflows = useMemo(() => {
    const byId = new Map<string, WorkflowDto>();
    for (const workflow of workflows) byId.set(workflow.id, workflow);
    if (detailWorkflow) byId.set(detailWorkflow.id, detailWorkflow);
    return [...byId.values()];
  }, [workflows, detailWorkflow]);
  const definitions = versionRowsOf(availableWorkflows);

  const query = useMemo<RunFilters>(
    () => ({
      ...(workflowIdFilter ? { workflowId: workflowIdFilter } : {}),
      ...(statusFilter ? { status: statusFilter } : {}),
    }),
    [workflowIdFilter, statusFilter],
  );

  // The shared pager owns first-page/next/previous cursor history, filter resets and stale-response
  // discard. The wire call builds `limit`+`cursor` with the shared URL builder and parses the page.
  const pagerRef = useRef<CursorPager<WorkflowRunSummaryDto, RunFilters> | null>(null);
  if (pagerRef.current === null) {
    pagerRef.current = new CursorPager<WorkflowRunSummaryDto, RunFilters>({
      query: {},
      limit: PAGE_SIZE,
      fetchPage: ({ query: filters, cursor, limit, signal }) =>
        loadWorkflowRuns(
          {
            ...filters,
            ...(limit !== undefined ? { limit } : {}),
            ...(cursor !== null ? { cursor } : {}),
          },
          { signal },
        ),
    });
  }
  const pager = pagerRef.current;
  const subscribe = useCallback((listener: () => void) => pager.subscribe(listener), [pager]);
  const getSnapshot = useCallback(() => pager.getState(), [pager]);
  const pageState = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const missing = pageState.error !== null && isMissingRoute(pageState.error);
  const error = pageState.error !== null && !missing ? formatApiError(pageState.error) : null;
  const loading = pageState.loading;
  const hasFilters = Boolean(workflowIdFilter || statusFilter);
  const clearFilters = () => {
    setWorkflowId("");
    setWorkflowIdFilter("");
    setStatus("");
    setStatusFilter("");
  };

  // First load, and only the new first page when the applied filters change.
  useEffect(() => {
    void pager.setQuery(query);
  }, [pager, query]);
  useEffect(() => () => pager.dispose(), [pager]);

  useEffect(() => {
    if (!detail) return;
    const targetId = detail.run.workflowId;
    if (availableWorkflows.some((workflow) => workflow.id === targetId)) return;
    let active = true;
    void loadWorkflow(targetId)
      .then((loaded) => {
        if (active) setDetailWorkflow(loaded);
      })
      .catch(() => {
        // The run stays readable from its recorded events/facts when the definition lookup fails.
      });
    return () => {
      active = false;
    };
  }, [detail, availableWorkflows]);

  // Mirror the typed page and its loading/error state into the shared admin state for other readers.
  useEffect(() => {
    const setState = setAdminStateRef.current;
    const pageError = pageState.error;
    const pageMissing = pageError !== null && isMissingRoute(pageError);
    setState(
      ADMIN_STATE.workflows.runs,
      pageError !== null && pageState.items.length === 0
        ? null
        : { items: [...pageState.items], nextCursor: pageState.nextCursor },
    );
    setState(ADMIN_STATE.workflows.runsLoading, pageState.loading);
    setState(ADMIN_STATE.workflows.runsMissing, pageMissing);
    setState(
      ADMIN_STATE.workflows.runsError,
      pageError !== null && !pageMissing ? formatApiError(pageError) : null,
    );
  }, [pageState]);

  const openRun = (id: string) => {
    const trimmed = id.trim();
    if (!trimmed) return;
    void executeRef.current({ action: "loadWorkflowRun", params: { id: trimmed } });
  };

  useEffect(() => {
    if (!openRunId) return;
    void executeRef.current({ action: "loadWorkflowRun", params: { id: openRunId.trim() } });
  }, [openRunId]);

  const act = async (id: string, action: "resume" | "cancel") => {
    await executeRef.current({
      action: action === "resume" ? "resumeWorkflowRun" : "cancelWorkflowRun",
      params: { id },
    });
    await pager.reload();
  };

  const now = new Date();
  const selectedDefinition = detail ? definitionForRun(definitions, detail.run) : null;
  // §8: a run keeps the name frozen on its pinned version, but the operator follows the workflow it belongs to by id.
  const currentWorkflow = detail
    ? (availableWorkflows.find((workflow) => workflow.id === detail.run.workflowId) ?? null)
    : null;
  const factRows = detail
    ? stepFactRows(selectedDefinition, detail.run, labels, detail.events)
    : [];
  const skipped = detail ? skippedSends(detail, labels) : [];

  return (
    <section className="space-y-4">
      <header>
        <h2 className="text-base font-semibold">{labels.runHistoryTitle}</h2>
        <p className="text-sm text-muted-foreground">{labels.runHistoryDescription}</p>
      </header>

      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (workflowId === workflowIdFilter && status === statusFilter) {
            void pager.loadFirst();
          } else {
            setWorkflowIdFilter(workflowId);
            setStatusFilter(status);
          }
        }}
      >
        <label className="text-sm">
          <span className="block text-muted-foreground">{labels.workflowFilterLabel}</span>
          <select
            className="rounded border border-border px-2 py-1"
            value={workflowId}
            onChange={(event) => setWorkflowId(event.target.value)}
          >
            <option value="">{labels.anyWorkflowOptionLabel}</option>
            {availableWorkflows.map((workflow) => (
              <option key={workflow.id} value={workflow.id}>
                {workflow.name}
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm">
          <span className="block text-muted-foreground">{labels.statusFilterLabel}</span>
          <select
            className="rounded border border-border px-2 py-1"
            value={status}
            onChange={(event) => setStatus(event.target.value)}
          >
            <option value="">{labels.anyOptionLabel}</option>
            {WORKFLOW_RUN_STATUSES.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" className="rounded border border-border px-3 py-1 text-sm">
          {labels.applyLabel}
        </button>
        <button type="button" className="text-sm underline" onClick={() => void pager.reload()}>
          {loading ? labels.refreshingLabel : labels.refreshLabel}
        </button>
      </form>

      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void openRun(runIdInput);
        }}
      >
        <label className="text-sm">
          <span className="block text-muted-foreground">{labels.openRunByIdLabel}</span>
          <input
            className="w-72 rounded border border-border px-2 py-1 font-mono text-xs"
            value={runIdInput}
            onChange={(event) => setRunIdInput(event.target.value)}
            placeholder={labels.openRunIdPlaceholder}
          />
        </label>
        <button type="submit" className="rounded border border-border px-3 py-1 text-sm">
          {labels.openLabel}
        </button>
      </form>

      {missing ? (
        <div className="rounded border border-amber-600/40 bg-amber-50 p-3 text-sm">
          <p className="font-medium">{labels.missingRunListTitle}</p>
          <p className="mt-1 text-muted-foreground">{labels.missingRunListDescription}</p>
        </div>
      ) : (
        <AdminListState
          loading={loading}
          error={error}
          itemCount={pageState.items.length}
          hasFilters={hasFilters}
          loadingLabel={labels.loadingRunsLabel}
          retryLabel={labels.retryLabel}
          onRetry={() => void pager.loadFirst()}
          emptyMessage={labels.noRunsLabel}
          noMatchesMessage={labels.noMatchingRunsLabel}
          clearFiltersLabel={labels.clearFiltersLabel}
          onClearFilters={clearFilters}
          pagination={
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <button
                type="button"
                className="underline disabled:opacity-40"
                disabled={pageState.previousCursors.length === 0 || loading}
                onClick={() => void pager.previous()}
              >
                {labels.previousLabel}
              </button>
              <button
                type="button"
                className="underline disabled:opacity-40"
                disabled={pageState.nextCursor === null || loading}
                onClick={() => void pager.next()}
              >
                {labels.nextPageLabel}
              </button>
            </div>
          }
        >
          <DataTable
            rows={[...pageState.items]}
            rowKey={(run) => run.id}
            columns={[
              {
                key: "status",
                header: labels.statusColumnHeader,
                cell: (run) => (
                  <span className={STATUS_TONE_CLASS[runStatusTone(run.status)]}>{run.status}</span>
                ),
              },
              {
                key: "workflow",
                header: labels.workflowColumnHeader,
                cell: (run) => (
                  <>
                    {run.name} <span className="text-xs text-muted-foreground">v{run.version}</span>
                    {run.error ? <p className="text-xs text-destructive">{run.error}</p> : null}
                  </>
                ),
              },
              {
                key: "step",
                header: labels.stepColumnHeader,
                cell: (run) => (
                  <span className="font-mono text-xs">{run.currentStep ?? "\u2014"}</span>
                ),
              },
              {
                key: "started",
                header: labels.startedColumnHeader,
                cell: (run) => (
                  <span className="text-xs text-muted-foreground">{localTime(run.startedAt)}</span>
                ),
              },
              {
                key: "parked",
                header: labels.parkedUntilColumnHeader,
                cell: (run) => (
                  <span className="text-xs text-muted-foreground">
                    {run.status === "waiting"
                      ? localTime(run.nextStepAt)
                      : localTime(run.finishedAt)}
                  </span>
                ),
              },
              {
                key: "open",
                header: labels.openLabel,
                cell: (run) => (
                  <span className="flex justify-end">
                    <button
                      type="button"
                      className="text-xs underline"
                      onClick={() => void openRun(run.id)}
                    >
                      {labels.openLabel}
                    </button>
                  </span>
                ),
              },
            ]}
          />
        </AdminListState>
      )}
      {detailLoading ? (
        <p className="text-sm text-muted-foreground">{labels.loadingRunLabel}</p>
      ) : null}
      {detailError ? <p className="text-sm text-destructive">{detailError}</p> : null}
      {runNotice ? (
        <p className="text-sm text-muted-foreground">
          {runNotice === "resumed" ? labels.runResumedMessage : labels.runCancelledMessage}
        </p>
      ) : null}

      {detail ? (
        <article className="space-y-4 rounded border border-border p-3">
          <header className="flex flex-wrap items-baseline gap-2">
            <h3 className="font-mono text-sm">{detail.run.id}</h3>
            <span className="text-sm">
              {currentWorkflow ? (
                <button
                  type="button"
                  className="underline"
                  onClick={() => navigateApp(`/admin/workflows/${detail.run.workflowId}`)}
                >
                  {currentWorkflow.name}
                </button>
              ) : (
                detail.run.name
              )}{" "}
              <span className="text-muted-foreground">v{detail.run.version}</span>
              {currentWorkflow && currentWorkflow.name !== detail.run.name ? (
                <span className="ml-2 text-xs text-muted-foreground">
                  {fillWorkflowLabel(labels.runFrozenNameTemplate, { name: detail.run.name })}
                </span>
              ) : null}
            </span>
            <RunStatus run={detail.run} />
            <span className="text-xs text-muted-foreground">{detail.run.driver}</span>
            {detail.run.error ? (
              <span className="text-xs text-destructive">{detail.run.error}</span>
            ) : null}
          </header>

          <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs sm:grid-cols-4">
            <div>
              <dt className="text-muted-foreground">{labels.startedLabel}</dt>
              <dd>{localTime(detail.run.startedAt)}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">{labels.finishedLabel}</dt>
              <dd>{localTime(detail.run.finishedAt)}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">{labels.currentStepLabel}</dt>
              <dd className="font-mono">{detail.run.currentStep ?? "—"}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">{labels.stepsCompletedLabel}</dt>
              <dd>{detail.run.stepCount}</dd>
            </div>
          </dl>

          {parkDescription(detail.run, now, labels, detail.events) ? (
            <p className="rounded border border-amber-600/40 bg-amber-50 px-2 py-1 text-xs">
              {parkDescription(detail.run, now, labels, detail.events)}
              {parkedChild ? (
                <button
                  type="button"
                  className="ml-2 underline"
                  onClick={() => openRun(parkedChild.runId)}
                >
                  {labels.openLabel}
                </button>
              ) : null}
              {detail.run.nextStepAt ? (
                <span className="ml-2 text-muted-foreground">
                  {labels.nextStepAtLabel} <code>{detail.run.nextStepAt}</code>
                </span>
              ) : null}
            </p>
          ) : null}

          <div className="flex gap-2">
            {canManageRuns && detail.run.status === "waiting" ? (
              <button
                type="button"
                className="rounded border border-border px-2 py-1 text-xs"
                onClick={() => void act(detail.run.id, "resume")}
              >
                {labels.resumeNowLabel}
              </button>
            ) : null}
            {canManageRuns && ["pending", "running", "waiting"].includes(detail.run.status) ? (
              <button
                type="button"
                className="rounded border border-border px-2 py-1 text-xs"
                onClick={() => void act(detail.run.id, "cancel")}
              >
                {labels.cancelRunLabel}
              </button>
            ) : null}
          </div>

          <section>
            <h4 className="text-sm font-semibold">{labels.whySkippedTitle}</h4>
            {skipped.length === 0 ? (
              <p className="text-xs text-muted-foreground">{labels.noSkippedMessage}</p>
            ) : (
              <ul className="space-y-1 text-xs">
                {skipped.map((entry) => (
                  <li key={entry.stepId}>
                    <span className="font-mono">{entry.stepId}</span> · {labels.triggerFieldLabel}{" "}
                    <code>{entry.trigger}</code> ·{" "}
                    <span className="font-medium">{entry.reason}</span>
                    {entry.kind
                      ? fillWorkflowLabel(labels.kindSuffixTemplate, { kind: entry.kind })
                      : ""}
                    {entry.channel
                      ? fillWorkflowLabel(labels.channelSuffixTemplate, {
                          channel: entry.channel,
                        })
                      : ""}
                    {describeExportExpiry(entry.exportExpiry, labels) ? (
                      <span className="text-muted-foreground">
                        {" "}
                        — {describeExportExpiry(entry.exportExpiry, labels)}
                      </span>
                    ) : null}
                    {entry.at ? (
                      <span className="ml-2 text-muted-foreground">{localTime(entry.at)}</span>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section>
            <h4 className="text-sm font-semibold">{labels.stepsAndFactsTitle}</h4>
            <p className="text-xs text-muted-foreground">
              {stepTableCaption(selectedDefinition, detail.run, labels)}
            </p>
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left">
                  <th className="py-1">{labels.stepColumnHeader}</th>
                  <th className="py-1">{labels.kindColumnHeader}</th>
                  <th className="py-1">{labels.stateColumnHeader}</th>
                  <th className="py-1">{labels.factColumnHeader}</th>
                </tr>
              </thead>
              <tbody>
                {factRows.map((row) => (
                  <tr key={row.stepId} className="border-t border-border align-top">
                    <td className="py-1 font-mono">{row.stepId}</td>
                    <td className="py-1">{row.kind}</td>
                    <td className="py-1">{stepStateLabel(row, labels)}</td>
                    <td className="py-1">
                      {row.state === "recorded" ? (
                        <pre className="max-w-md overflow-x-auto whitespace-pre-wrap text-[11px]">
                          {JSON.stringify(row.fact, null, 2)}
                        </pre>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          <section>
            <h4 className="text-sm font-semibold">{labels.timelineTitle}</h4>
            <ol className="space-y-1 text-xs">
              {detail.events.map((event) => (
                <li key={event.id} className="flex gap-2">
                  <span className="w-40 shrink-0 text-muted-foreground">
                    {localTime(event.createdAt)}
                  </span>
                  <span>{describeRunEvent(event, labels)}</span>
                </li>
              ))}
            </ol>
          </section>
        </article>
      ) : null}
    </section>
  );
}
