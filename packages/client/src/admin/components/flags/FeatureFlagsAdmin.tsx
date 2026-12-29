import { useActions, useStateValue } from "@json-render/react";
import { useState } from "react";
import { useAdminRouteState } from "../../../auth/admin-access";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Badge } from "../../../components/ui/badge";
import { Button } from "../../../components/ui/button";
import { Card, CardContent } from "../../../components/ui/card";
import { ADMIN_STATE } from "../../../core/admin-state";
import type { ComponentCtx } from "../../../core/components/types";
import { useCatalogSubmit } from "../../../core/use-catalog-submit";
import type { FlagRow } from "../../../data/flags";
import { AdminWriteScope } from "../shared/AdminWriteScope";
import { AdminListState } from "../shared/AdminListState";
import { FlagDetail } from "./FlagDetail";
import { flagStatusText, flagTypeText, flagValueText } from "./flag-display";
import type { FeatureFlagsAdminLabels } from "./flags-labels";
import {
  canQuickToggle,
  flagValueSummary,
  quickToggleUpdate,
  quickToggleValue,
} from "./flags-model";

export function FeatureFlagsAdmin({ props }: ComponentCtx<FeatureFlagsAdminLabels>) {
  const labels = props;
  // The panel is in the document, so the page may open; the state only decides whether the write controls may be used.
  const write = useAdminRouteState("flags");
  const catalog = useCatalogSubmit();
  const { submit, error } = catalog;
  const { execute } = useActions();

  const flags = (useStateValue(ADMIN_STATE.flags.flags) as FlagRow[] | undefined) ?? [];
  const selectedId = useStateValue(ADMIN_STATE.flags.selectedId) as string | null | undefined;
  const loading = (useStateValue(ADMIN_STATE.flags.loading) as boolean | undefined) ?? true;
  const nextCursor = useStateValue(ADMIN_STATE.flags.nextCursor) as string | null | undefined;
  const pageCursors = useStateValue(ADMIN_STATE.flags.pageCursors) as
    Array<string | null> | undefined;
  const hasPreviousPage = (pageCursors?.length ?? 1) > 1;
  const loadError = useStateValue(ADMIN_STATE.flags.error) as string | null | undefined;
  const [toggling, setToggling] = useState<string | null>(null);

  async function toggleDefault(flag: FlagRow) {
    const current = quickToggleValue(flag);
    if (current === null) return;
    await submit({
      action: "updateFlag",
      params: { flagId: flag.id, ...quickToggleUpdate(flag, !current) },
      onPendingChange: (pending) => setToggling(pending ? flag.id : null),
    });
  }

  function openDetail(flag: FlagRow): void {
    void execute({ action: "loadFlagDetail", params: { flagId: flag.id } });
    void execute({ action: "loadFlagHistory", params: { flagId: flag.id } });
  }

  const pager = (
    <div className="flex flex-wrap items-center justify-end gap-2">
      <Button
        type="button"
        variant="outline"
        disabled={loading || !hasPreviousPage}
        onClick={() => void execute({ action: "previousFlagsPage" })}
      >
        {labels.previousLabel}
      </Button>
      <Button
        type="button"
        variant="outline"
        disabled={loading || !nextCursor}
        onClick={() => void execute({ action: "nextFlagsPage" })}
      >
        {labels.nextLabel}
      </Button>
    </div>
  );

  return (
    <AdminWriteScope state={write.state} onRetry={write.retry}>
      <div className="space-y-6">
        <Card>
          <CardContent className="space-y-4 p-6">
            {error ? (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            ) : null}
            <AdminListState
              loading={loading}
              error={loadError}
              itemCount={flags.length}
              loadingLabel={labels.loadingLabel}
              retryLabel={labels.retryLabel}
              onRetry={() => void execute({ action: "listFlags" })}
              emptyMessage={labels.empty}
              pagination={pager}
            >
              <ul className="divide-y rounded-md border">
                {flags.map((flag) => {
                  const summary = flagValueSummary(flag);
                  const summaryLabel =
                    summary.kind === "targeted"
                      ? labels.targetedLabel
                      : flagValueText(summary.value, labels);
                  const quickToggleAvailable = canQuickToggle(flag);
                  const quickToggleCurrent = quickToggleAvailable ? quickToggleValue(flag) : null;
                  const noQuickToggleHint =
                    flag.status === "active"
                      ? labels.noQuickToggleHint
                      : labels.statusNoQuickToggleHint;
                  return (
                    <li
                      key={flag.id}
                      className="flex flex-wrap items-start justify-between gap-3 px-4 py-3"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="font-mono text-sm font-medium">{flag.key}</p>
                        {flag.description ? (
                          <p className="text-sm text-muted-foreground">{flag.description}</p>
                        ) : null}
                        <div className="mt-1 flex flex-wrap gap-2">
                          <Badge variant="outline">{flagTypeText(flag.type, labels)}</Badge>
                          <Badge variant={flag.status === "active" ? "default" : "secondary"}>
                            {flagStatusText(flag.status, labels)}
                          </Badge>
                          <Badge variant={summary.kind === "targeted" ? "outline" : "secondary"}>
                            {summaryLabel}
                          </Badge>
                        </div>
                      </div>
                      <div className="flex max-w-md flex-wrap items-center justify-end gap-2">
                        {quickToggleAvailable ? (
                          <Button
                            type="button"
                            variant={quickToggleCurrent === true ? "outline" : "default"}
                            disabled={toggling === flag.id}
                            onClick={() => void toggleDefault(flag)}
                          >
                            {toggling === flag.id
                              ? labels.togglingLabel
                              : quickToggleCurrent === true
                                ? labels.setDefaultOffLabel
                                : labels.setDefaultOnLabel}
                          </Button>
                        ) : (
                          <p className="max-w-xs text-xs text-muted-foreground">
                            {noQuickToggleHint}
                          </p>
                        )}
                        <Button type="button" variant="outline" onClick={() => openDetail(flag)}>
                          {labels.editLabel}
                        </Button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </AdminListState>
          </CardContent>
        </Card>
        <FlagDetail key={selectedId ?? "closed"} labels={labels} />
      </div>
    </AdminWriteScope>
  );
}
