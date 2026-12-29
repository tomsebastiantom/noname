import type { HistoryChange, ResourceLifecycle } from "@noname/contracts";
import { useEffect, useState } from "react";
import { Badge } from "../../../components/ui/badge";
import { Button } from "../../../components/ui/button";
import { Input } from "../../../components/ui/input";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import type { ResourceHistoryLabels, ResourceHistoryPanelLabels } from "./resource-history-labels";

export type ResourceHistoryEntry = {
  id: string;
  revision: number;
  actor: { type: string; id: string };
  createdAt: string;
  action: string;
  changes: HistoryChange[];
  /** Optional domain detail, e.g. the locale/shared scope a publish applied. */
  scope?: string;
};

export type ResourceHistoryFilters = {
  from: string;
  to: string;
  actor: string;
  action: string;
  changedField: string;
};

export type ResourceHistoryPanelProps = {
  labels: ResourceHistoryPanelLabels;
  previousLabel: string;
  nextLabel: string;
  entries: readonly ResourceHistoryEntry[];
  lifecycle: ResourceLifecycle | null;
  loading: boolean;
  error: string | null;
  filters: ResourceHistoryFilters;
  hasPrevious: boolean;
  hasNext: boolean;
  canWrite: boolean;
  unarchiving: boolean;
  archiving?: boolean;
  /** Owner assign/clear in flight; keeps the owner buttons visible but disabled. */
  ownerBusy?: boolean;
  onApplyFilters: (filters: ResourceHistoryFilters) => void;
  onClearFilters: () => void;
  onPrevious: () => void;
  onNext: () => void;
  onAssignOwner: () => void;
  onClearOwner: () => void;
  onArchive?: () => void;
  onUnarchive: () => void;
};

function displayValue(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "string") return value.length > 120 ? `${value.slice(0, 117)}…` : value;
  try {
    const text = JSON.stringify(value);
    return text.length > 120 ? `${text.slice(0, 117)}…` : text;
  } catch {
    return String(value);
  }
}

function displayTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function actionText(action: string): string {
  return action.replaceAll("_", " ");
}

function staleReasonText(reason: string, labels: ResourceHistoryLabels): string {
  switch (reason) {
    case "owner_missing":
      return labels.staleReasonOwnerMissingLabel;
    case "unused_for_period":
      return labels.staleReasonUnusedLabel;
    case "never_published":
      return labels.staleReasonNeverPublishedLabel;
    case "not_updated_for_period":
      return labels.staleReasonNotUpdatedLabel;
    default:
      return reason;
  }
}

function fillCount(template: string, count: number, days: number): string {
  return template.replaceAll("{count}", String(count)).replaceAll("{days}", String(days));
}

/**
 * Shared, presentational history/lifecycle panel. It owns no fetch and no storage semantics;
 * each domain passes its own entries/actions through the catalog or editor host.
 */
export function ResourceHistoryPanel({
  labels,
  previousLabel,
  nextLabel,
  entries,
  lifecycle,
  loading,
  error,
  filters,
  hasPrevious,
  hasNext,
  canWrite,
  unarchiving,
  archiving = false,
  ownerBusy = false,
  onApplyFilters,
  onClearFilters,
  onPrevious,
  onNext,
  onAssignOwner,
  onClearOwner,
  onArchive,
  onUnarchive,
}: ResourceHistoryPanelProps) {
  const [draft, setDraft] = useState(filters);
  const { from, to, actor, action, changedField } = filters;
  useEffect(() => {
    setDraft({ from, to, actor, action, changedField });
  }, [from, to, actor, action, changedField]);
  return (
    <section className="space-y-4 border-t pt-4">
      <div className="space-y-1">
        <h3 className="text-sm font-semibold">{labels.editHistoryTitle}</h3>
        <p className="text-xs text-muted-foreground">{labels.editHistoryDescription}</p>
      </div>

      {lifecycle ? (
        <div className="grid gap-3 rounded-md border p-3 text-sm md:grid-cols-3">
          <div className="space-y-1">
            <p className="font-medium">{labels.ownerLabel}</p>
            <p className="text-muted-foreground">
              {lifecycle.owner
                ? `${lifecycle.owner.type}: ${lifecycle.owner.id}`
                : labels.ownerMissingLabel}
            </p>
            {canWrite ? (
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={ownerBusy}
                  onClick={onAssignOwner}
                >
                  {labels.assignOwnerLabel}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={ownerBusy}
                  onClick={onClearOwner}
                >
                  {labels.clearOwnerLabel}
                </Button>
              </div>
            ) : null}
          </div>
          <div className="space-y-1">
            <p className="font-medium">{labels.usageLabel}</p>
            {lifecycle.usage.signal === "unavailable" ? (
              <p className="text-muted-foreground">{labels.usageNeverLabel}</p>
            ) : (
              <p className="text-muted-foreground">
                {fillCount(
                  labels.usageWindowTemplate,
                  lifecycle.usage.count,
                  lifecycle.usage.windowDays,
                )}
              </p>
            )}
          </div>
          <div className="space-y-1">
            <p className="font-medium">{labels.staleLabel}</p>
            <Badge variant={lifecycle.stale.isStale ? "secondary" : "outline"}>
              {lifecycle.stale.isStale ? labels.staleLabel : labels.staleNotLabel}
            </Badge>
            {lifecycle.stale.reasons.length > 0 ? (
              <p className="text-xs text-muted-foreground">
                {lifecycle.stale.reasons
                  .map((reason) => staleReasonText(reason, labels))
                  .join(" · ")}
              </p>
            ) : null}
            {lifecycle.archived && canWrite ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={unarchiving}
                onClick={onUnarchive}
              >
                {unarchiving ? labels.unarchivingLabel : labels.unarchiveLabel}
              </Button>
            ) : null}
            {!lifecycle.archived &&
            canWrite &&
            onArchive &&
            labels.archiveLabel &&
            labels.archivingLabel ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={archiving}
                onClick={onArchive}
              >
                {archiving ? labels.archivingLabel : labels.archiveLabel}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      <div className="flex flex-wrap items-end gap-2">
        <label className="text-xs" htmlFor="resource-history-from">
          <span className="block text-muted-foreground">{labels.editHistoryFromLabel}</span>
          <Input
            id="resource-history-from"
            type="date"
            className="h-8 w-36"
            value={draft.from}
            onChange={(event) => setDraft({ ...draft, from: event.target.value })}
          />
        </label>
        <label className="text-xs" htmlFor="resource-history-to">
          <span className="block text-muted-foreground">{labels.editHistoryToLabel}</span>
          <Input
            id="resource-history-to"
            type="date"
            className="h-8 w-36"
            value={draft.to}
            onChange={(event) => setDraft({ ...draft, to: event.target.value })}
          />
        </label>
        <label className="text-xs" htmlFor="resource-history-actor">
          <span className="block text-muted-foreground">{labels.editHistoryActorFilterLabel}</span>
          <Input
            id="resource-history-actor"
            className="h-8 w-40"
            value={draft.actor}
            onChange={(event) => setDraft({ ...draft, actor: event.target.value })}
          />
        </label>
        <label className="text-xs" htmlFor="resource-history-action">
          <span className="block text-muted-foreground">{labels.editHistoryActionFilterLabel}</span>
          <Input
            id="resource-history-action"
            className="h-8 w-40"
            value={draft.action}
            onChange={(event) => setDraft({ ...draft, action: event.target.value })}
          />
        </label>
        <label className="text-xs" htmlFor="resource-history-field">
          <span className="block text-muted-foreground">{labels.editHistoryFieldFilterLabel}</span>
          <Input
            id="resource-history-field"
            className="h-8 w-40"
            value={draft.changedField}
            onChange={(event) => setDraft({ ...draft, changedField: event.target.value })}
          />
        </label>
        <Button type="button" variant="outline" size="sm" onClick={() => onApplyFilters(draft)}>
          {labels.editHistoryApplyFiltersLabel}
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={onClearFilters}>
          {labels.editHistoryClearFiltersLabel}
        </Button>
      </div>

      {loading ? (
        <p className="text-sm text-muted-foreground">{labels.editHistoryLoadingLabel}</p>
      ) : null}
      {error ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      {!loading && !error && entries.length === 0 ? (
        <p className="text-sm text-muted-foreground">{labels.editHistoryEmptyLabel}</p>
      ) : null}
      {entries.length > 0 ? (
        <ul className="divide-y rounded-md border">
          {entries.map((entry) => (
            <li key={entry.id} className="space-y-2 px-3 py-3">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                <span>
                  {labels.editHistoryRevisionLabel} {entry.revision}
                </span>
                <span>
                  {labels.editHistoryTimeLabel}: {displayTime(entry.createdAt)}
                </span>
                <span>
                  {labels.editHistoryActorLabel}: {entry.actor.id}
                </span>
                <Badge variant="outline">
                  {labels.editHistoryActionLabel}: {actionText(entry.action)}
                </Badge>
              </div>
              {entry.scope && labels.editHistoryScopeLabel ? (
                <p className="text-xs text-muted-foreground">
                  {labels.editHistoryScopeLabel}: {entry.scope}
                </p>
              ) : null}
              {entry.changes.length === 0 ? null : (
                <dl className="space-y-1 text-sm">
                  {entry.changes.map((change) => (
                    <div key={change.field} className="flex flex-wrap gap-2">
                      <dt className="font-medium">{labels.editHistoryFieldLabel}:</dt>
                      <dd className="text-muted-foreground">
                        <code>{change.field}</code> {displayValue(change.before)} →{" "}
                        {displayValue(change.after)}
                      </dd>
                    </div>
                  ))}
                </dl>
              )}
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          disabled={loading || !hasPrevious}
          onClick={onPrevious}
        >
          {previousLabel}
        </Button>
        <Button type="button" variant="outline" disabled={loading || !hasNext} onClick={onNext}>
          {nextLabel}
        </Button>
      </div>
    </section>
  );
}
