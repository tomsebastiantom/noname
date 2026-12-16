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
import { mergeCatalogError, useCatalogSubmit } from "../../../core/use-catalog-submit";
import { AdminWriteScope } from "../shared/AdminWriteScope";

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
  if (rows.length === 0) {
    return <p className="text-sm text-muted-foreground">{labels.emptyLabel}</p>;
  }

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b text-left text-muted-foreground">
            <th className="py-2 pr-4">{labels.columns.url}</th>
            <th className="py-2 pr-4">{labels.columns.events}</th>
            <th className="py-2 pr-4">{labels.columns.status}</th>
            <th className="py-2 pr-4">{labels.columns.failures}</th>
            <th className="py-2">{labels.columns.actions}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id} className="border-b align-top">
              <td className="py-2 pr-4 font-mono text-xs break-all">{row.url}</td>
              <td className="py-2 pr-4">{row.eventTypes.join(", ")}</td>
              <td className="py-2 pr-4">
                {row.enabled ? labels.enabledLabel : labels.disabledLabel}
              </td>
              <td className="py-2 pr-4">{row.consecutiveFailures}</td>
              <td className="py-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={deletingId === row.id}
                  onClick={() => void onDelete(row.id)}
                >
                  {deletingId === row.id ? labels.deletingLabel : labels.deleteLabel}
                </Button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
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
  if (rows.length === 0) {
    return <p className="text-sm text-muted-foreground">{labels.deliveriesEmptyLabel}</p>;
  }

  return (
    <div className="space-y-3">
      {error ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b text-left text-muted-foreground">
              <th className="py-2 pr-4">{labels.columns.when}</th>
              <th className="py-2 pr-4">{labels.columns.eventType}</th>
              <th className="py-2 pr-4">{labels.columns.status}</th>
              <th className="py-2 pr-4">{labels.columns.attempts}</th>
              <th className="py-2 pr-4">{labels.columns.httpStatus}</th>
              <th className="py-2">{labels.columns.actions}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id} className="border-b">
                <td className="py-2 pr-4">{formatWhen(row.createdAt)}</td>
                <td className="py-2 pr-4 font-mono text-xs">{row.eventType}</td>
                <td className="py-2 pr-4">{row.status}</td>
                <td className="py-2 pr-4">{row.attemptCount}</td>
                <td className="py-2 pr-4">{row.lastStatusCode ?? "—"}</td>
                <td className="py-2">
                  {row.status === "failed" ? (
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

function WebhookSubscriptionsAdminBody({ props }: ComponentCtx<WebhookSubscriptionsLabels>) {
  const labels = props;
  const catalog = useCatalogSubmit();
  const { submit, executeAction, error, reset } = catalog;
  useMountAction("loadWebhookSubscriptions");
  useMountAction("loadWebhookOutboundDeliveries");

  const loading =
    (useStateValue(ADMIN_STATE.integrations.webhooks.loading) as boolean | undefined) ?? true;
  const loadError = useStateValue(ADMIN_STATE.integrations.webhooks.error) as
    | string
    | null
    | undefined;
  const subscriptions =
    (useStateValue(ADMIN_STATE.integrations.webhooks.loaded) as
      | WebhookSubscriptionRow[]
      | null
      | undefined) ?? [];
  const subscriptionsNextCursor = useStateValue(
    ADMIN_STATE.integrations.webhooks.nextCursor,
  ) as string | null | undefined;
  const subscriptionsCursors =
    (useStateValue(ADMIN_STATE.integrations.webhooks.cursors) as
      | Array<string | null>
      | undefined) ?? [null];
  const deliveriesLoading =
    (useStateValue(ADMIN_STATE.integrations.webhookDeliveries.loading) as boolean | undefined) ??
    true;
  const deliveriesError = useStateValue(ADMIN_STATE.integrations.webhookDeliveries.error) as
    | string
    | null
    | undefined;
  const deliveries =
    (useStateValue(ADMIN_STATE.integrations.webhookDeliveries.loaded) as
      | WebhookOutboundDeliveryRow[]
      | null
      | undefined) ?? [];
  const deliveriesNextCursor = useStateValue(
    ADMIN_STATE.integrations.webhookDeliveries.nextCursor,
  ) as string | null | undefined;
  const deliveriesCursors =
    (useStateValue(ADMIN_STATE.integrations.webhookDeliveries.cursors) as
      | Array<string | null>
      | undefined) ?? [null];

  const [url, setUrl] = useState("");
  const [eventTypes, setEventTypes] = useState(labels.eventTypesDefault);
  const [description, setDescription] = useState("");
  const [creating, setCreating] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [retryError, setRetryError] = useState<string | null>(null);

  async function refreshAll() {
    await Promise.all([
      executeAction("loadWebhookSubscriptions"),
      executeAction("loadWebhookOutboundDeliveries"),
    ]);
  }

  function nextSubscriptionsPage(): void {
    if (!subscriptionsNextCursor) return;
    void executeAction("loadWebhookSubscriptions", {
      cursor: subscriptionsNextCursor,
      cursors: [...subscriptionsCursors, subscriptionsNextCursor],
    });
  }

  function previousSubscriptionsPage(): void {
    if (subscriptionsCursors.length <= 1) return;
    const history = subscriptionsCursors.slice(0, -1);
    void executeAction("loadWebhookSubscriptions", {
      cursor: history[history.length - 1] ?? null,
      cursors: history,
    });
  }

  function nextDeliveriesPage(): void {
    if (!deliveriesNextCursor) return;
    void executeAction("loadWebhookOutboundDeliveries", {
      cursor: deliveriesNextCursor,
      cursors: [...deliveriesCursors, deliveriesNextCursor],
    });
  }

  function previousDeliveriesPage(): void {
    if (deliveriesCursors.length <= 1) return;
    const history = deliveriesCursors.slice(0, -1);
    void executeAction("loadWebhookOutboundDeliveries", {
      cursor: history[history.length - 1] ?? null,
      cursors: history,
    });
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
        {mergeCatalogError(error, loadError) ? (
          <Alert variant="destructive">
            <AlertDescription>{mergeCatalogError(error, loadError)}</AlertDescription>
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
          {loading ? (
            <p className="text-sm text-muted-foreground">{labels.loadingLabel}</p>
          ) : (
            <>
              <SubscriptionsTable
                rows={subscriptions}
                labels={labels}
                onDelete={(id) => void handleDelete(id)}
                deletingId={deletingId}
              />
              {subscriptions.length > 0 || subscriptionsCursors.length > 1 ? (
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
              ) : null}
            </>
          )}
        </div>

        <div className="space-y-3">
          <h3 className="text-sm font-medium">{labels.deliveriesTitle}</h3>
          {mergeCatalogError(null, deliveriesError) ? (
            <Alert variant="destructive">
              <AlertDescription>{mergeCatalogError(null, deliveriesError)}</AlertDescription>
            </Alert>
          ) : null}
          {deliveriesLoading ? (
            <p className="text-sm text-muted-foreground">{labels.loadingLabel}</p>
          ) : (
            <>
              <OutboundDeliveriesTable
                rows={deliveries}
                labels={labels}
                loading={deliveriesLoading}
                retryingId={retryingId}
                error={retryError}
                onRetry={(id) => void handleRetry(id)}
              />
              {deliveries.length > 0 || deliveriesCursors.length > 1 ? (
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
              ) : null}
            </>
          )}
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
