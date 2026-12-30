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
  ERROR_STATUS_FILTERS,
  type ErrorRange,
  type ErrorStatusFilter,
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
type ErrorStatusLabelKey =
  "allStatusesLabel" | "statusOpenLabel" | "statusResolvedLabel" | "statusSnoozedLabel";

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

const STATUS_OPTION_KEYS: Record<ErrorStatusFilter, ErrorStatusLabelKey> = {
  "": "allStatusesLabel",
  open: "statusOpenLabel",
  resolved: "statusResolvedLabel",
  snoozed: "statusSnoozedLabel",
};

type SnoozeDuration = "1h" | "24h" | "7d";

const SNOOZE_OPTIONS: readonly {
  value: SnoozeDuration;
  key: "snooze1hLabel" | "snooze24hLabel" | "snooze7dLabel";
}[] = [
  { value: "1h", key: "snooze1hLabel" },
  { value: "24h", key: "snooze24hLabel" },
  { value: "7d", key: "snooze7dLabel" },
];

const SNOOZE_MS: Record<SnoozeDuration, number> = {
  "1h": 60 * 60 * 1000,
  "24h": 24 * 60 * 60 * 1000,
  "7d": 7 * 24 * 60 * 60 * 1000,
};

function errorText(labels: ErrorsAdminLabels, error: string | null | undefined): string | null {
  switch (error) {
    case ERROR_ERROR_CODES.load:
      return labels.loadFailedMessage;
    case ERROR_ERROR_CODES.notFound:
      return labels.issueNotFoundMessage;
    case ERROR_ERROR_CODES.detail:
      return labels.detailLoadFailedMessage;
    case ERROR_ERROR_CODES.status:
      return labels.statusFailedMessage;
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

function statusLabel(labels: ErrorsAdminLabels, status: "open" | "resolved" | "snoozed"): string {
  return labels[STATUS_OPTION_KEYS[status]];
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
  const analyticsAllowed =
    permissionAccessState(sessionLoading, adminSession, PERMISSIONS.ANALYTICS_VIEW) === "allowed";
  const replayAllowed =
    permissionAccessState(sessionLoading, adminSession, PERMISSIONS.SESSION_REPLAY) === "allowed";
  const traceAllowed =
    permissionAccessState(sessionLoading, adminSession, PERMISSIONS.TRACES_VIEW) === "allowed";
  const sessionAllowed = analyticsAllowed || replayAllowed;

  const [view, setView] = useAppUrlState<ErrorsView>({
    parse: parseErrorsView,
    serialize: (value, location) => errorsViewHref(value, location),
  });

  const [windowAnchor, setWindowAnchor] = useState(() => new Date());
  const [snoozeDuration, setSnoozeDuration] = useState<SnoozeDuration>("24h");
  const pagerQuery = useMemo(
    () =>
      errorsPagerQuery(
        {
          range: view.range,
          q: view.q,
          type: view.type,
          status: view.status,
          release: view.release,
          service: view.service,
        },
        windowAnchor,
      ),
    [windowAnchor, view.range, view.q, view.type, view.status, view.release, view.service],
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
  const statusError = errorText(
    labels,
    useStateValue(ADMIN_STATE.errors.statusError) as string | null | undefined,
  );
  const statusLoading =
    (useStateValue(ADMIN_STATE.errors.statusLoading) as boolean | undefined) ?? false;

  const hasPreviousPage = (pageCursors?.length ?? 1) > 1;
  const hasFilters =
    view.q.length > 0 ||
    view.type !== "" ||
    view.status !== "" ||
    view.release.trim().length > 0 ||
    view.service.trim().length > 0;
  const refreshing = view.issue ? detailLoading : loading;

  function handleRefresh() {
    // The current window is the stable anchor for cursor pages. Refresh mints a new upper bound,
    // which reloads page 1 so errors that arrived after mount become visible.
    setWindowAnchor(new Date());
  }

  function updateFilters(
    next: Partial<Pick<ErrorsView, "range" | "q" | "type" | "status" | "release" | "service">>,
  ) {
    setWindowAnchor(new Date());
    setView({ ...view, ...next, issue: null }, { replace: true });
  }

  function clearFilters() {
    setWindowAnchor(new Date());
    setView(
      { ...view, q: "", type: "", status: "", release: "", service: "", issue: null },
      { replace: true },
    );
  }

  function reviewFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    updateFilters({
      q: String(data.get("q") ?? "")
        .trim()
        .slice(0, 160),
      release: String(data.get("release") ?? "")
        .trim()
        .slice(0, 160),
      service: String(data.get("service") ?? "")
        .trim()
        .slice(0, 160),
    });
  }

  function changeStatus(status: "open" | "resolved" | "snoozed", snoozedUntil?: string) {
    const issueId = view.issue;
    if (!issueId) return;
    void execute({
      action: "setErrorIssueStatus",
      params: {
        issueId,
        status,
        ...(snoozedUntil ? { snoozedUntil } : {}),
        ...(pagerQuery.from ? { from: pagerQuery.from } : {}),
        ...(pagerQuery.to ? { to: pagerQuery.to } : {}),
      },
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
            {typeLabel(labels, row.type)} · {row.service} ·{" "}
            {row.route ?? labels.routeUnavailableLabel}
          </span>
        </span>
      ),
    },
    {
      key: "status",
      header: labels.statusColumnHeader,
      cell: (row: ErrorIssue) => statusLabel(labels, row.status),
    },
    {
      key: "occurrences",
      header: labels.occurrencesColumnHeader,
      cell: (row: ErrorIssue) => row.occurrenceCount.toLocaleString(),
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
    {
      key: "release",
      header: labels.releaseColumnHeader,
      cell: (row: ErrorIssue) => row.lastRelease,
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
          sessionAllowed ? (
            <span className="flex flex-col gap-0.5">
              <span className="font-mono text-xs">{shortId(row.sessionId)}</span>
              <a
                className="text-xs underline"
                href={appHref(props.sessionsPath, {
                  session: row.sessionId,
                  from: pagerQuery.from,
                  to: pagerQuery.to,
                })}
              >
                {labels.openSessionLabel}
              </a>
            </span>
          ) : (
            <span className="text-xs text-muted-foreground">{labels.sessionHiddenLabel}</span>
          )
        ) : (
          <span className="text-muted-foreground">{labels.noSessionLabel}</span>
        ),
    },
    {
      key: "trace",
      header: labels.reportTraceColumnHeader,
      cell: (row: ErrorOccurrence) =>
        row.traceId ? (
          traceAllowed ? (
            <span className="flex flex-col gap-0.5">
              <span className="font-mono text-xs">{shortId(row.traceId)}</span>
              <a
                className="text-xs underline"
                href={appHref(props.requestsPath, {
                  trace: row.traceId,
                  from: pagerQuery.from,
                  to: pagerQuery.to,
                })}
              >
                {labels.openRequestLabel}
              </a>
            </span>
          ) : (
            <span className="text-xs text-muted-foreground">{labels.traceHiddenLabel}</span>
          )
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
                    {typeLabel(labels, detail.issue.type)} · {detail.issue.service} ·{" "}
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
                {statusError ? (
                  <Alert variant="destructive">
                    <AlertDescription>{statusError}</AlertDescription>
                  </Alert>
                ) : null}
                <p className="text-sm text-muted-foreground">
                  {fillLabelTemplate(labels.detailSummaryTemplate, {
                    status: statusLabel(labels, detail.issue.status),
                    occurrences: detail.issue.occurrenceCount.toLocaleString(),
                    sessions: detail.issue.sessionCount.toLocaleString(),
                    firstSeen: formatTime(detail.issue.firstSeen),
                    lastSeen: formatTime(detail.issue.lastSeen),
                    firstRelease: detail.issue.firstRelease,
                    release: detail.issue.lastRelease,
                  })}
                </p>
                {detail.issue.status === "snoozed" && detail.issue.snoozedUntil ? (
                  <p className="text-sm text-muted-foreground">
                    {fillLabelTemplate(labels.snoozeUntilTemplate, {
                      when: formatTime(detail.issue.snoozedUntil),
                    })}
                  </p>
                ) : null}
                <div className="flex flex-wrap items-end gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={statusLoading || detail.issue.status === "resolved"}
                    onClick={() => changeStatus("resolved")}
                  >
                    {labels.resolveLabel}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={statusLoading || detail.issue.status === "open"}
                    onClick={() => changeStatus("open")}
                  >
                    {labels.reopenLabel}
                  </Button>
                  <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                    <span>{labels.snoozeLabel}</span>
                    <select
                      className="rounded-md border border-input bg-background px-2 py-1.5 text-sm text-foreground"
                      value={snoozeDuration}
                      onChange={(event) => setSnoozeDuration(event.target.value as SnoozeDuration)}
                    >
                      {SNOOZE_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>
                          {labels[option.key]}
                        </option>
                      ))}
                    </select>
                  </label>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={statusLoading || detail.issue.status === "resolved"}
                    onClick={() =>
                      changeStatus(
                        "snoozed",
                        new Date(Date.now() + SNOOZE_MS[snoozeDuration]).toISOString(),
                      )
                    }
                  >
                    {statusLoading ? labels.statusSavingLabel : labels.snoozeActionLabel}
                  </Button>
                </div>
                <p className="text-sm text-muted-foreground">
                  {fillLabelTemplate(labels.latestOccurrencesHintTemplate, {
                    shown: detail.occurrences.length,
                    total: detail.issue.occurrenceCount,
                  })}
                </p>
                <h2 className="text-sm font-medium">{labels.latestOccurrencesLabel}</h2>
                <AdminListState
                  loading={false}
                  itemCount={detail.occurrences.length}
                  loadingLabel={labels.loadingLabel}
                  emptyMessage={labels.empty}
                >
                  <DataTable
                    columns={reportColumns}
                    rows={detail.occurrences}
                    rowKey={(row) => row.occurrenceId}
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
            <label className="flex flex-col gap-1 text-xs text-muted-foreground">
              <span>{labels.statusFilterLabel}</span>
              <select
                className="rounded-md border border-input bg-background px-2 py-1.5 text-sm text-foreground"
                value={view.status}
                onChange={(event) =>
                  updateFilters({ status: event.target.value as ErrorStatusFilter })
                }
              >
                {ERROR_STATUS_FILTERS.map((value) => (
                  <option key={value} value={value}>
                    {labels[STATUS_OPTION_KEYS[value]]}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-xs text-muted-foreground">
              <span>{labels.releaseFilterLabel}</span>
              <Input
                key={`release-${view.release}`}
                name="release"
                defaultValue={view.release}
                maxLength={160}
                placeholder={labels.releaseFilterPlaceholder}
              />
            </label>
            <label className="flex flex-col gap-1 text-xs text-muted-foreground">
              <span>{labels.serviceFilterLabel}</span>
              <Input
                key={`service-${view.service}`}
                name="service"
                defaultValue={view.service}
                maxLength={160}
                placeholder={labels.serviceFilterPlaceholder}
              />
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
