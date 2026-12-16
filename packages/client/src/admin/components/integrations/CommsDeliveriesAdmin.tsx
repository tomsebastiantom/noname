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

type CommsDeliveriesLabels = {
  title: string;
  description: string | null;
  loadingLabel: string;
  forbiddenLabel: string;
  emptyLabel: string;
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

  if (rows.length === 0) {
    return <p className="text-sm text-muted-foreground">{labels.emptyLabel}</p>;
  }

  return (
    <div className="space-y-3">
      {error ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      <div className="overflow-x-auto rounded-md border">
        <table className="w-full text-sm">
          <thead className="border-b bg-muted/40 text-left">
            <tr>
              <th className="px-3 py-2 font-medium">{labels.columns.when}</th>
              <th className="px-3 py-2 font-medium">{labels.columns.status}</th>
              <th className="px-3 py-2 font-medium">{labels.columns.to}</th>
              <th className="px-3 py-2 font-medium">{labels.columns.subject}</th>
              <th className="px-3 py-2 font-medium">{labels.columns.trigger}</th>
              <th className="px-3 py-2 font-medium">{labels.columns.attempts}</th>
              <th className="px-3 py-2 font-medium">{labels.columns.engagement}</th>
              <th className="px-3 py-2 font-medium">{labels.columns.actions}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id} className="border-b last:border-0">
                <td className="px-3 py-2 whitespace-nowrap">{formatWhen(row.createdAt)}</td>
                <td className="px-3 py-2">{row.status}</td>
                <td className="px-3 py-2">{row.toAddress}</td>
                <td className="px-3 py-2 max-w-[200px] truncate">{row.subject ?? "—"}</td>
                <td className="px-3 py-2">{row.trigger ?? row.templateId ?? "—"}</td>
                <td className="px-3 py-2">{row.attemptCount}</td>
                <td className="px-3 py-2 text-xs text-muted-foreground">
                  {formatEngagement(row.events)}
                </td>
                <td className="px-3 py-2">
                  {row.status === "failed" ? (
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
                    "—"
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function CommsDeliveriesAdminBody({ props }: ComponentCtx<CommsDeliveriesLabels>) {
  const labels = props;
  const { executeAction } = useCatalogSubmit();

  useMountAction("loadCommsDeliveries", {});

  const page = useStateValue(ADMIN_STATE.integrations.commsDeliveries.loaded) as
    | { items: CommsDeliveryRow[]; nextCursor: string | null }
    | null
    | undefined;
  const rows = page?.items ?? [];
  const loading =
    (useStateValue(ADMIN_STATE.integrations.commsDeliveries.loading) as boolean | undefined) ??
    true;
  const loadError = useStateValue(ADMIN_STATE.integrations.commsDeliveries.error) as
    | string
    | null
    | undefined;
  const [statusFilter, setStatusFilter] = useState<string>("");
  // The server returns a forward cursor only. Previous replays a cursor saved when Next succeeded.
  const [cursors, setCursors] = useState<Array<string | null>>([null]);
  const currentCursor = cursors[cursors.length - 1] ?? null;

  function reload() {
    void executeAction("loadCommsDeliveries", {
      status: statusFilter || undefined,
      ...(currentCursor ? { cursor: currentCursor } : {}),
    });
  }

  function goNext() {
    if (!page?.nextCursor) return;
    const target = page.nextCursor;
    setCursors((history) => [...history, target]);
    void executeAction("loadCommsDeliveries", {
      status: statusFilter || undefined,
      cursor: target,
    });
  }

  function goPrevious() {
    if (cursors.length <= 1) return;
    const target = cursors[cursors.length - 2] ?? null;
    setCursors((history) => history.slice(0, -1));
    void executeAction("loadCommsDeliveries", {
      status: statusFilter || undefined,
      ...(target ? { cursor: target } : {}),
    });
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
        {loadError ? (
          <Alert variant="destructive">
            <AlertDescription>{loadError}</AlertDescription>
          </Alert>
        ) : null}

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
              setCursors([null]);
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

        {loading ? (
          <p className="text-sm text-muted-foreground">{labels.loadingLabel}</p>
        ) : (
          <>
            <DeliveriesTable labels={labels} rows={rows} loading={loading} onRefresh={reload} />
            {rows.length > 0 || cursors.length > 1 ? (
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
            ) : null}
          </>
        )}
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
