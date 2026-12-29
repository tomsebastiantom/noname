import { useStateValue } from "@json-render/react";
import { useState } from "react";
import { useAdminRouteState } from "../../../auth/admin-access";
import type {
  WebhookOutboundDeliveryRow,
  WebhookSubscriptionRow,
} from "../../../auth/webhooks-settings";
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
import { Label } from "../../../components/ui/label";
import { ADMIN_STATE } from "../../../core/admin-state";
import { useMountAction } from "../../../core/components/MountAction";
import type { ComponentCtx } from "../../../core/components/types";
import { useCatalogSubmit } from "../../../core/use-catalog-submit";
import { AdminWriteScope } from "../shared/AdminWriteScope";
import { AdminListState } from "../shared/AdminListState";
import { DataTable } from "../shared/DataTable";

type WebhookSubscriptionsLabels = {
  title: string;
  description: string | null;
  loadingLabel: string;
  forbiddenLabel: string;
  emptyLabel: string;
  refreshLabel: string;
  urlLabel: string;
  urlPlaceholder: string;
  eventTypesLabel: string;
  eventTypesDefault: string;
  eventTypesHelper: string;
  descriptionLabel: string;
  createLabel: string;
  creatingLabel: string;
  deleteLabel: string;
  deletingLabel: string;
  enabledLabel: string;
  disabledLabel: string;
  signingSecretLabel: string;
  deliveriesTitle: string;
  deliveriesEmptyLabel: string;
  retryLabel: string;
  retryingLabel: string;
  /** Optional so an older seed without these keys falls back to the English label. */
  previousPageLabel?: string;
  nextPageLabel?: string;
  columns: {
    url: string;
    events: string;
    status: string;
    failures: string;
    actions: string;
    when: string;
    eventType: string;
    attempts: string;
    httpStatus: string;
  };
};

function formatWhen(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function SubscriptionsTable({
  rows,
  labels,
  onDelete,
  deletingId,
}: {
  rows: WebhookSubscriptionRow[];
  labels: WebhookSubscriptionsLabels;
  onDelete: (id: string) => void;
  deletingId: string | null;
}) {
  return (
    <div className="overflow-x-auto">
      <DataTable
        rows={rows}
        rowKey={(row) => row.id}
        columns={[
          {
            key: "url",
            header: labels.columns.url,
            cell: (row) => <span className="font-mono text-xs break-all">{row.url}</span>,
          },
          {
            key: "events",
            header: labels.columns.events,
            cell: (row) => row.eventTypes.join(", "),
          },
          {
            key: "status",
            header: labels.columns.status,
            cell: (row) => (row.enabled ? labels.enabledLabel : labels.disabledLabel),
          },
          {
            key: "failures",
            header: labels.columns.failures,
            cell: (row) => row.consecutiveFailures,
          },
          {
            key: "actions",
            header: labels.columns.actions,
            cell: (row) => (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={deletingId === row.id}
                onClick={() => void onDelete(row.id)}
              >
                {deletingId === row.id ? labels.deletingLabel : labels.deleteLabel}
              </Button>
            ),
          },
        ]}
      />
    </div>
  );
}
function OutboundDeliveriesTable({
  rows,
  labels,
  onRetry,
  loading,
  retryingId,
  error,
}: {
  rows: WebhookOutboundDeliveryRow[];
  labels: WebhookSubscriptionsLabels;
  onRetry: (id: string) => void;
  loading: boolean;
  retryingId: string | null;
  error: string | null;
}) {
  return (
    <div className="space-y-3">
      {error ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      <div className="overflow-x-auto">
        <DataTable
          rows={rows}
          rowKey={(row) => row.id}
          columns={[
            {
              key: "when",
              header: labels.columns.when,
              cell: (row) => formatWhen(row.createdAt),
            },
            {
              key: "eventType",
              header: labels.columns.eventType,
              cell: (row) => <span className="font-mono text-xs">{row.eventType}</span>,
            },
            { key: "status", header: labels.columns.status, cell: (row) => row.status },
            { key: "attempts", header: labels.columns.attempts, cell: (row) => row.attemptCount },
            {
              key: "httpStatus",
              header: labels.columns.httpStatus,
              cell: (row) => row.lastStatusCode ?? "\u2014",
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
                    onClick={() => onRetry(row.id)}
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
    </div>
  );
}
function WebhookSubscriptionsAdminBody({ props }: ComponentCtx<WebhookSubscriptionsLabels>) {
  const labels = props;
  const catalog = useCatalogSubmit();
  const { submit, executeAction, error, reset } = catalog;
  useMountAction("loadWebhookSubscriptions");
  useMountAction("loadWebhookOutboundDeliveries");

  const loading =
    (useStateValue(ADMIN_STATE.integrations.webhooks.loading) as boolean | undefined) ?? true;
  const loadError = useStateValue(ADMIN_STATE.integrations.webhooks.error) as
    string | null | undefined;
  const subscriptions =
    (useStateValue(ADMIN_STATE.integrations.webhooks.loaded) as
      WebhookSubscriptionRow[] | null | undefined) ?? [];
  const subscriptionsNextCursor = useStateValue(ADMIN_STATE.integrations.webhooks.nextCursor) as
    string | null | undefined;
  const subscriptionsCursors = (useStateValue(ADMIN_STATE.integrations.webhooks.cursors) as
    Array<string | null> | undefined) ?? [null];
  const deliveriesLoading =
    (useStateValue(ADMIN_STATE.integrations.webhookDeliveries.loading) as boolean | undefined) ??
    true;
  const deliveriesError = useStateValue(ADMIN_STATE.integrations.webhookDeliveries.error) as
    string | null | undefined;
  const deliveries =
    (useStateValue(ADMIN_STATE.integrations.webhookDeliveries.loaded) as
      WebhookOutboundDeliveryRow[] | null | undefined) ?? [];
  const deliveriesNextCursor = useStateValue(
    ADMIN_STATE.integrations.webhookDeliveries.nextCursor,
  ) as string | null | undefined;
  const deliveriesCursors = (useStateValue(ADMIN_STATE.integrations.webhookDeliveries.cursors) as
    Array<string | null> | undefined) ?? [null];

  const [url, setUrl] = useState("");
  const [eventTypes, setEventTypes] = useState(labels.eventTypesDefault);
  const [description, setDescription] = useState("");
  const [creating, setCreating] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [retryError, setRetryError] = useState<string | null>(null);

  async function refreshAll() {
    await Promise.all([
      executeAction("reloadWebhookSubscriptions"),
      executeAction("reloadWebhookOutboundDeliveries"),
    ]);
  }

  function nextSubscriptionsPage(): void {
    if (!subscriptionsNextCursor) return;
    void executeAction("nextWebhookSubscriptionsPage", {});
  }

  function previousSubscriptionsPage(): void {
    if (subscriptionsCursors.length <= 1) return;
    void executeAction("previousWebhookSubscriptionsPage", {});
  }

  function nextDeliveriesPage(): void {
    if (!deliveriesNextCursor) return;
    void executeAction("nextWebhookDeliveriesPage", {});
  }

  function previousDeliveriesPage(): void {
    if (deliveriesCursors.length <= 1) return;
    void executeAction("previousWebhookDeliveriesPage", {});
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    reset();
    await submit({
      action: "createWebhookSubscription",
      params: {
        url: url.trim(),
        eventTypes: eventTypes
          .split(",")
          .map((value) => value.trim())
          .filter(Boolean),
        description: description.trim() || undefined,
      },
      onPendingChange: setCreating,
      onSuccess: () => {
        setUrl("");
        setDescription("");
      },
    });
  }

  async function handleDelete(id: string) {
    setDeletingId(id);
    reset();
    try {
      await submit({
        action: "deleteWebhookSubscription",
        params: { subscriptionId: id },
      });
    } finally {
      setDeletingId(null);
    }
  }

  async function handleRetry(id: string) {
    setRetryError(null);
    setRetryingId(id);
    try {
      await executeAction("retryWebhookOutboundDelivery", { deliveryId: id });
    } catch (err) {
      setRetryError(err instanceof Error ? err.message : String(err));
    } finally {
      setRetryingId(null);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{labels.title}</CardTitle>
        {labels.description ? <CardDescription>{labels.description}</CardDescription> : null}
      </CardHeader>
      <CardContent className="space-y-8">
        {error ? (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}

        <form className="space-y-4" onSubmit={(e) => void handleCreate(e)}>
          <div className="space-y-2">
            <Label htmlFor="webhook-url">{labels.urlLabel}</Label>
            <Input
              id="webhook-url"
              type="url"
              required
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder={labels.urlPlaceholder}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="webhook-events">{labels.eventTypesLabel}</Label>
            <Input
              id="webhook-events"
              value={eventTypes}
              onChange={(e) => setEventTypes(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">{labels.eventTypesHelper}</p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="webhook-description">{labels.descriptionLabel}</Label>
            <Input
              id="webhook-description"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>
          <p className="text-xs text-muted-foreground">{labels.signingSecretLabel}</p>
          <Button type="submit" disabled={creating || loading}>
            {creating ? labels.creatingLabel : labels.createLabel}
          </Button>
        </form>

        <div className="space-y-3">
          <div className="flex items-center justify-between gap-4">
            <h3 className="text-sm font-medium">{labels.title}</h3>
            <Button type="button" variant="outline" size="sm" onClick={() => void refreshAll()}>
              {labels.refreshLabel}
            </Button>
          </div>
          <AdminListState
            loading={loading}
            error={loadError}
            itemCount={subscriptions.length}
            loadingLabel={labels.loadingLabel}
            retryLabel={labels.retryLabel}
            onRetry={() => void executeAction("reloadWebhookSubscriptions")}
            emptyMessage={labels.emptyLabel}
            pagination={
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={loading || subscriptionsCursors.length <= 1}
                  onClick={previousSubscriptionsPage}
                >
                  {labels.previousPageLabel ?? "Previous"}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={loading || !subscriptionsNextCursor}
                  onClick={nextSubscriptionsPage}
                >
                  {labels.nextPageLabel ?? "Next"}
                </Button>
              </div>
            }
          >
            <SubscriptionsTable
              rows={subscriptions}
              labels={labels}
              onDelete={(id) => void handleDelete(id)}
              deletingId={deletingId}
            />
          </AdminListState>
        </div>

        <div className="space-y-3">
          <h3 className="text-sm font-medium">{labels.deliveriesTitle}</h3>
          <AdminListState
            loading={deliveriesLoading}
            error={deliveriesError}
            itemCount={deliveries.length}
            loadingLabel={labels.loadingLabel}
            retryLabel={labels.retryLabel}
            onRetry={() => void executeAction("reloadWebhookOutboundDeliveries")}
            emptyMessage={labels.deliveriesEmptyLabel}
            pagination={
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={deliveriesLoading || deliveriesCursors.length <= 1}
                  onClick={previousDeliveriesPage}
                >
                  {labels.previousPageLabel ?? "Previous"}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={deliveriesLoading || !deliveriesNextCursor}
                  onClick={nextDeliveriesPage}
                >
                  {labels.nextPageLabel ?? "Next"}
                </Button>
              </div>
            }
          >
            <OutboundDeliveriesTable
              rows={deliveries}
              labels={labels}
              loading={deliveriesLoading}
              retryingId={retryingId}
              error={retryError}
              onRetry={(id) => void handleRetry(id)}
            />
          </AdminListState>
        </div>
      </CardContent>
    </Card>
  );
}

/**
 * The page opens because the projection included it; the write scope only narrows the webhook controls
 * (ADMIN-ACCESS §5.1). A failed session read used to print a role message for this panel.
 */
export function WebhookSubscriptionsAdmin(props: ComponentCtx<WebhookSubscriptionsLabels>) {
  const write = useAdminRouteState("integrations");
  return (
    <AdminWriteScope state={write.state} onRetry={write.retry}>
      <WebhookSubscriptionsAdminBody {...props} />
    </AdminWriteScope>
  );
}
