import { useStateValue } from "@json-render/react";
import { useState } from "react";
import { useAdminRouteState } from "../../../auth/admin-access";
import { type CommsDeliveryRow, retryCommsDelivery } from "../../../auth/notifications-settings";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Button } from "../../../components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "../../../components/ui/card";
import { ADMIN_STATE } from "../../../core/admin-state";
import { useMountAction } from "../../../core/components/MountAction";
import type { ComponentCtx } from "../../../core/components/types";
import { useCatalogSubmit } from "../../../core/use-catalog-submit";
import { AdminWriteScope } from "../shared/AdminWriteScope";
import { AdminListState } from "../shared/AdminListState";
import { DataTable } from "../shared/DataTable";

type CommsDeliveriesLabels = {
  title: string;
  description: string | null;
  loadingLabel: string;
  forbiddenLabel: string;
  emptyLabel: string;
  noMatchingLabel: string;
  clearFiltersLabel: string;
  refreshLabel: string;
  previousPageLabel: string;
  nextPageLabel: string;
  retryLabel: string;
  retryingLabel: string;
  statusFilterLabel: string;
  allStatusesLabel: string;
  columns: {
    when: string;
    status: string;
    to: string;
    subject: string;
    trigger: string;
    attempts: string;
    engagement: string;
    actions: string;
  };
};

function formatEngagement(events: CommsDeliveryRow["events"]): string {
  if (!events?.length) return "—";
  return events.map((event) => event.eventType).join(" → ");
}

function formatWhen(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function DeliveriesTable({
  labels,
  rows,
  onRefresh,
  loading,
}: {
  labels: CommsDeliveriesLabels;
  rows: CommsDeliveryRow[];
  onRefresh: () => void;
  loading: boolean;
}) {
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleRetry(id: string) {
    setError(null);
    setRetryingId(id);
    try {
      await retryCommsDelivery(id);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRetryingId(null);
    }
  }

  return (
    <div className="space-y-3">
      {error ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      <DataTable
        rows={rows}
        rowKey={(row) => row.id}
        columns={[
          {
            key: "when",
            header: labels.columns.when,
            cell: (row) => <span className="whitespace-nowrap">{formatWhen(row.createdAt)}</span>,
          },
          { key: "status", header: labels.columns.status, cell: (row) => row.status },
          { key: "to", header: labels.columns.to, cell: (row) => row.toAddress },
          {
            key: "subject",
            header: labels.columns.subject,
            cell: (row) => (
              <span className="block max-w-[200px] truncate">{row.subject ?? "\u2014"}</span>
            ),
          },
          {
            key: "trigger",
            header: labels.columns.trigger,
            cell: (row) => row.trigger ?? row.templateId ?? "\u2014",
          },
          { key: "attempts", header: labels.columns.attempts, cell: (row) => row.attemptCount },
          {
            key: "engagement",
            header: labels.columns.engagement,
            cell: (row) => (
              <span className="text-xs text-muted-foreground">{formatEngagement(row.events)}</span>
            ),
          },
          {
            key: "actions",
            header: labels.columns.actions,
            cell: (row) =>
              row.status === "failed" ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={loading || retryingId === row.id}
                  onClick={() => void handleRetry(row.id)}
                >
                  {retryingId === row.id ? labels.retryingLabel : labels.retryLabel}
                </Button>
              ) : (
                "\u2014"
              ),
          },
        ]}
      />
    </div>
  );
}
function CommsDeliveriesAdminBody({ props }: ComponentCtx<CommsDeliveriesLabels>) {
  const labels = props;
  const { executeAction } = useCatalogSubmit();

  useMountAction("loadCommsDeliveries", {});

  const page = useStateValue(ADMIN_STATE.integrations.commsDeliveries.loaded) as
    { items: CommsDeliveryRow[]; nextCursor: string | null } | null | undefined;
  const rows = page?.items ?? [];
  const loading =
    (useStateValue(ADMIN_STATE.integrations.commsDeliveries.loading) as boolean | undefined) ??
    true;
  const loadError = useStateValue(ADMIN_STATE.integrations.commsDeliveries.error) as
    string | null | undefined;
  const cursors = (useStateValue(ADMIN_STATE.integrations.commsDeliveries.cursors) as
    Array<string | null> | undefined) ?? [null];
  const [statusFilter, setStatusFilter] = useState<string>("");

  function reload() {
    void executeAction("reloadCommsDeliveries", {
      status: statusFilter || undefined,
    });
  }

  function goNext() {
    if (!page?.nextCursor) return;
    void executeAction("nextCommsDeliveriesPage", {});
  }

  function goPrevious() {
    if (cursors.length <= 1) return;
    void executeAction("previousCommsDeliveriesPage", {});
  }

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-4">
        <div>
          <CardTitle>{labels.title}</CardTitle>
          {labels.description ? <CardDescription>{labels.description}</CardDescription> : null}
        </div>
        <Button type="button" variant="outline" size="sm" disabled={loading} onClick={reload}>
          {labels.refreshLabel}
        </Button>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex items-center gap-2">
          <label htmlFor="delivery-status-filter" className="text-sm font-medium">
            {labels.statusFilterLabel}
          </label>
          <select
            id="delivery-status-filter"
            className="flex h-9 rounded-md border border-input bg-transparent px-3 py-1 text-sm"
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value);
              void executeAction("loadCommsDeliveries", {
                status: e.target.value || undefined,
              });
            }}
          >
            <option value="">{labels.allStatusesLabel}</option>
            <option value="queued">queued</option>
            <option value="sent">sent</option>
            <option value="failed">failed</option>
          </select>
        </div>

        <AdminListState
          loading={loading}
          error={loadError}
          itemCount={rows.length}
          hasFilters={statusFilter !== ""}
          loadingLabel={labels.loadingLabel}
          retryLabel={labels.retryLabel}
          onRetry={reload}
          emptyMessage={labels.emptyLabel}
          noMatchesMessage={labels.noMatchingLabel}
          clearFiltersLabel={labels.clearFiltersLabel}
          onClearFilters={() => {
            setStatusFilter("");
            void executeAction("loadCommsDeliveries", {});
          }}
          pagination={
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={loading || cursors.length <= 1}
                onClick={goPrevious}
              >
                {labels.previousPageLabel}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={loading || !page?.nextCursor}
                onClick={goNext}
              >
                {labels.nextPageLabel}
              </Button>
            </div>
          }
        >
          <DeliveriesTable labels={labels} rows={rows} loading={loading} onRefresh={reload} />
        </AdminListState>
      </CardContent>
    </Card>
  );
}

/**
 * The page opens because the projection included it; the write scope only narrows the delivery controls
 * (ADMIN-ACCESS §5.1). A failed session read used to print a role message for this panel.
 */
export function CommsDeliveriesAdmin(props: ComponentCtx<CommsDeliveriesLabels>) {
  const write = useAdminRouteState("integrations");
  return (
    <AdminWriteScope state={write.state} onRetry={write.retry}>
      <CommsDeliveriesAdminBody {...props} />
    </AdminWriteScope>
  );
}
