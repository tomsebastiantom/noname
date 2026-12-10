import { useAdminRouteState } from "../../../auth/admin-access";
import type { CommsInboxPanelLabels } from "../../../core/components/CommsInboxPanel";
import { CommsInboxPanel } from "../../../core/components/CommsInboxPanel";
import { useMountAction } from "../../../core/components/MountAction";
import type { ComponentCtx } from "../../../core/components/types";
import { useCatalogSubmit } from "../../../core/use-catalog-submit";
import { AdminWriteScope } from "../shared/AdminWriteScope";

type CommsInboxLabels = CommsInboxPanelLabels & {
  forbiddenLabel: string;
};

export function CommsInboxAdmin({ props }: ComponentCtx<CommsInboxLabels>) {
  const labels = props;
  // The page is in the document, so it opens; the state only decides whether the panel's actions may run.
  const write = useAdminRouteState("integrations");
  const { executeAction, error, clearError } = useCatalogSubmit();

  useMountAction("loadCommsInbox");

  return (
    <AdminWriteScope state={write.state} onRetry={write.retry}>
      <CommsInboxPanel
        labels={labels}
        enabled={write.allowed}
        executeAction={executeAction}
        error={error}
        clearError={clearError}
      />
    </AdminWriteScope>
  );
}
