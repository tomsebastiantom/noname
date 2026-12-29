import { useActions, useStateValue } from "@json-render/react";
import type { ReactNode } from "react";
import { Button } from "../../../components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "../../../components/ui/card";
import { ANALYTICS_ERROR_CODES } from "../../../core/actions/analytics";
import { ADMIN_STATE } from "../../../core/admin-state";
import type { ComponentCtx } from "../../../core/components/types";
import type { AnalyticsAggregationRow, AnalyticsEventRow } from "../../../data/analytics";
import { AdminPageActions } from "../shared/AdminPageSlots";
import { AdminListState } from "../shared/AdminListState";
import { DataTable, type DataTableColumn } from "../shared/DataTable";

function AnalyticsTableBody<T>({
  loading,
  loadingLabel,
  emptyLabel,
  rows,
  columns,
  rowKey,
  error,
  retryLabel,
  onRetry,
  pagination,
}: Readonly<{
  loading: boolean;
  loadingLabel: string;
  emptyLabel: string;
  rows: T[];
  columns: DataTableColumn<T>[];
  rowKey: (row: T) => string;
  error: string | null | undefined;
  retryLabel: string;
  onRetry: () => void;
  pagination?: ReactNode;
}>) {
  return (
    <AdminListState
      loading={loading}
      error={error}
      itemCount={rows.length}
      loadingLabel={loadingLabel}
      retryLabel={retryLabel}
      onRetry={onRetry}
      emptyMessage={emptyLabel}
      pagination={pagination}
    >
      <DataTable columns={columns} rows={rows} rowKey={rowKey} />
    </AdminListState>
  );
}

type AnalyticsEventsLabels = {
  title: string;
  description: string | null;
  loadingLabel: string;
  retryLabel: string;
  loadFailedMessage: string;
  emptyEvents: string;
  emptyAggregations: string;
  refreshLabel: string;
  refreshingLabel: string;
  forbiddenLabel: string;
  previousPageLabel: string;
  nextPageLabel: string;
  aggregationsTitle: string;
  aggregationsDescription: string | null;
  eventsTitle: string;
  eventsDescription: string | null;
  eventTypeColumnHeader: string;
  countColumnHeader: string;
  timestampColumnHeader: string;
  sourceColumnHeader: string;
  sessionColumnHeader: string;
  schemaColumnHeader: string;
};

export function AnalyticsEventsAdmin({ props }: Readonly<ComponentCtx<AnalyticsEventsLabels>>) {
  const labels = props;
  const { execute } = useActions();

  const events =
    (useStateValue(ADMIN_STATE.analytics.events) as AnalyticsEventRow[] | undefined) ?? [];
  const aggregations =
    (useStateValue(ADMIN_STATE.analytics.aggregations) as AnalyticsAggregationRow[] | undefined) ??
    [];
  const loading = (useStateValue(ADMIN_STATE.analytics.loading) as boolean | undefined) ?? true;
  const nextCursor = useStateValue(ADMIN_STATE.analytics.nextCursor) as string | null | undefined;
  const pageCursors = useStateValue(ADMIN_STATE.analytics.pageCursors) as
    Array<string | null> | undefined;
  const hasPreviousPage = (pageCursors?.length ?? 1) > 1;
  const rawLoadError = useStateValue(ADMIN_STATE.analytics.error) as string | null | undefined;
  const loadError =
    rawLoadError === ANALYTICS_ERROR_CODES.load ? labels.loadFailedMessage : rawLoadError;

  const aggregationColumns: DataTableColumn<AnalyticsAggregationRow>[] = [
    {
      key: "key",
      header: labels.eventTypeColumnHeader,
      cell: (row) => <span className="font-mono text-xs">{row.key || "—"}</span>,
    },
    {
      key: "count",
      header: labels.countColumnHeader,
      cell: (row) => row.count.toLocaleString(),
    },
  ];

  const eventColumns: DataTableColumn<AnalyticsEventRow>[] = [
    {
      key: "timestamp",
      header: labels.timestampColumnHeader,
      cell: (row) => new Date(row.timestamp).toLocaleString(),
    },
    {
      key: "eventType",
      header: labels.eventTypeColumnHeader,
      cell: (row) => <span className="font-mono text-xs">{row.eventType}</span>,
    },
    {
      key: "eventSource",
      header: labels.sourceColumnHeader,
      cell: (row) => row.eventSource,
    },
    {
      key: "sessionId",
      header: labels.sessionColumnHeader,
      cell: (row) => <span className="font-mono text-xs">{row.sessionId.slice(0, 12)}…</span>,
    },
    {
      key: "schemaId",
      header: labels.schemaColumnHeader,
      cell: (row) =>
        row.schemaId ? <span className="font-mono text-xs">{row.schemaId}</span> : "—",
    },
  ];

  async function handleRefresh() {
    await execute({ action: "loadAnalyticsAdmin" });
  }

  async function nextPage() {
    await execute({ action: "nextAnalyticsEventsPage" });
  }

  async function previousPage() {
    await execute({ action: "previousAnalyticsEventsPage" });
  }

  // No route-level gate: this panel is only in the document because the edge projected it for this session
  // (docs/2026-11-16/PERMISSION-PROJECTION-RFC.md). Analytics is read-only, so there is no write affordance to narrow.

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
        <CardHeader>
          <CardTitle>{labels.aggregationsTitle}</CardTitle>
          {labels.aggregationsDescription ? (
            <CardDescription>{labels.aggregationsDescription}</CardDescription>
          ) : null}
        </CardHeader>
        <CardContent>
          <AnalyticsTableBody
            loading={loading}
            loadingLabel={labels.loadingLabel}
            emptyLabel={labels.emptyAggregations}
            rows={aggregations}
            columns={aggregationColumns}
            rowKey={(row) => row.key}
            error={loadError}
            retryLabel={labels.retryLabel}
            onRetry={() => void handleRefresh()}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{labels.eventsTitle}</CardTitle>
          {labels.eventsDescription ? (
            <CardDescription>{labels.eventsDescription}</CardDescription>
          ) : null}
        </CardHeader>
        <CardContent>
          <AnalyticsTableBody
            loading={loading}
            loadingLabel={labels.loadingLabel}
            emptyLabel={labels.emptyEvents}
            rows={events}
            columns={eventColumns}
            rowKey={(row) => row.eventId}
            error={loadError}
            retryLabel={labels.retryLabel}
            onRetry={() => void handleRefresh()}
            pagination={
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={loading || !hasPreviousPage}
                  onClick={() => void previousPage()}
                >
                  {labels.previousPageLabel}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={loading || !nextCursor}
                  onClick={() => void nextPage()}
                >
                  {labels.nextPageLabel}
                </Button>
              </div>
            }
          />
        </CardContent>
      </Card>
    </div>
  );
}
