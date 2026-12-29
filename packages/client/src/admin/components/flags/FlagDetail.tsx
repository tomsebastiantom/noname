import type {
  EvaluationRecord,
  FlagPreviewDto,
  FlagRevision,
  ResourceLifecycle,
} from "@noname/contracts";
import { useActions, useStateValue } from "@json-render/react";
import { useEffect, useRef, useState } from "react";
import { useAdminRouteState } from "../../../auth/admin-access";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Badge } from "../../../components/ui/badge";
import { Button } from "../../../components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../../../components/ui/card";
import { Input } from "../../../components/ui/input";
import { ADMIN_STATE } from "../../../core/admin-state";
import { useCatalogSubmit } from "../../../core/use-catalog-submit";
import type { FlagRevisionFilters, FlagRow } from "../../../data/flags";
import { FlagArchiveDialog } from "./FlagArchiveDialog";
import { FlagDetailFields } from "./FlagDetailFields";
import { ResourceHistoryPanel, type ResourceHistoryEntry } from "../shared/ResourceHistoryPanel";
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
  const write = useAdminRouteState("flags");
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
  const revisions =
    (useStateValue(ADMIN_STATE.flags.revisions) as FlagRevision[] | undefined) ?? [];
  const revisionsNextCursor = useStateValue(ADMIN_STATE.flags.revisionsNextCursor) as
    string | null | undefined;
  const revisionsPageCursors = useStateValue(ADMIN_STATE.flags.revisionsPageCursors) as
    Array<string | null> | undefined;
  const revisionsLoading =
    (useStateValue(ADMIN_STATE.flags.revisionsLoading) as boolean | undefined) ?? false;
  const revisionsError = useStateValue(ADMIN_STATE.flags.revisionsError) as
    string | null | undefined;
  const revisionFilters =
    (useStateValue(ADMIN_STATE.flags.revisionFilters) as FlagRevisionFilters | undefined) ?? {};
  const lifecycle = useStateValue(ADMIN_STATE.flags.lifecycle) as
    ResourceLifecycle | null | undefined;
  const lifecycleError = useStateValue(ADMIN_STATE.flags.lifecycleError) as
    string | null | undefined;
  const lifecycleSaving =
    (useStateValue(ADMIN_STATE.flags.lifecycleSaving) as boolean | undefined) ?? false;
  const evaluation = useStateValue(ADMIN_STATE.flags.evaluation) as
    FlagPreviewDto | null | undefined;
  const evaluating =
    (useStateValue(ADMIN_STATE.flags.evaluationLoading) as boolean | undefined) ?? false;
  const evaluationError = useStateValue(ADMIN_STATE.flags.evaluationError) as
    string | null | undefined;
  const saveCatalog = useCatalogSubmit();
  const archiveCatalog = useCatalogSubmit();
  const activateCatalog = useCatalogSubmit();
  const deactivateCatalog = useCatalogSubmit();
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [subjectKind, setSubjectKind] = useState<"account" | "session" | "global">("account");
  const [subjectKey, setSubjectKey] = useState("");
  const archiveTriggerRef = useRef<HTMLButtonElement>(null);
  const executeRef = useRef(execute);
  executeRef.current = execute;

  useEffect(() => {
    if (!selectedId) return;
    const exec = executeRef.current;
    void exec({ action: "refreshFlagRevisions", params: { flagId: selectedId } });
    void exec({ action: "loadFlagLifecycle", params: { flagId: selectedId } });
  }, [selectedId, selected?.updatedAt]);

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
      : summary.kind === "inactive"
        ? labels.notServingLabel
        : flagValueText(summary.value, labels);
  const evaluationResult = evaluation?.evaluation ?? null;
  const hasPreviousHistory = (historyPageCursors?.length ?? 1) > 1;
  const hasPreviousRevisions = (revisionsPageCursors?.length ?? 1) > 1;
  const canWrite = write.state === "allowed";

  function runPreview(): void {
    void execute({
      action: "previewFlag",
      params: { flagId: current.id, subjectKind, subjectKey: subjectKey.trim() },
    });
  }

  function applyRevisionFilters(next: {
    from: string;
    to: string;
    actor: string;
    action: string;
    changedField: string;
  }): void {
    void execute({
      action: "loadFlagRevisions",
      params: {
        flagId: current.id,
        ...(next.from ? { from: next.from } : {}),
        ...(next.to ? { to: next.to } : {}),
        ...(next.actor ? { actor: next.actor } : {}),
        ...(next.action ? { action: next.action } : {}),
        ...(next.changedField ? { changedField: next.changedField } : {}),
      },
    });
  }

  const revisionEntries: ResourceHistoryEntry[] = revisions.map((entry) => ({
    id: entry.id,
    revision: entry.revision,
    actor: entry.actor,
    createdAt: entry.createdAt,
    action: entry.action,
    changes: entry.changes,
  }));

  async function archiveNow(): Promise<void> {
    setConfirmArchive(false);
    saveCatalog.reset();
    await archiveCatalog.submit({
      action: "archiveFlag",
      params: { flagId: current.id },
    });
  }

  return (
    <Card>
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
          <div className="space-y-2">
            <Alert>
              <AlertDescription>{labels.archivedNotice}</AlertDescription>
            </Alert>
            {canWrite ? (
              <Button
                type="button"
                variant="outline"
                disabled={lifecycleSaving}
                onClick={() =>
                  void execute({ action: "unarchiveFlag", params: { flagId: current.id } })
                }
              >
                {lifecycleSaving ? labels.unarchivingLabel : labels.unarchiveLabel}
              </Button>
            ) : null}
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            {selected.status === "active" && canWrite ? (
              <Button
                type="button"
                disabled={deactivateCatalog.pending}
                onClick={() =>
                  void deactivateCatalog.submit({
                    action: "updateFlag",
                    params: { flagId: current.id, status: "inactive" },
                  })
                }
              >
                {deactivateCatalog.pending ? labels.deactivatingLabel : labels.deactivateFlagLabel}
              </Button>
            ) : null}
            {selected.status === "inactive" && canWrite ? (
              <Button
                type="button"
                disabled={activateCatalog.pending}
                onClick={() =>
                  void activateCatalog.submit({
                    action: "updateFlag",
                    params: { flagId: current.id, status: "active" },
                  })
                }
              >
                {activateCatalog.pending ? labels.activatingLabel : labels.activateFlagLabel}
              </Button>
            ) : null}
            {selected.status === "inactive" ? (
              <Button
                ref={archiveTriggerRef}
                type="button"
                variant="outline"
                disabled={archiveCatalog.pending}
                onClick={() => setConfirmArchive(true)}
              >
                {archiveCatalog.pending ? labels.archivingLabel : labels.archiveLabel}
              </Button>
            ) : null}
          </div>
        )}
        {archiveCatalog.error ? (
          <Alert variant="destructive">
            <AlertDescription>{archiveCatalog.error}</AlertDescription>
          </Alert>
        ) : null}
        {activateCatalog.error ? (
          <Alert variant="destructive">
            <AlertDescription>{activateCatalog.error}</AlertDescription>
          </Alert>
        ) : null}
        {deactivateCatalog.error ? (
          <Alert variant="destructive">
            <AlertDescription>{deactivateCatalog.error}</AlertDescription>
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
            <h3 className="text-sm font-semibold">{labels.previewTitle}</h3>
            <p className="text-xs text-muted-foreground">{labels.previewDescription}</p>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <label className="text-xs" htmlFor="flag-preview-subject-kind">
              <span className="block text-muted-foreground">{labels.previewSubjectKindLabel}</span>
              <select
                id="flag-preview-subject-kind"
                className="h-9 rounded-md border border-input bg-background px-2 text-sm"
                value={subjectKind}
                onChange={(event) =>
                  setSubjectKind(event.target.value as "account" | "session" | "global")
                }
              >
                <option value="account">{labels.subjectAccountLabel}</option>
                <option value="session">{labels.subjectSessionLabel}</option>
                <option value="global">{labels.subjectGlobalLabel}</option>
              </select>
            </label>
            <label className="text-xs" htmlFor="flag-preview-subject-key">
              <span className="block text-muted-foreground">{labels.previewSubjectLabel}</span>
              <Input
                id="flag-preview-subject-key"
                className="h-9 w-64"
                value={subjectKey}
                placeholder={labels.previewSubjectPlaceholder}
                onChange={(event) => setSubjectKey(event.target.value)}
              />
            </label>
            <Button
              type="button"
              variant="outline"
              disabled={evaluating || !subjectKey.trim()}
              onClick={runPreview}
            >
              {evaluating ? labels.previewingLabel : labels.previewLabel}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">{labels.previewNoWriteLabel}</p>
          {evaluationError ? (
            <Alert variant="destructive">
              <AlertDescription>{evaluationError}</AlertDescription>
            </Alert>
          ) : null}
          {evaluationResult ? (
            <dl className="grid gap-2 rounded-md border p-3 text-sm">
              <div className="flex flex-wrap items-baseline gap-2">
                <dt className="text-muted-foreground">{labels.previewRevisionLabel}</dt>
                <dd>{evaluation?.evaluatedRevision}</dd>
              </div>
              <div className="flex flex-wrap items-baseline gap-2">
                <dt className="text-muted-foreground">{labels.previewSubjectLabel}</dt>
                <dd>{subjectKey.trim() || labels.subjectGlobalLabel}</dd>
              </div>
              <p className="text-xs text-muted-foreground">
                {evaluation?.wouldServe ? labels.previewServesLabel : labels.previewBlockedLabel}
              </p>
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
          ) : null}
        </section>

        <ResourceHistoryPanel
          labels={labels}
          previousLabel={labels.previousLabel}
          nextLabel={labels.nextLabel}
          entries={revisionEntries}
          lifecycle={lifecycle ?? null}
          loading={revisionsLoading}
          error={revisionsError ?? lifecycleError ?? null}
          filters={{
            from: revisionFilters.from ?? "",
            to: revisionFilters.to ?? "",
            actor: revisionFilters.actor ?? "",
            action: revisionFilters.action ?? "",
            changedField: revisionFilters.changedField ?? "",
          }}
          hasPrevious={hasPreviousRevisions}
          hasNext={Boolean(revisionsNextCursor)}
          canWrite={canWrite}
          unarchiving={lifecycleSaving}
          onApplyFilters={applyRevisionFilters}
          onClearFilters={() =>
            void execute({ action: "loadFlagRevisions", params: { flagId: current.id } })
          }
          onPrevious={() =>
            void execute({
              action: "previousFlagRevisionsPage",
              params: { flagId: current.id },
            })
          }
          onNext={() =>
            void execute({ action: "nextFlagRevisionsPage", params: { flagId: current.id } })
          }
          onAssignOwner={() =>
            void execute({ action: "claimFlagOwner", params: { flagId: current.id } })
          }
          onClearOwner={() =>
            void execute({ action: "clearFlagOwner", params: { flagId: current.id } })
          }
          onUnarchive={() =>
            void execute({ action: "unarchiveFlag", params: { flagId: current.id } })
          }
        />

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
