import { useActions, useStateValue } from "@json-render/react";
import { useEffect, useRef, useState } from "react";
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
import { TRACE_ERROR_CODES } from "../../../core/actions/traces";
import { ADMIN_STATE } from "../../../core/admin-state";
import type { ComponentCtx } from "../../../core/components/types";
import type { TraceSpanDto, TraceSummaryDto } from "../../../data/traces";
import { jaegerTraceUrl } from "../../../lib/trace-url";
import { useAppQueryParam } from "../../../platform/app-url-state";
import { AdminPageActions } from "../shared/AdminPageSlots";
import { AdminListState } from "../shared/AdminListState";
import { DataTable, type DataTableColumn } from "../shared/DataTable";

type TracesAdminLabels = {
  title: string;
  description: string | null;
  loadingLabel: string;
  retryLabel: string;
  loadFailedMessage: string;
  detailLoadFailedMessage: string;
  traceNotFoundMessage: string;
  empty: string;
  refreshLabel: string;
  refreshingLabel: string;
  forbiddenLabel: string;
  operationColumnHeader: string;
  durationColumnHeader: string;
  spansColumnHeader: string;
  statusColumnHeader: string;
  timeColumnHeader: string;
  traceIdColumnHeader: string;
  detailTitle: string;
  detailHint: string;
  detailLoadingLabel: string;
  detailEmptyLabel: string;
  okLabel: string;
  errorLabel: string;
  serviceColumnHeader: string;
  spanTagsLabel: string;
  copyTraceIdLabel: string;
  copiedTraceIdLabel: string;
  openJaegerLabel: string;
};

function shortTraceId(traceId: string): string {
  if (traceId.length <= 16) return traceId;
  return `${traceId.slice(0, 8)}…${traceId.slice(-4)}`;
}

function normalizeTraceId(raw: string | null): string | null {
  const value = raw?.trim().toLowerCase() ?? "";
  return /^[0-9a-f]{32}$/.test(value) ? value : null;
}

function errorText(labels: TracesAdminLabels, error: string | null | undefined) {
  switch (error) {
    case TRACE_ERROR_CODES.load:
      return labels.loadFailedMessage;
    case TRACE_ERROR_CODES.detail:
      return labels.detailLoadFailedMessage;
    case TRACE_ERROR_CODES.notFound:
      return labels.traceNotFoundMessage;
    default:
      return error;
  }
}

function SpanWaterfall({
  spans,
  tagsLabel,
}: Readonly<{ spans: TraceSpanDto[]; tagsLabel: string }>) {
  return (
    <ul className="space-y-1">
      {spans.map((span) => {
        const tagEntries = Object.entries(span.tags);
        return (
          <li key={span.spanId} className="rounded-md border bg-muted/20 px-3 py-2">
            <div
              className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5"
              style={{ paddingLeft: `${span.depth * 12}px` }}
            >
              <span className="font-mono text-xs font-medium">{span.operationName}</span>
              <span className="text-xs text-muted-foreground">{span.serviceName}</span>
              <span className="ml-auto shrink-0 text-xs tabular-nums text-muted-foreground">
                {span.durationMs} ms
              </span>
            </div>
            {tagEntries.length > 0 ? (
              <details className="mt-1.5">
                <summary className="cursor-pointer text-xs text-muted-foreground hover:text-foreground">
                  {tagsLabel} ({tagEntries.length})
                </summary>
                <dl className="mt-2 grid grid-cols-[minmax(0,auto)_1fr] gap-x-3 gap-y-1 text-xs">
                  {tagEntries.map(([key, value]) => (
                    <div key={key} className="contents">
                      <dt className="font-mono text-muted-foreground">{key}</dt>
                      <dd className="break-all font-mono">{value}</dd>
                    </div>
                  ))}
                </dl>
              </details>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

export function TracesAdmin({ props }: Readonly<ComponentCtx<TracesAdminLabels>>) {
  const labels = props;
  const { execute } = useActions();
  const executeRef = useRef(execute);
  executeRef.current = execute;
  const [copied, setCopied] = useState(false);

  const traces = (useStateValue(ADMIN_STATE.traces.traces) as TraceSummaryDto[] | undefined) ?? [];
  const loading = (useStateValue(ADMIN_STATE.traces.loading) as boolean | undefined) ?? true;
  const loadError = errorText(
    labels,
    useStateValue(ADMIN_STATE.traces.error) as string | null | undefined,
  );
  const selectedTraceId = useStateValue(ADMIN_STATE.traces.selectedTraceId) as
    string | null | undefined;
  const [traceId, setTraceId] = useAppQueryParam("traceId", { normalize: normalizeTraceId });
  // Deployment-configured, `null` when JAEGER_UI_URL was not set: the link is then not rendered at all.
  const traceUrl = jaegerTraceUrl(traceId);
  const detailSpans =
    (useStateValue(ADMIN_STATE.traces.detailSpans) as TraceSpanDto[] | undefined) ?? [];
  const detailLoading =
    (useStateValue(ADMIN_STATE.traces.detailLoading) as boolean | undefined) ?? false;
  const detailError = errorText(
    labels,
    useStateValue(ADMIN_STATE.traces.detailError) as string | null | undefined,
  );

  const requestedTraceIdRef = useRef<string | null>(null);
  useEffect(() => {
    // The panel is in the document, so the server already allowed it; the detail request stays API-guarded server-side.
    if (!traceId) {
      requestedTraceIdRef.current = null;
      return;
    }
    // The URL is the only trigger. A list refresh or an action's selection update must not start a
    // second request for the trace that is already loaded.
    if (requestedTraceIdRef.current === traceId) return;
    requestedTraceIdRef.current = traceId;
    void executeRef.current({ action: "loadTraceDetail", params: { traceId } });
  }, [traceId]);

  const traceColumns: DataTableColumn<TraceSummaryDto>[] = [
    {
      key: "startTime",
      header: labels.timeColumnHeader,
      cell: (row) => new Date(row.startTime).toLocaleString(),
    },
    {
      key: "traceId",
      header: labels.traceIdColumnHeader,
      cell: (row) => (
        <span className="font-mono text-xs" title={row.traceId}>
          {shortTraceId(row.traceId)}
        </span>
      ),
    },
    {
      key: "rootOperation",
      header: labels.operationColumnHeader,
      cell: (row) => <span className="font-mono text-xs">{row.rootOperation}</span>,
    },
    {
      key: "durationMs",
      header: labels.durationColumnHeader,
      cell: (row) => `${row.durationMs.toLocaleString()} ms`,
    },
    {
      key: "spanCount",
      header: labels.spansColumnHeader,
      cell: (row) => row.spanCount,
    },
    {
      key: "status",
      header: labels.statusColumnHeader,
      cell: (row) => (
        <Badge variant={row.hasError ? "outline" : "secondary"}>
          {row.hasError ? labels.errorLabel : labels.okLabel}
        </Badge>
      ),
    },
  ];

  async function handleRefresh() {
    await execute({ action: "loadTracesAdmin" });
  }

  function handleSelectTrace(row: TraceSummaryDto) {
    setCopied(false);
    setTraceId(normalizeTraceId(row.traceId));
  }

  async function handleCopyTraceId() {
    if (!traceId) return;
    try {
      await navigator.clipboard.writeText(traceId);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  // No route-level gate: the projection is the authority for "may I open this?", and traces is a read-only surface.

  return (
    <div className="space-y-6">
      <AdminPageActions>
        <Button
          type="button"
          variant="outline"
          disabled={loading}
          onClick={() => void handleRefresh()}
        >
          {loading ? labels.refreshingLabel : labels.refreshLabel}
        </Button>
      </AdminPageActions>

      <Card>
        <CardContent className="p-6">
          <div className="max-h-[28rem] overflow-y-auto">
            <AdminListState
              loading={loading}
              error={loadError}
              itemCount={traces.length}
              loadingLabel={labels.loadingLabel}
              retryLabel={labels.retryLabel}
              onRetry={() => void handleRefresh()}
              emptyMessage={labels.empty}
            >
              <DataTable
                columns={traceColumns}
                rows={traces}
                rowKey={(row) => row.traceId}
                onRowClick={(row) => void handleSelectTrace(row)}
              />
            </AdminListState>
          </div>
        </CardContent>
      </Card>

      {traceId ? (
        <Card>
          <CardHeader>
            <CardTitle>{labels.detailTitle}</CardTitle>
            <CardDescription>{labels.detailHint}</CardDescription>
            <div className="flex flex-wrap items-center gap-2 pt-2">
              <code className="rounded bg-muted px-2 py-1 font-mono text-xs">{traceId}</code>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void handleCopyTraceId()}
              >
                {copied ? labels.copiedTraceIdLabel : labels.copyTraceIdLabel}
              </Button>
              {traceUrl && (
                <Button type="button" variant="outline" size="sm" asChild>
                  <a href={traceUrl} target="_blank" rel="noreferrer">
                    {labels.openJaegerLabel}
                  </a>
                </Button>
              )}
            </div>
          </CardHeader>
          <CardContent>
            {detailError && selectedTraceId === traceId ? (
              <Alert variant="destructive">
                <AlertDescription>{detailError}</AlertDescription>
              </Alert>
            ) : null}
            {detailLoading || selectedTraceId !== traceId ? (
              <p className="text-sm text-muted-foreground">{labels.detailLoadingLabel}</p>
            ) : detailSpans.length === 0 ? (
              <p className="text-sm text-muted-foreground">{labels.detailEmptyLabel}</p>
            ) : (
              <div className="max-h-[24rem] overflow-y-auto">
                <SpanWaterfall spans={detailSpans} tagsLabel={labels.spanTagsLabel} />
              </div>
            )}
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
