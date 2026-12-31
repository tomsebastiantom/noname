import { hasSessionHint } from "../../auth/session";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "../../components/ui/card";
import { ACCOUNT_INBOX_STATE } from "../login-state";
import { useCatalogSubmit } from "../use-catalog-submit";
import { CommsInboxPanel, type CommsInboxPanelLabels } from "./CommsInboxPanel";
import { useMountAction } from "./MountAction";
import type { ComponentCtx } from "./types";

type AccountNotificationsLabels = CommsInboxPanelLabels & {
  forbiddenLabel: string;
};

export function AccountNotificationsInbox({ props }: ComponentCtx<AccountNotificationsLabels>) {
  const labels = props;
  const loggedIn = hasSessionHint();
  const { executeAction, error, clearError } = useCatalogSubmit();

  useMountAction("loadAccountInbox");

  if (!loggedIn) {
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

  return (
    <CommsInboxPanel
      labels={labels}
      enabled={loggedIn}
      executeAction={executeAction}
      error={error}
      clearError={clearError}
      statePaths={ACCOUNT_INBOX_STATE}
      loadAction="loadAccountInbox"
      markReadAction="markAccountInboxRead"
    />
  );
}
