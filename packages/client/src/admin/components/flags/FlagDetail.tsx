import type { EvaluationRecord, EvaluationResult } from "@noname/contracts";
import { useActions, useStateValue } from "@json-render/react";
import { useRef, useState } from "react";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Badge } from "../../../components/ui/badge";
import { Button } from "../../../components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../../../components/ui/card";
import { ADMIN_STATE } from "../../../core/admin-state";
import { useCatalogSubmit } from "../../../core/use-catalog-submit";
import type { FlagRow } from "../../../data/flags";
import { FlagArchiveDialog } from "./FlagArchiveDialog";
import { FlagDetailFields } from "./FlagDetailFields";
import {
  flagMatchedRuleText,
  flagReasonText,
  flagStatusText,
  flagSubjectText,
  flagTypeText,
  flagValueText,
} from "./flag-display";
import type { FeatureFlagsAdminLabels } from "./flags-labels";
import { flagValueSummary } from "./flags-model";

function historyTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function ReasonDisplay({
  reason,
  labels,
}: Readonly<{ reason: string; labels: FeatureFlagsAdminLabels }>) {
  const localized = flagReasonText(reason, labels);
  return (
    <>
      <span>{localized}</span>
      {localized !== reason ? (
        <code className="ml-2 text-xs text-muted-foreground">{reason}</code>
      ) : null}
    </>
  );
}

/**
 * The flag detail/editor for the selected list row.
 *
 * One route, one panel: the list stays the entry and the detail renders in place. All reads and
 * writes go through catalog actions and `$state`; this component never fetches.
 */
export function FlagDetail({ labels }: Readonly<{ labels: FeatureFlagsAdminLabels }>) {
  const { execute } = useActions();
  const selectedId = useStateValue(ADMIN_STATE.flags.selectedId) as string | null | undefined;
  const selected = useStateValue(ADMIN_STATE.flags.selected) as FlagRow | null | undefined;
  const loading =
    (useStateValue(ADMIN_STATE.flags.selectedLoading) as boolean | undefined) ?? false;
  const loadError = useStateValue(ADMIN_STATE.flags.selectedError) as string | null | undefined;
  const history =
    (useStateValue(ADMIN_STATE.flags.history) as EvaluationRecord[] | undefined) ?? [];
  const historyNextCursor = useStateValue(ADMIN_STATE.flags.historyNextCursor) as
    string | null | undefined;
  const historyPageCursors = useStateValue(ADMIN_STATE.flags.historyPageCursors) as
    Array<string | null> | undefined;
  const historyLoading =
    (useStateValue(ADMIN_STATE.flags.historyLoading) as boolean | undefined) ?? false;
  const historyError = useStateValue(ADMIN_STATE.flags.historyError) as string | null | undefined;
  const evaluation = useStateValue(ADMIN_STATE.flags.evaluation) as
    EvaluationResult[] | null | undefined;
  const evaluating =
    (useStateValue(ADMIN_STATE.flags.evaluationLoading) as boolean | undefined) ?? false;
  const evaluationError = useStateValue(ADMIN_STATE.flags.evaluationError) as
    string | null | undefined;
  const saveCatalog = useCatalogSubmit();
  const archiveCatalog = useCatalogSubmit();
  const [confirmArchive, setConfirmArchive] = useState(false);
  const archiveTriggerRef = useRef<HTMLButtonElement>(null);

  if (!selectedId) return null;
  if (!selected) {
    if (loading) {
      return <p className="text-sm text-muted-foreground">{labels.detailLoadingLabel}</p>;
    }
    return loadError ? (
      <Alert variant="destructive">
        <AlertDescription>{loadError}</AlertDescription>
      </Alert>
    ) : null;
  }

  const current = selected;
  const archived = selected.status === "archived";
  const summary = flagValueSummary(selected);
  const currentValue =
    summary.kind === "targeted"
      ? labels.currentValueTargetedLabel
      : flagValueText(summary.value, labels);
  const evaluationResults = evaluation ?? null;
  const evaluationResult =
    evaluationResults?.find((entry) => entry.flagKey === selected.key) ?? null;
  const hasPreviousHistory = (historyPageCursors?.length ?? 1) > 1;

  function runEvaluation(): void {
    void (async () => {
      await execute({ action: "evaluateFlag", params: { flagKey: current.key } });
      await execute({ action: "loadFlagHistory", params: { flagId: current.id } });
    })();
  }

  async function archiveNow(): Promise<void> {
    setConfirmArchive(false);
    saveCatalog.reset();
    await archiveCatalog.submit({
      action: "archiveFlag",
      params: { flagId: current.id },
    });
  }

  return (
    <Card className="max-w-4xl">
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle>{labels.detailTitle}</CardTitle>
            <p className="mt-1 font-mono text-sm text-muted-foreground">{selected.key}</p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void execute({ action: "clearFlagDetail" })}
          >
            {labels.closeDetailLabel}
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
          <span className="flex items-center gap-2">
            <span className="text-muted-foreground">{labels.typeLabel}:</span>
            <Badge variant="outline">{flagTypeText(selected.type, labels)}</Badge>
          </span>
          <span className="flex items-center gap-2">
            <span className="text-muted-foreground">{labels.statusLabel}:</span>
            <Badge variant={selected.status === "active" ? "default" : "secondary"}>
              {flagStatusText(selected.status, labels)}
            </Badge>
          </span>
          <span className="flex items-center gap-2">
            <span className="text-muted-foreground">{labels.currentValueLabel}:</span>
            <Badge variant={summary.kind === "targeted" ? "outline" : "secondary"}>
              {currentValue}
            </Badge>
          </span>
        </div>

        {archived ? (
          <Alert>
            <AlertDescription>{labels.archivedNotice}</AlertDescription>
          </Alert>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              ref={archiveTriggerRef}
              type="button"
              variant="outline"
              disabled={archiveCatalog.pending}
              onClick={() => setConfirmArchive(true)}
            >
              {archiveCatalog.pending ? labels.archivingLabel : labels.archiveLabel}
            </Button>
          </div>
        )}
        {archiveCatalog.error ? (
          <Alert variant="destructive">
            <AlertDescription>{archiveCatalog.error}</AlertDescription>
          </Alert>
        ) : null}

        <FlagDetailFields
          key={`${selected.id}:${selected.updatedAt}`}
          flag={selected}
          labels={labels}
          saveCatalog={saveCatalog}
        />

        <section className="space-y-3 border-t pt-4">
          <div className="space-y-1">
            <h3 className="text-sm font-semibold">{labels.evaluationTitle}</h3>
            <p className="text-xs text-muted-foreground">{labels.evaluationDescription}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" disabled={evaluating} onClick={runEvaluation}>
              {evaluating ? labels.evaluatingLabel : labels.evaluateLabel}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">{labels.evaluationSubjectHint}</p>
          {evaluationError ? (
            <Alert variant="destructive">
              <AlertDescription>{evaluationError}</AlertDescription>
            </Alert>
          ) : null}
          {evaluationResult ? (
            <dl className="grid gap-2 rounded-md border p-3 text-sm">
              <div className="flex flex-wrap items-baseline gap-2">
                <dt className="text-muted-foreground">{labels.evaluationValueLabel}</dt>
                <dd>
                  <Badge variant="secondary">{flagValueText(evaluationResult.value, labels)}</Badge>
                </dd>
              </div>
              <div className="flex flex-wrap items-baseline gap-2">
                <dt className="text-muted-foreground">{labels.matchedRuleLabel}</dt>
                <dd>
                  {evaluationResult.matchedRule === null
                    ? labels.noMatchedRuleLabel
                    : flagMatchedRuleText(evaluationResult.matchedRule, labels)}
                </dd>
              </div>
              <div className="flex flex-wrap items-baseline gap-2">
                <dt className="text-muted-foreground">{labels.reasonLabel}</dt>
                <dd>
                  <ReasonDisplay reason={evaluationResult.reason} labels={labels} />
                </dd>
              </div>
            </dl>
          ) : evaluationResults !== null && !evaluating && !evaluationError ? (
            <p className="text-sm text-muted-foreground">{labels.evaluationEmptyLabel}</p>
          ) : null}
        </section>

        <section className="space-y-3 border-t pt-4">
          <div className="space-y-1">
            <h3 className="text-sm font-semibold">{labels.historyTitle}</h3>
            <p className="text-xs text-muted-foreground">{labels.historyDescription}</p>
          </div>
          {historyLoading ? (
            <p className="text-sm text-muted-foreground">{labels.historyLoadingLabel}</p>
          ) : null}
          {historyError ? (
            <Alert variant="destructive">
              <AlertDescription>{historyError}</AlertDescription>
            </Alert>
          ) : null}
          {!historyLoading && !historyError && history.length === 0 ? (
            <p className="text-sm text-muted-foreground">{labels.historyEmptyLabel}</p>
          ) : null}
          {history.length > 0 ? (
            <ul className="divide-y rounded-md border">
              {history.map((record) => (
                <li key={record.id} className="space-y-1 px-3 py-2">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                    <span>
                      {labels.historyTimeLabel}: {historyTime(record.evaluatedAt)}
                    </span>
                    <span>
                      {labels.historySubjectLabel}: {flagSubjectText(record.subjectKind, labels)}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                    <Badge variant="outline">{flagValueText(record.value, labels)}</Badge>
                    <span>
                      {labels.matchedRuleLabel}: {flagMatchedRuleText(record.matchedRule, labels)}
                    </span>
                    <span>
                      {labels.reasonLabel}: <ReasonDisplay reason={record.reason} labels={labels} />
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={historyLoading || !hasPreviousHistory}
              onClick={() =>
                void execute({
                  action: "previousFlagHistoryPage",
                  params: { flagId: selected.id },
                })
              }
            >
              {labels.previousLabel}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={historyLoading || !historyNextCursor}
              onClick={() =>
                void execute({
                  action: "nextFlagHistoryPage",
                  params: { flagId: selected.id },
                })
              }
            >
              {labels.nextLabel}
            </Button>
          </div>
        </section>
      </CardContent>
      {confirmArchive ? (
        <FlagArchiveDialog
          labels={labels}
          flagKey={selected.key}
          onConfirm={() => void archiveNow()}
          onCancel={() => setConfirmArchive(false)}
          triggerRef={archiveTriggerRef}
        />
      ) : null}
    </Card>
  );
}
