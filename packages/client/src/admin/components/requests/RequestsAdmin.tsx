import { useActions, useStateValue } from "@json-render/react";
import type { AdminComponentProps } from "@noname/catalog";
import {
  isObservabilitySessionId,
  OBSERVABILITY_SESSION_ID_RE,
  TRACE_ID_RE,
  type RequestTraceDetail,
  type RequestTraceSummary,
} from "@noname/contracts";
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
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
import { REQUEST_ERROR_CODES } from "../../../core/actions/requests";
import { useMountAction } from "../../../core/components/MountAction";
import type { ComponentCtx } from "../../../core/components/types";
import { appHref, useAppUrlState } from "../../../platform/app-url-state";
import { AdminListState } from "../shared/AdminListState";
import { DataTable, type DataTableColumn } from "../shared/DataTable";
import { formatMilliseconds } from "../shared/format-duration";
import { PagerButtons } from "../shared/PagerButtons";
import { RequestWaterfall } from "./RequestWaterfall";
import {
  REQUEST_RANGES,
  parseRequestsView,
  requestRangeWindow,
  requestsListFilters,
  requestsViewHref,
  requestsViewWindow,
  type RequestOutcomeFilter,
  type RequestRange,
  type RequestsView,
} from "./requests-url";

type RequestsLabels = AdminComponentProps<"RequestsAdmin">;

function shortTraceId(traceId: string): string {
  return traceId.length <= 16 ? traceId : `${traceId.slice(0, 8)}…${traceId.slice(-4)}`;
}

function errorText(labels: RequestsLabels, code: string | null | undefined): string | null {
  if (!code) return null;
  if (code === REQUEST_ERROR_CODES.list) return labels.loadFailedMessage;
  if (code === REQUEST_ERROR_CODES.detail) return labels.detailLoadFailedMessage;
  if (code === REQUEST_ERROR_CODES.notFound) return labels.traceNotFoundMessage;
  return code;
}

export function RequestsAdmin({ props }: Readonly<ComponentCtx<RequestsLabels>>) {
  const labels = props;
  const { execute } = useActions();
  const { loading: sessionLoading, session: adminSession } = useAdminSession();
  const analyticsAllowed =
    permissionAccessState(sessionLoading, adminSession, PERMISSIONS.ANALYTICS_VIEW) === "allowed";
  const replayAllowed =
    permissionAccessState(sessionLoading, adminSession, PERMISSIONS.SESSION_REPLAY) === "allowed";
  const sessionAllowed = analyticsAllowed || replayAllowed;

  const [view, setView] = useAppUrlState<RequestsView>({
    parse: parseRequestsView,
    serialize: (value, location) => requestsViewHref(value, location),
  });
  const [windowAnchor] = useState(() => new Date());
  const window = useMemo(() => requestsViewWindow(view, windowAnchor), [view, windowAnchor]);
  const viewRef = useRef(view);
  viewRef.current = view;
  const executeRef = useRef(execute);
  executeRef.current = execute;
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (view.from && view.to) return;
    const current = viewRef.current;
    if (current.from && current.to) return;
    setView({ ...current, from: window.from, to: window.to }, { replace: true });
  }, [view.from, view.to, window.from, window.to, setView]);

  const filters = useMemo(() => requestsListFilters(view, window), [view, window]);
  const listParams = useMemo(
    () => ({
      from: filters.from,
      to: filters.to,
      ...(filters.outcome ? { outcome: filters.outcome } : {}),
      ...(filters.route ? { route: filters.route } : {}),
      ...(filters.minDurationMs !== undefined ? { minDurationMs: filters.minDurationMs } : {}),
      ...(filters.maxDurationMs !== undefined ? { maxDurationMs: filters.maxDurationMs } : {}),
      ...(filters.traceId ? { traceId: filters.traceId } : {}),
      ...(filters.sessionId ? { sessionId: filters.sessionId } : {}),
      ...(view.cursor ? { cursor: view.cursor } : {}),
    }),
    [filters, view.cursor],
  );
  useMountAction("loadRequestsAdmin", listParams);

  const detailParams = useMemo(
    () => (view.trace ? { traceId: view.trace, from: window.from, to: window.to } : null),
    [view.trace, window.from, window.to],
  );
  useMountAction("loadRequestTrace", detailParams);

  const items =
    (useStateValue(ADMIN_STATE.requests.items) as RequestTraceSummary[] | undefined) ?? [];
  const loading = (useStateValue(ADMIN_STATE.requests.loading) as boolean | undefined) ?? true;
  const loadError = errorText(
    labels,
    useStateValue(ADMIN_STATE.requests.error) as string | null | undefined,
  );
  const nextCursor = useStateValue(ADMIN_STATE.requests.nextCursor) as string | null | undefined;
  const previousCursor = useStateValue(ADMIN_STATE.requests.previousCursor) as
    string | null | undefined;
  const detail = useStateValue(ADMIN_STATE.requests.detail) as
    RequestTraceDetail | null | undefined;
  const detailLoading =
    (useStateValue(ADMIN_STATE.requests.detailLoading) as boolean | undefined) ?? false;
  const selectedTraceId = useStateValue(ADMIN_STATE.requests.selectedTraceId) as
    string | null | undefined;
  const detailError = errorText(
    labels,
    useStateValue(ADMIN_STATE.requests.detailError) as string | null | undefined,
  );

  function updateView(next: Partial<RequestsView>, options?: { replace?: boolean }) {
    setView({ ...viewRef.current, ...next }, options);
  }

  function resetCursor(): Partial<RequestsView> {
    return { cursor: null };
  }

  function changeRange(range: RequestRange) {
    const next = requestRangeWindow(range, new Date());
    updateView({ range, from: next.from, to: next.to, ...resetCursor() }, { replace: true });
  }

  function submitFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const outcome = String(data.get("outcome") ?? "");
    const route = String(data.get("route") ?? "").trim();
    const minRaw = String(data.get("minDurationMs") ?? "").trim();
    const maxRaw = String(data.get("maxDurationMs") ?? "").trim();
    const traceRaw = String(data.get("traceId") ?? "")
      .trim()
      .toLowerCase();
    const sessionRaw = String(data.get("sessionId") ?? "")
      .trim()
      .toLowerCase();
    updateView(
      {
        outcome: outcome === "ok" || outcome === "error" || outcome === "rejected" ? outcome : "",
        route,
        minDurationMs: /^\d{1,9}$/.test(minRaw) ? minRaw : "",
        maxDurationMs: /^\d{1,9}$/.test(maxRaw) ? maxRaw : "",
        traceId: TRACE_ID_RE.test(traceRaw) ? traceRaw : "",
        sessionId: OBSERVABILITY_SESSION_ID_RE.test(sessionRaw) ? sessionRaw : null,
        ...resetCursor(),
      },
      { replace: true },
    );
  }

  function clearFilters() {
    updateView(
      {
        outcome: "",
        route: "",
        minDurationMs: "",
        maxDurationMs: "",
        traceId: "",
        sessionId: null,
        ...resetCursor(),
      },
      { replace: true },
    );
  }

  function refresh() {
    void executeRef.current({ action: "loadRequestsAdmin", params: listParams });
  }

  function selectTrace(traceId: string) {
    setCopied(false);
    updateView({ trace: traceId });
  }

  async function copyTraceId() {
    if (!view.trace) return;
    try {
      await navigator.clipboard?.writeText(view.trace);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  const hasFilters = Boolean(
    view.outcome ||
    view.route.trim() ||
    view.minDurationMs.trim() ||
    view.maxDurationMs.trim() ||
    view.traceId ||
    view.sessionId,
  );

  function outcomeText(outcome: RequestTraceSummary["outcome"]): string {
    if (outcome === "error") return labels.outcomeErrorLabel;
    if (outcome === "rejected") return labels.outcomeRejectedLabel;
    return labels.outcomeOkLabel;
  }

  const columns: DataTableColumn<RequestTraceSummary>[] = [
    {
      key: "start",
      header: labels.timeColumnHeader,
      cell: (row) => (
        <span className="whitespace-nowrap text-xs tabular-nums">
          {new Date(row.startTime).toLocaleString()}
        </span>
      ),
    },
    {
      key: "trace",
      header: labels.traceColumnHeader,
      cell: (row) => (
        <span className="font-mono text-xs" title={row.traceId}>
          {shortTraceId(row.traceId)}
        </span>
      ),
    },
    {
      key: "root",
      header: labels.rootColumnHeader,
      cell: (row) => <span className="font-mono text-xs">{row.rootName}</span>,
    },
    {
      key: "route",
      header: labels.routeColumnHeader,
      cell: (row) => <span className="text-xs">{row.route ?? labels.routeUnavailableLabel}</span>,
    },
    {
      key: "outcome",
      header: labels.outcomeColumnHeader,
      cell: (row) => <span className="text-xs">{outcomeText(row.outcome)}</span>,
    },
    {
      key: "duration",
      header: labels.durationColumnHeader,
      cell: (row) => (
        <span className="text-xs tabular-nums">
          {formatMilliseconds(row.durationMs, labels.durationMillisecondsTemplate)}
        </span>
      ),
    },
    {
      key: "spans",
      header: labels.spansColumnHeader,
      cell: (row) => <span className="text-xs tabular-nums">{row.spanCount}</span>,
    },
    {
      key: "session",
      header: labels.sessionColumnHeader,
      cell: (row) => {
        const sessionId = row.sessionId;
        if (!sessionId || !isObservabilitySessionId(sessionId) || !sessionAllowed) {
          return <span className="text-xs text-muted-foreground">—</span>;
        }
        return (
          <a
            className="font-mono text-xs underline"
            href={appHref(props.sessionsPath, {
              from: window.from,
              to: window.to,
              session: sessionId,
            })}
            onClick={(event) => event.stopPropagation()}
          >
            #
            {sessionId
              .replace(/[^A-Za-z0-9]/g, "")
              .slice(-4)
              .toUpperCase()}
          </a>
        );
      },
    },
  ];

  const selectedDetail = detail && detail.summary.traceId === view.trace ? detail : null;

  return (
    <div className="space-y-4">
      <form className="flex flex-wrap items-end gap-2" onSubmit={submitFilters}>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          <span>{labels.rangeLabel}</span>
          <select
            className="rounded-md border border-input bg-background px-2 py-1.5 text-sm text-foreground"
            value={view.range}
            onChange={(event) => changeRange(event.target.value as RequestRange)}
          >
            {REQUEST_RANGES.map((range) => (
              <option key={range} value={range}>
                {range === "1h"
                  ? labels.range1hLabel
                  : range === "24h"
                    ? labels.range24hLabel
                    : range === "7d"
                      ? labels.range7dLabel
                      : labels.range30dLabel}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          <span>{labels.outcomeFilterLabel}</span>
          <select
            name="outcome"
            className="rounded-md border border-input bg-background px-2 py-1.5 text-sm text-foreground"
            value={view.outcome}
            onChange={(event) =>
              updateView(
                { outcome: event.target.value as RequestOutcomeFilter, ...resetCursor() },
                { replace: true },
              )
            }
          >
            <option value="">{labels.allOutcomesLabel}</option>
            <option value="ok">{labels.outcomeOkLabel}</option>
            <option value="error">{labels.outcomeErrorLabel}</option>
            <option value="rejected">{labels.outcomeRejectedLabel}</option>
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          <span>{labels.routeFilterLabel}</span>
          <Input
            key={`route-${view.route}`}
            name="route"
            defaultValue={view.route}
            maxLength={160}
            placeholder={labels.routeFilterPlaceholder}
            className="w-[10rem]"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          <span>{labels.minDurationFilterLabel}</span>
          <Input
            key={`min-${view.minDurationMs}`}
            name="minDurationMs"
            defaultValue={view.minDurationMs}
            inputMode="numeric"
            className="w-[7rem]"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          <span>{labels.maxDurationFilterLabel}</span>
          <Input
            key={`max-${view.maxDurationMs}`}
            name="maxDurationMs"
            defaultValue={view.maxDurationMs}
            inputMode="numeric"
            className="w-[7rem]"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          <span>{labels.traceFilterLabel}</span>
          <Input
            key={`trace-${view.traceId}`}
            name="traceId"
            defaultValue={view.traceId}
            maxLength={32}
            placeholder={labels.traceFilterPlaceholder}
            className="w-[16rem] font-mono"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          <span>{labels.sessionFilterLabel}</span>
          <Input
            key={`session-${view.sessionId ?? ""}`}
            name="sessionId"
            defaultValue={view.sessionId ?? ""}
            maxLength={36}
            placeholder={labels.sessionFilterPlaceholder}
            className="w-[18rem] font-mono"
          />
        </label>
        <Button type="submit" size="sm">
          {labels.searchActionLabel}
        </Button>
        <Button type="button" size="sm" variant="outline" disabled={loading} onClick={refresh}>
          {loading ? labels.refreshingLabel : labels.refreshLabel}
        </Button>
        {hasFilters ? (
          <Button type="button" size="sm" variant="outline" onClick={clearFilters}>
            {labels.clearFiltersLabel}
          </Button>
        ) : null}
      </form>

      <Card>
        <CardContent className="space-y-3 p-4">
          <AdminListState
            loading={loading}
            error={loadError}
            itemCount={items.length}
            hasFilters={hasFilters}
            loadingLabel={labels.loadingLabel}
            retryLabel={labels.retryLabel}
            onRetry={refresh}
            emptyMessage={labels.empty}
            noMatchesMessage={labels.noMatchMessage}
            clearFiltersLabel={labels.clearFiltersLabel}
            onClearFilters={clearFilters}
            pagination={
              <PagerButtons
                previousLabel={labels.previousPageLabel}
                nextLabel={labels.nextPageLabel}
                previousDisabled={loading || !previousCursor}
                nextDisabled={loading || !nextCursor}
                onPrevious={() => {
                  if (previousCursor) updateView({ cursor: previousCursor });
                }}
                onNext={() => {
                  if (nextCursor) updateView({ cursor: nextCursor });
                }}
              />
            }
          >
            <DataTable
              columns={columns}
              rows={items}
              rowKey={(row) => row.traceId}
              rowLabel={(row) => row.traceId}
              onRowClick={(row) => selectTrace(row.traceId)}
            />
          </AdminListState>
        </CardContent>
      </Card>

      {view.trace ? (
        <Card>
          <CardHeader>
            <CardTitle>{labels.detailTitle}</CardTitle>
            <CardDescription>{labels.detailHint}</CardDescription>
            <div className="flex flex-wrap items-center gap-2 pt-2">
              <code className="rounded bg-muted px-2 py-1 font-mono text-xs">{view.trace}</code>
              <Button type="button" variant="outline" size="sm" onClick={() => void copyTraceId()}>
                {copied ? labels.copiedTraceIdLabel : labels.copyTraceIdLabel}
              </Button>
            </div>
          </CardHeader>
          <CardContent>
            {detailError && selectedTraceId === view.trace ? (
              <Alert variant="destructive">
                <AlertDescription>{detailError}</AlertDescription>
              </Alert>
            ) : detailLoading || selectedTraceId !== view.trace || !selectedDetail ? (
              <p className="text-sm text-muted-foreground">{labels.detailLoadingLabel}</p>
            ) : selectedDetail.spans.length === 0 ? (
              <p className="text-sm text-muted-foreground">{labels.detailEmptyLabel}</p>
            ) : (
              <RequestWaterfall
                labels={labels}
                detail={selectedDetail}
                sessionsPath={props.sessionsPath}
                window={window}
                sessionAllowed={sessionAllowed}
                replayAllowed={replayAllowed}
              />
            )}
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
