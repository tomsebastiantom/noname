import type { AdminComponentProps } from "@noname/catalog";
import { useActions, useStateValue } from "@json-render/react";
import { type FormEvent, useMemo, useState } from "react";
import { permissionAccessState, useAdminSession } from "../../../auth/admin-access";
import { PERMISSIONS } from "../../../auth/team-users";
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
import { ERROR_ERROR_CODES } from "../../../core/actions/errors";
import { useMountAction } from "../../../core/components/MountAction";
import type { ComponentCtx } from "../../../core/components/types";
import type { ErrorIssue, ErrorIssueDetail, ErrorOccurrence } from "../../../data/errors";
import { fillLabelTemplate } from "../../../lib/label-template";
import { appHref, useAppUrlState } from "../../../platform/app-url-state";
import { DataTable } from "../shared/DataTable";
import { AdminListState } from "../shared/AdminListState";
import {
  ERROR_TYPE_FILTERS,
  type ErrorRange,
  type ErrorTypeFilter,
  type ErrorsView,
  errorsPagerQuery,
  errorsViewHref,
  parseErrorsView,
} from "./errors-url";

type ErrorsAdminLabels = AdminComponentProps<"ErrorsAdmin">;

type ErrorRangeLabelKey = "range24hLabel" | "range7dLabel" | "range30dLabel";
type ErrorTypeLabelKey =
  | "allTypesLabel"
  | "typeUnhandledLabel"
  | "typeUnhandledRejectionLabel"
  | "typeConsoleLabel"
  | "typeManualLabel";

const RANGE_OPTIONS: readonly { value: ErrorRange; key: ErrorRangeLabelKey }[] = [
  { value: "24h", key: "range24hLabel" },
  { value: "7d", key: "range7dLabel" },
  { value: "30d", key: "range30dLabel" },
];

const TYPE_OPTION_KEYS: Record<ErrorTypeFilter, ErrorTypeLabelKey> = {
  "": "allTypesLabel",
  unhandled: "typeUnhandledLabel",
  unhandledrejection: "typeUnhandledRejectionLabel",
  console: "typeConsoleLabel",
  manual: "typeManualLabel",
};

function errorText(labels: ErrorsAdminLabels, error: string | null | undefined): string | null {
  switch (error) {
    case ERROR_ERROR_CODES.load:
      return labels.loadFailedMessage;
    case ERROR_ERROR_CODES.notFound:
      return labels.issueNotFoundMessage;
    case ERROR_ERROR_CODES.detail:
      return labels.detailLoadFailedMessage;
    case null:
    case undefined:
    case "":
      return null;
    default:
      return error;
  }
}

function typeLabel(labels: ErrorsAdminLabels, type: string): string {
  if (
    type === "unhandled" ||
    type === "unhandledrejection" ||
    type === "console" ||
    type === "manual"
  ) {
    return labels[TYPE_OPTION_KEYS[type]];
  }
  return type;
}

function shortId(value: string): string {
  return value.length > 14 ? `${value.slice(0, 8)}…${value.slice(-4)}` : value;
}

function formatTime(value: string): string {
  return new Date(value).toLocaleString();
}

export function ErrorsAdmin({ props }: Readonly<ComponentCtx<ErrorsAdminLabels>>) {
  const labels = props;
  const { execute } = useActions();
  const { loading: sessionLoading, session: adminSession } = useAdminSession();
  const replayAllowed =
    permissionAccessState(sessionLoading, adminSession, PERMISSIONS.SESSION_REPLAY) === "allowed";
  const traceAllowed =
    permissionAccessState(sessionLoading, adminSession, PERMISSIONS.TRACES_VIEW) === "allowed";

  const [view, setView] = useAppUrlState<ErrorsView>({
    parse: parseErrorsView,
    serialize: (value, location) => errorsViewHref(value, location),
  });

  const [windowAnchor, setWindowAnchor] = useState(() => new Date());
  const pagerQuery = useMemo(
    () => errorsPagerQuery({ range: view.range, q: view.q, type: view.type }, windowAnchor),
    [windowAnchor, view.range, view.q, view.type],
  );
  const listParams = useMemo(() => ({ ...pagerQuery }), [pagerQuery]);
  useMountAction("loadErrorsAdmin", listParams);

  const detailParams = useMemo(
    () => (view.issue ? { issueId: view.issue, from: pagerQuery.from, to: pagerQuery.to } : null),
    [view.issue, pagerQuery],
  );
  useMountAction("loadErrorDetail", detailParams);

  const issues = (useStateValue(ADMIN_STATE.errors.issues) as ErrorIssue[] | undefined) ?? [];
  const loading = (useStateValue(ADMIN_STATE.errors.loading) as boolean | undefined) ?? true;
  const listError = errorText(
    labels,
    useStateValue(ADMIN_STATE.errors.error) as string | null | undefined,
  );
  const nextCursor = useStateValue(ADMIN_STATE.errors.nextCursor) as string | null | undefined;
  const pageCursors = useStateValue(ADMIN_STATE.errors.pageCursors) as
    Array<string | null> | undefined;
  const detail = useStateValue(ADMIN_STATE.errors.detail) as ErrorIssueDetail | null | undefined;
  const detailLoading =
    (useStateValue(ADMIN_STATE.errors.detailLoading) as boolean | undefined) ?? false;
  const selectedIssueId = useStateValue(ADMIN_STATE.errors.selectedIssueId) as
    string | null | undefined;
  const detailError = errorText(
    labels,
    useStateValue(ADMIN_STATE.errors.detailError) as string | null | undefined,
  );

  const hasPreviousPage = (pageCursors?.length ?? 1) > 1;
  const hasFilters = view.q.length > 0 || view.type !== "";
  const refreshing = view.issue ? detailLoading : loading;

  function handleRefresh() {
    // The current window is the stable anchor for cursor pages. Refresh mints a new upper bound,
    // which reloads page 1 so errors that arrived after mount become visible.
    setWindowAnchor(new Date());
  }

  function updateFilters(next: Partial<Pick<ErrorsView, "range" | "q" | "type">>) {
    setWindowAnchor(new Date());
    setView({ ...view, ...next, issue: null }, { replace: true });
  }

  function clearFilters() {
    setWindowAnchor(new Date());
    setView({ ...view, q: "", type: "", issue: null }, { replace: true });
  }

  function reviewFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    updateFilters({
      q: String(data.get("q") ?? "")
        .trim()
        .slice(0, 160),
    });
  }

  const pager = (
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      <Button
        type="button"
        variant="link"
        className="h-auto p-0 text-xs"
        disabled={loading || !hasPreviousPage}
        onClick={() => void execute({ action: "previousErrorsPage" })}
      >
        {labels.previousPageLabel}
      </Button>
      <Button
        type="button"
        variant="link"
        className="h-auto p-0 text-xs"
        disabled={loading || !nextCursor}
        onClick={() => void execute({ action: "nextErrorsPage" })}
      >
        {labels.nextPageLabel}
      </Button>
    </div>
  );

  const issueColumns = [
    {
      key: "issue",
      header: labels.issueColumnHeader,
      cell: (row: ErrorIssue) => (
        <span className="flex flex-col gap-0.5">
          <span className="font-medium">{row.title}</span>
          <span className="text-xs text-muted-foreground">
            {typeLabel(labels, row.type)} · {row.route ?? labels.routeUnavailableLabel}
          </span>
        </span>
      ),
    },
    {
      key: "reports",
      header: labels.reportsColumnHeader,
      cell: (row: ErrorIssue) => row.reportCount.toLocaleString(),
    },
    {
      key: "sessions",
      header: labels.sessionsColumnHeader,
      cell: (row: ErrorIssue) => row.sessionCount.toLocaleString(),
    },
    {
      key: "firstSeen",
      header: labels.firstSeenColumnHeader,
      cell: (row: ErrorIssue) => formatTime(row.firstSeen),
    },
    {
      key: "lastSeen",
      header: labels.lastSeenColumnHeader,
      cell: (row: ErrorIssue) => formatTime(row.lastSeen),
    },
  ];

  const reportColumns = [
    {
      key: "time",
      header: labels.reportTimeColumnHeader,
      cell: (row: ErrorOccurrence) => formatTime(row.timestamp),
    },
    {
      key: "message",
      header: labels.reportMessageColumnHeader,
      cell: (row: ErrorOccurrence) => (
        <div className="space-y-1">
          <span className="block break-words">{row.message || row.type}</span>
          {row.stack ? (
            <details className="text-xs">
              <summary className="cursor-pointer text-muted-foreground">
                {labels.reportStackLabel}
              </summary>
              <pre className="mt-1 max-w-md overflow-x-auto whitespace-pre-wrap break-words rounded-md bg-muted p-2 text-xs">
                {row.stack}
              </pre>
            </details>
          ) : (
            <span className="text-xs text-muted-foreground">{labels.stackUnavailableLabel}</span>
          )}
        </div>
      ),
    },
    {
      key: "session",
      header: labels.reportSessionColumnHeader,
      cell: (row: ErrorOccurrence) =>
        row.sessionId ? (
          <span className="flex flex-col gap-0.5">
            <span className="font-mono text-xs">{shortId(row.sessionId)}</span>
            {replayAllowed ? (
              <a
                className="text-xs underline"
                href={appHref(props.replayPath, { session: row.sessionId })}
              >
                {labels.openReplayLabel}
              </a>
            ) : null}
          </span>
        ) : (
          <span className="text-muted-foreground">{labels.noSessionLabel}</span>
        ),
    },
    {
      key: "trace",
      header: labels.reportTraceColumnHeader,
      cell: (row: ErrorOccurrence) =>
        row.traceId ? (
          <span className="flex flex-col gap-0.5">
            <span className="font-mono text-xs">{shortId(row.traceId)}</span>
            {traceAllowed ? (
              <a
                className="text-xs underline"
                href={appHref(props.tracePath, { traceId: row.traceId })}
              >
                {labels.openTraceLabel}
              </a>
            ) : null}
          </span>
        ) : (
          <span className="text-muted-foreground">{labels.noTraceLabel}</span>
        ),
    },
    {
      key: "browser",
      header: labels.reportUserAgentLabel,
      cell: (row: ErrorOccurrence) => (
        <span className="text-xs text-muted-foreground">{row.userAgent ?? ""}</span>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <Button
          type="button"
          variant="outline"
          disabled={refreshing}
          onClick={() => void handleRefresh()}
        >
          {refreshing ? labels.refreshingLabel : labels.refreshLabel}
        </Button>
      </div>

      {view.issue ? (
        <Card>
          <CardHeader className="space-y-2">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-1">
                <CardTitle>{detail?.issue.title ?? labels.detailTitle}</CardTitle>
                {detail ? (
                  <CardDescription>
                    {typeLabel(labels, detail.issue.type)} ·{" "}
                    {detail.issue.route ?? labels.routeUnavailableLabel}
                  </CardDescription>
                ) : (
                  <CardDescription>{labels.detailHint}</CardDescription>
                )}
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setView({ ...view, issue: null }, { replace: true })}
              >
                {labels.backToIssuesLabel}
              </Button>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            {detailError && selectedIssueId === view.issue ? (
              <Alert variant="destructive">
                <AlertDescription>{detailError}</AlertDescription>
              </Alert>
            ) : detailLoading || selectedIssueId !== view.issue || !detail ? (
              <p className="text-sm text-muted-foreground">{labels.detailLoadingLabel}</p>
            ) : (
              <>
                <p className="text-sm text-muted-foreground">
                  {fillLabelTemplate(labels.latestReportsHintTemplate, {
                    shown: detail.occurrences.length,
                    total: detail.issue.reportCount,
                  })}
                </p>
                <h2 className="text-sm font-medium">{labels.latestReportsLabel}</h2>
                <AdminListState
                  loading={false}
                  itemCount={detail.occurrences.length}
                  loadingLabel={labels.loadingLabel}
                  emptyMessage={labels.empty}
                >
                  <DataTable
                    columns={reportColumns}
                    rows={detail.occurrences}
                    rowKey={(row) => row.eventId}
                  />
                </AdminListState>
              </>
            )}
          </CardContent>
        </Card>
      ) : (
        <>
          <form className="flex flex-wrap items-end gap-3" onSubmit={reviewFilters}>
            <label className="flex flex-col gap-1 text-xs text-muted-foreground">
              <span>{labels.rangeLabel}</span>
              <select
                className="rounded-md border border-input bg-background px-2 py-1.5 text-sm text-foreground"
                value={view.range}
                onChange={(event) => updateFilters({ range: event.target.value as ErrorRange })}
              >
                {RANGE_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {labels[option.key]}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex min-w-48 flex-1 flex-col gap-1 text-xs text-muted-foreground">
              <span>{labels.searchLabel}</span>
              <Input
                key={view.q}
                name="q"
                defaultValue={view.q}
                maxLength={160}
                placeholder={labels.searchPlaceholder}
              />
            </label>
            <label className="flex flex-col gap-1 text-xs text-muted-foreground">
              <span>{labels.typeFilterLabel}</span>
              <select
                className="rounded-md border border-input bg-background px-2 py-1.5 text-sm text-foreground"
                value={view.type}
                onChange={(event) => updateFilters({ type: event.target.value as ErrorTypeFilter })}
              >
                {ERROR_TYPE_FILTERS.map((value) => (
                  <option key={value} value={value}>
                    {labels[TYPE_OPTION_KEYS[value]]}
                  </option>
                ))}
              </select>
            </label>
            <Button type="submit">{labels.searchActionLabel}</Button>
            {hasFilters ? (
              <Button type="button" variant="outline" onClick={clearFilters}>
                {labels.clearFiltersLabel}
              </Button>
            ) : null}
          </form>

          <AdminListState
            loading={loading}
            error={listError}
            itemCount={issues.length}
            hasFilters={hasFilters}
            loadingLabel={labels.loadingLabel}
            retryLabel={labels.retryLabel}
            onRetry={() => void handleRefresh()}
            emptyMessage={labels.empty}
            noMatchesMessage={labels.noMatchMessage}
            clearFiltersLabel={labels.clearFiltersLabel}
            onClearFilters={clearFilters}
            pagination={pager}
          >
            <DataTable
              columns={issueColumns}
              rows={issues}
              rowKey={(row) => row.issueId}
              rowLabel={(row) => row.title}
              onRowClick={(row) => setView({ ...view, issue: row.issueId })}
            />
          </AdminListState>
        </>
      )}
    </div>
  );
}
