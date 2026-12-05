import {
  WORKFLOW_RUN_STATUSES,
  type WorkflowDefinitionDto,
  type WorkflowRunDto,
  type WorkflowRunsDto,
  type WorkflowRunViewDto,
} from "@noname/contracts/workflows";
import { useCallback, useEffect, useState } from "react";
import { formatApiError } from "../../../lib/api";
import {
  definitionForRun,
  describeExportExpiry,
  describeRunEvent,
  parkDescription,
  runStatusTone,
  type StatusTone,
  skippedSends,
  stepFactRows,
  stepStateLabel,
  stepTableCaption,
} from "./runs";
import {
  cancelWorkflowRun,
  isMissingRoute,
  loadWorkflowRun,
  loadWorkflowRuns,
  resumeWorkflowRun,
} from "./wire";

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
  definitions: WorkflowDefinitionDto[];
  /** A run to open (e.g. one the definitions panel just started). */
  openRunId?: string | null;
}

const TONE_CLASS: Record<StatusTone, string> = {
  ok: "text-emerald-600",
  warn: "text-amber-600",
  bad: "text-destructive",
  muted: "text-muted-foreground",
};

function localTime(iso: string | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString();
}

function RunStatus({ run }: Readonly<{ run: WorkflowRunDto }>) {
  return (
    <span className={`font-medium ${TONE_CLASS[runStatusTone(run.status)]}`}>{run.status}</span>
  );
}

const PAGE_SIZE = 50;

export function RunHistory({ definitions, openRunId }: Readonly<RunHistoryProps>) {
  const [runs, setRuns] = useState<WorkflowRunsDto | null>(null);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [name, setName] = useState("");
  const [nameFilter, setNameFilter] = useState("");
  const [status, setStatus] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [page, setPage] = useState(0);
  const [runIdInput, setRunIdInput] = useState("");

  const [detail, setDetail] = useState<WorkflowRunViewDto | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    setMissing(false);
    try {
      const result = await loadWorkflowRuns({
        ...(nameFilter.trim() ? { name: nameFilter.trim() } : {}),
        ...(statusFilter ? { status: statusFilter } : {}),
        limit: PAGE_SIZE,
        offset: page * PAGE_SIZE,
      });
      setRuns(result);
    } catch (cause) {
      if (isMissingRoute(cause)) {
        setMissing(true);
        setRuns(null);
      } else {
        setError(formatApiError(cause, "Run list"));
        setRuns(null);
      }
    } finally {
      setLoading(false);
    }
  }, [nameFilter, statusFilter, page]);

  const openRun = useCallback(async (id: string) => {
    const trimmed = id.trim();
    if (!trimmed) return;
    setDetailLoading(true);
    setDetailError(null);
    setNotice(null);
    try {
      setDetail(await loadWorkflowRun(trimmed));
    } catch (cause) {
      setDetail(null);
      setDetailError(formatApiError(cause, "Run"));
    } finally {
      setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (openRunId) void openRun(openRunId);
  }, [openRunId, openRun]);

  const act = async (id: string, action: "resume" | "cancel") => {
    setNotice(null);
    try {
      const view = action === "resume" ? await resumeWorkflowRun(id) : await cancelWorkflowRun(id);
      setDetail(view);
      setNotice(action === "resume" ? "Run resumed." : "Run cancelled.");
      await refresh();
    } catch (cause) {
      setDetailError(formatApiError(cause, action === "resume" ? "Resume" : "Cancel"));
    }
  };

  const now = new Date();
  const selectedDefinition = detail ? definitionForRun(definitions, detail.run) : null;
  const factRows = detail ? stepFactRows(selectedDefinition, detail.run, detail.events) : [];
  const skipped = detail ? skippedSends(detail) : [];

  return (
    <section className="space-y-4">
      <header>
        <h2 className="text-base font-semibold">Run history</h2>
        <p className="text-sm text-muted-foreground">
          What happened, what each step recorded, and why nothing was sent. A parked run shows its
          <code className="mx-1">next_step_at</code>.
        </p>
      </header>

      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          setNameFilter(name);
          setStatusFilter(status);
          setPage(0);
        }}
      >
        <label className="text-sm">
          <span className="block text-muted-foreground">Workflow</span>
          <input
            className="rounded border border-border px-2 py-1"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="welcome-series"
          />
        </label>
        <label className="text-sm">
          <span className="block text-muted-foreground">Status</span>
          <select
            className="rounded border border-border px-2 py-1"
            value={status}
            onChange={(event) => setStatus(event.target.value)}
          >
            <option value="">Any</option>
            {WORKFLOW_RUN_STATUSES.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" className="rounded border border-border px-3 py-1 text-sm">
          Apply
        </button>
        <button type="button" className="text-sm underline" onClick={() => void refresh()}>
          {loading ? "Refreshing…" : "Refresh"}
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
          <span className="block text-muted-foreground">Open a run by id</span>
          <input
            className="w-72 rounded border border-border px-2 py-1 font-mono text-xs"
            value={runIdInput}
            onChange={(event) => setRunIdInput(event.target.value)}
            placeholder="00000000-0000-0000-0000-000000000000"
          />
        </label>
        <button type="submit" className="rounded border border-border px-3 py-1 text-sm">
          Open
        </button>
      </form>

      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      {missing ? (
        <div className="rounded border border-amber-600/40 bg-amber-50 p-3 text-sm">
          <p className="font-medium">The run-list endpoint is not deployed on this build.</p>
          <p className="mt-1 text-muted-foreground">
            The panel calls <code>GET /api/workflows/runs</code> (declared in{" "}
            <code>packages/contracts/src/workflows.ts</code>). The server route is a handoff to the
            workflows owner; until it is mounted, a run can still be opened by id above. See
            <code className="mx-1">docs/progress/L7.md</code> (handoff H1) for the exact shape.
          </p>
        </div>
      ) : null}
      {!missing && runs ? (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span>
            Showing {page * PAGE_SIZE + (runs.runs.length > 0 ? 1 : 0)}–
            {page * PAGE_SIZE + runs.runs.length} of {runs.total} run(s).
          </span>
          <button
            type="button"
            className="underline disabled:opacity-40"
            disabled={page === 0}
            onClick={() => setPage((current) => Math.max(0, current - 1))}
          >
            Previous
          </button>
          <button
            type="button"
            className="underline disabled:opacity-40"
            disabled={(page + 1) * PAGE_SIZE >= runs.total}
            onClick={() => setPage((current) => current + 1)}
          >
            Next
          </button>
        </div>
      ) : null}
      {!missing && runs && runs.runs.length === 0 ? (
        <p className="text-sm text-muted-foreground">No runs yet.</p>
      ) : null}
      {!missing && runs && runs.runs.length > 0 ? (
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left">
              <th className="py-1">Status</th>
              <th className="py-1">Workflow</th>
              <th className="py-1">Step</th>
              <th className="py-1">Started</th>
              <th className="py-1">Parked until / finished</th>
              <th className="py-1" />
            </tr>
          </thead>
          <tbody>
            {runs.runs.map((run) => (
              <tr key={run.id} className="border-t border-border align-top">
                <td className={`py-1 ${TONE_CLASS[runStatusTone(run.status)]}`}>{run.status}</td>
                <td className="py-1">
                  {run.name} <span className="text-xs text-muted-foreground">v{run.version}</span>
                  {run.error ? <p className="text-xs text-destructive">{run.error}</p> : null}
                </td>
                <td className="py-1 font-mono text-xs">{run.currentStep ?? "—"}</td>
                <td className="py-1 text-xs text-muted-foreground">{localTime(run.startedAt)}</td>
                <td className="py-1 text-xs text-muted-foreground">
                  {run.status === "waiting" ? localTime(run.nextStepAt) : localTime(run.finishedAt)}
                </td>
                <td className="py-1 text-right">
                  <button
                    type="button"
                    className="text-xs underline"
                    onClick={() => void openRun(run.id)}
                  >
                    Open
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}

      {detailLoading ? <p className="text-sm text-muted-foreground">Loading run…</p> : null}
      {detailError ? <p className="text-sm text-destructive">{detailError}</p> : null}
      {notice ? <p className="text-sm text-muted-foreground">{notice}</p> : null}

      {detail ? (
        <article className="space-y-4 rounded border border-border p-3">
          <header className="flex flex-wrap items-baseline gap-2">
            <h3 className="font-mono text-sm">{detail.run.id}</h3>
            <span className="text-sm">
              {detail.run.name} <span className="text-muted-foreground">v{detail.run.version}</span>
            </span>
            <RunStatus run={detail.run} />
            <span className="text-xs text-muted-foreground">{detail.run.driver}</span>
            {detail.run.error ? (
              <span className="text-xs text-destructive">{detail.run.error}</span>
            ) : null}
          </header>

          <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs sm:grid-cols-4">
            <div>
              <dt className="text-muted-foreground">Started</dt>
              <dd>{localTime(detail.run.startedAt)}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Finished</dt>
              <dd>{localTime(detail.run.finishedAt)}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Current step</dt>
              <dd className="font-mono">{detail.run.currentStep ?? "—"}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Steps completed</dt>
              <dd>{detail.run.stepCount}</dd>
            </div>
          </dl>

          {parkDescription(detail.run, now) ? (
            <p className="rounded border border-amber-600/40 bg-amber-50 px-2 py-1 text-xs">
              {parkDescription(detail.run, now)}
              {detail.run.nextStepAt ? (
                <span className="ml-2 text-muted-foreground">
                  next_step_at: <code>{detail.run.nextStepAt}</code>
                </span>
              ) : null}
            </p>
          ) : null}

          <div className="flex gap-2">
            {detail.run.status === "waiting" ? (
              <button
                type="button"
                className="rounded border border-border px-2 py-1 text-xs"
                onClick={() => void act(detail.run.id, "resume")}
              >
                Resume now (deadline path)
              </button>
            ) : null}
            {["pending", "running", "waiting"].includes(detail.run.status) ? (
              <button
                type="button"
                className="rounded border border-border px-2 py-1 text-xs"
                onClick={() => void act(detail.run.id, "cancel")}
              >
                Cancel run
              </button>
            ) : null}
          </div>

          <section>
            <h4 className="text-sm font-semibold">Why skipped</h4>
            {skipped.length === 0 ? (
              <p className="text-xs text-muted-foreground">No send was skipped in this run.</p>
            ) : (
              <ul className="space-y-1 text-xs">
                {skipped.map((entry) => (
                  <li key={entry.stepId}>
                    <span className="font-mono">{entry.stepId}</span> · trigger{" "}
                    <code>{entry.trigger}</code> ·{" "}
                    <span className="font-medium">{entry.reason}</span>
                    {entry.kind ? ` [${entry.kind}]` : ""}
                    {entry.channel ? ` on ${entry.channel}` : ""}
                    {describeExportExpiry(entry.exportExpiry) ? (
                      <span className="text-muted-foreground">
                        {" "}
                        — {describeExportExpiry(entry.exportExpiry)}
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
            <h4 className="text-sm font-semibold">Steps and facts</h4>
            <p className="text-xs text-muted-foreground">
              {stepTableCaption(selectedDefinition, detail.run)}
            </p>
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left">
                  <th className="py-1">Step</th>
                  <th className="py-1">Kind</th>
                  <th className="py-1">State</th>
                  <th className="py-1">Fact</th>
                </tr>
              </thead>
              <tbody>
                {factRows.map((row) => (
                  <tr key={row.stepId} className="border-t border-border align-top">
                    <td className="py-1 font-mono">{row.stepId}</td>
                    <td className="py-1">{row.kind}</td>
                    <td className="py-1">{stepStateLabel(row)}</td>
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
            <h4 className="text-sm font-semibold">Timeline</h4>
            <ol className="space-y-1 text-xs">
              {detail.events.map((event) => (
                <li key={event.id} className="flex gap-2">
                  <span className="w-40 shrink-0 text-muted-foreground">
                    {localTime(event.createdAt)}
                  </span>
                  <span>{describeRunEvent(event)}</span>
                </li>
              ))}
            </ol>
          </section>
        </article>
      ) : null}
    </section>
  );
}
