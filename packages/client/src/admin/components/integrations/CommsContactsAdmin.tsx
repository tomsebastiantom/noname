import { useStateValue } from "@json-render/react";
import { useAdminRouteAccess } from "../../../auth/admin-access";
import type { CommsContactRow, CommsObserveReport } from "../../../auth/notifications-settings";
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

type CommsContactsLabels = {
  title: string;
  description: string | null;
  loadingLabel: string;
  forbiddenLabel: string;
  emptyLabel: string;
  refreshLabel: string;
  explainLabel: string;
  explainingLabel: string;
  decisionAllowedLabel: string;
  decisionBlockedLabel: string;
  observeTitle: string;
  observeEmptyLabel: string;
  observeBlockedLabel: string;
  unsubscribeLabel: string;
  deleteLabel: string;
  columns: {
    person: string;
    channels: string;
    marketing: string;
    suppressed: string;
    when: string;
    actions: string;
  };
};

type DecisionRow = {
  contactId: string;
  ok: boolean;
  reason: string | null;
  channel: string;
  purpose: string;
};

function formatWhen(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString();
}

function channelsOf(contact: CommsContactRow): string {
  const channels: string[] = [];
  if (contact.email) channels.push("email");
  if (contact.phone) channels.push("sms");
  return channels.length > 0 ? channels.join(", ") : "—";
}

function suppressionOf(contact: CommsContactRow): string {
  const reasons: string[] = [];
  if (contact.emailSuppressed) reasons.push("email");
  if (contact.phoneSuppressed) reasons.push("sms");
  return reasons.length > 0 ? reasons.join(", ") : "—";
}

export function CommsContactsAdmin({ props }: ComponentCtx<CommsContactsLabels>) {
  const labels = props;
  const canAccess = useAdminRouteAccess("integrations");
  const { executeAction } = useCatalogSubmit();

  useMountAction("loadCommsContacts", {});

  const rows = useStateValue(ADMIN_STATE.integrations.commsContacts.loaded) as
    | CommsContactRow[]
    | null
    | undefined;
  const loading =
    (useStateValue(ADMIN_STATE.integrations.commsContacts.loading) as boolean | undefined) ?? true;
  const loadError = useStateValue(ADMIN_STATE.integrations.commsContacts.error) as
    | string
    | null
    | undefined;
  const decision = useStateValue(ADMIN_STATE.integrations.commsContacts.decision) as
    | DecisionRow
    | null
    | undefined;
  const observe = useStateValue(ADMIN_STATE.integrations.commsContacts.observe) as
    | CommsObserveReport
    | null
    | undefined;

  if (canAccess === false) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>{labels.title}</CardTitle>
          {labels.description ? <CardDescription>{labels.description}</CardDescription> : null}
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted-foreground">{labels.forbiddenLabel}</p>
        </CardContent>
      </Card>
    );
  }

  if (canAccess === null) {
    return <p className="text-sm text-muted-foreground">{labels.loadingLabel}</p>;
  }

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-4">
        <div>
          <CardTitle>{labels.title}</CardTitle>
          {labels.description ? <CardDescription>{labels.description}</CardDescription> : null}
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={loading}
          onClick={() => void executeAction("loadCommsContacts", {})}
        >
          {labels.refreshLabel}
        </Button>
      </CardHeader>
      <CardContent className="space-y-4">
        {loadError ? (
          <Alert variant="destructive">
            <AlertDescription>{loadError}</AlertDescription>
          </Alert>
        ) : null}

        {observe?.mode === "observe" ? (
          <div className="rounded-md border bg-muted/30 p-3 text-sm">
            <p className="font-medium">{labels.observeTitle}</p>
            {observe.wouldSkip.length === 0 ? (
              <p className="text-muted-foreground">{labels.observeEmptyLabel}</p>
            ) : (
              <ul className="mt-1 space-y-1 text-muted-foreground">
                {observe.wouldSkip.map((row) => (
                  <li key={row.reason}>
                    {row.reason}: {row.count} {labels.observeBlockedLabel}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}

        {loading ? (
          <p className="text-sm text-muted-foreground">{labels.loadingLabel}</p>
        ) : (rows ?? []).length === 0 ? (
          <p className="text-sm text-muted-foreground">{labels.emptyLabel}</p>
        ) : (
          <div className="overflow-x-auto rounded-md border">
            <table className="w-full text-sm">
              <thead className="border-b bg-muted/40 text-left">
                <tr>
                  <th className="px-3 py-2 font-medium">{labels.columns.person}</th>
                  <th className="px-3 py-2 font-medium">{labels.columns.channels}</th>
                  <th className="px-3 py-2 font-medium">{labels.columns.marketing}</th>
                  <th className="px-3 py-2 font-medium">{labels.columns.suppressed}</th>
                  <th className="px-3 py-2 font-medium">{labels.columns.when}</th>
                  <th className="px-3 py-2 font-medium">{labels.columns.actions}</th>
                </tr>
              </thead>
              <tbody>
                {(rows ?? []).map((row) => {
                  const rowDecision = decision && decision.contactId === row.id ? decision : null;
                  return (
                    <tr key={row.id} className="border-b align-top last:border-0">
                      <td className="px-3 py-2">
                        <div>{row.email ?? row.phone ?? row.userId ?? row.id}</div>
                        {row.email && row.phone ? (
                          <div className="text-xs text-muted-foreground">{row.phone}</div>
                        ) : null}
                      </td>
                      <td className="px-3 py-2">{channelsOf(row)}</td>
                      <td className="px-3 py-2">{row.marketingConsent}</td>
                      <td className="px-3 py-2">{suppressionOf(row)}</td>
                      <td className="px-3 py-2 whitespace-nowrap">{formatWhen(row.createdAt)}</td>
                      <td className="px-3 py-2">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={loading}
                          onClick={() =>
                            void executeAction("explainCommsContact", {
                              contactId: row.id,
                              channel: row.phone ? "sms" : "email",
                              purpose: "marketing",
                            })
                          }
                        >
                          {labels.explainLabel}
                        </Button>
                        {rowDecision ? (
                          <p
                            className={
                              rowDecision.ok
                                ? "mt-2 text-xs text-muted-foreground"
                                : "mt-2 text-xs text-destructive"
                            }
                          >
                            {rowDecision.ok
                              ? labels.decisionAllowedLabel
                              : `${labels.decisionBlockedLabel}: ${rowDecision.reason ?? "—"}`}
                          </p>
                        ) : null}
                        <div className="mt-2 flex gap-2">
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={loading}
                            onClick={() =>
                              void executeAction("withdrawCommsConsent", { contactId: row.id })
                            }
                          >
                            {labels.unsubscribeLabel}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={loading}
                            onClick={() =>
                              void executeAction("deleteCommsContact", { contactId: row.id })
                            }
                          >
                            {labels.deleteLabel}
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
