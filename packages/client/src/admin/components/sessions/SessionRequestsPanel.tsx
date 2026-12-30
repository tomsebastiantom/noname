import type { AdminComponentProps } from "@noname/catalog";
import type { RequestTraceSummary } from "@noname/contracts";
import type { FormEvent } from "react";
import { Button } from "../../../components/ui/button";
import { Input } from "../../../components/ui/input";
import { appHref } from "../../../platform/app-url-state";
import { AdminListState } from "../shared/AdminListState";
import { DataTable, type DataTableColumn } from "../shared/DataTable";
import { formatMilliseconds } from "../shared/format-duration";
import { PagerButtons } from "../shared/PagerButtons";

type SessionsLabels = AdminComponentProps<"SessionsAdmin">;

export type SessionRequestFilterValues = {
  outcome: "" | "ok" | "error" | "rejected";
  route: string;
  minDurationMs: string;
  maxDurationMs: string;
  traceId: string;
};

export function SessionRequestsPanel({
  labels,
  items,
  loading,
  error,
  hasPrevious,
  hasNext,
  onPrevious,
  onNext,
  onRetry,
  filters,
  onApplyFilters,
  onClearFilters,
  requestsPath,
  window,
}: Readonly<{
  labels: SessionsLabels;
  items: RequestTraceSummary[];
  loading: boolean;
  error: string | null;
  hasPrevious: boolean;
  hasNext: boolean;
  onPrevious: () => void;
  onNext: () => void;
  onRetry: () => void;
  filters: SessionRequestFilterValues;
  onApplyFilters: (filters: SessionRequestFilterValues) => void;
  onClearFilters: () => void;
  requestsPath: string;
  window: { from: string; to: string };
}>) {
  const hasFilters = Boolean(
    filters.outcome ||
    filters.route.trim() ||
    filters.minDurationMs.trim() ||
    filters.maxDurationMs.trim() ||
    filters.traceId.trim(),
  );

  function outcomeText(outcome: "ok" | "error" | "rejected"): string {
    if (outcome === "error") return labels.outcomeErrorLabel;
    if (outcome === "rejected") return labels.outcomeRejectedLabel;
    return labels.outcomeOkLabel;
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const outcome = String(data.get("outcome") ?? "");
    onApplyFilters({
      outcome: outcome === "ok" || outcome === "error" || outcome === "rejected" ? outcome : "",
      route: String(data.get("route") ?? "").trim(),
      minDurationMs: String(data.get("minDurationMs") ?? "").trim(),
      maxDurationMs: String(data.get("maxDurationMs") ?? "").trim(),
      traceId: String(data.get("traceId") ?? "")
        .trim()
        .toLowerCase(),
    });
  }

  const columns: DataTableColumn<RequestTraceSummary>[] = [
    {
      key: "start",
      header: labels.requestTimeColumnHeader,
      cell: (row) => (
        <span className="whitespace-nowrap text-xs tabular-nums">
          {new Date(row.startTime).toLocaleString()}
        </span>
      ),
    },
    {
      key: "route",
      header: labels.requestRouteColumnHeader,
      cell: (row) => <span className="text-xs">{row.route ?? labels.routeUnavailableLabel}</span>,
    },
    {
      key: "outcome",
      header: labels.requestOutcomeColumnHeader,
      cell: (row) => <span className="text-xs">{outcomeText(row.outcome)}</span>,
    },
    {
      key: "duration",
      header: labels.requestDurationColumnHeader,
      cell: (row) => (
        <span className="text-xs tabular-nums">
          {formatMilliseconds(row.durationMs, labels.durationMillisecondsTemplate)}
        </span>
      ),
    },
    {
      key: "spans",
      header: labels.requestSpansColumnHeader,
      cell: (row) => <span className="text-xs tabular-nums">{row.spanCount}</span>,
    },
    {
      key: "open",
      header: "",
      cell: (row) => (
        <a
          className="text-xs underline"
          href={appHref(requestsPath, {
            from: window.from,
            to: window.to,
            trace: row.traceId,
          })}
        >
          {labels.timelineOpenRequestLabel}
        </a>
      ),
    },
  ];

  return (
    <div className="space-y-3">
      <div className="space-y-1">
        <p className="text-sm font-medium">{labels.sessionRequestsTitle}</p>
        <p className="text-xs text-muted-foreground">{labels.sessionRequestsHint}</p>
      </div>
      <form className="flex flex-wrap items-end gap-2" onSubmit={submit}>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          <span>{labels.outcomeFilterLabel}</span>
          <select
            name="outcome"
            className="rounded-md border border-input bg-background px-2 py-1.5 text-sm text-foreground"
            defaultValue={filters.outcome}
          >
            <option value="">{labels.allOutcomesLabel}</option>
            <option value="ok">{labels.outcomeOkLabel}</option>
            <option value="error">{labels.outcomeErrorLabel}</option>
            <option value="rejected">{labels.outcomeRejectedLabel}</option>
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          <span>{labels.routeFilterLabel}</span>
          <Input
            key={`route-${filters.route}`}
            name="route"
            defaultValue={filters.route}
            maxLength={160}
            placeholder={labels.routeFilterPlaceholder}
            className="w-[10rem]"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          <span>{labels.minDurationFilterLabel}</span>
          <Input
            key={`min-${filters.minDurationMs}`}
            name="minDurationMs"
            defaultValue={filters.minDurationMs}
            inputMode="numeric"
            className="w-[7rem]"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          <span>{labels.maxDurationFilterLabel}</span>
          <Input
            key={`max-${filters.maxDurationMs}`}
            name="maxDurationMs"
            defaultValue={filters.maxDurationMs}
            inputMode="numeric"
            className="w-[7rem]"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          <span>{labels.traceFilterLabel}</span>
          <Input
            key={`trace-${filters.traceId}`}
            name="traceId"
            defaultValue={filters.traceId}
            maxLength={32}
            placeholder={labels.traceFilterPlaceholder}
            className="w-[16rem] font-mono"
          />
        </label>
        <Button type="submit" size="sm">
          {labels.applyFiltersLabel}
        </Button>
        {hasFilters ? (
          <Button type="button" size="sm" variant="outline" onClick={onClearFilters}>
            {labels.clearFiltersLabel}
          </Button>
        ) : null}
      </form>
      <AdminListState
        loading={loading}
        error={error}
        itemCount={items.length}
        hasFilters={hasFilters}
        loadingLabel={labels.sessionRequestsLoadingLabel}
        retryLabel={labels.retryLabel}
        onRetry={onRetry}
        emptyMessage={labels.sessionRequestsEmptyLabel}
        clearFiltersLabel={labels.clearFiltersLabel}
        onClearFilters={onClearFilters}
        pagination={
          <PagerButtons
            previousLabel={labels.previousPageLabel}
            nextLabel={labels.nextPageLabel}
            previousDisabled={loading || !hasPrevious}
            nextDisabled={loading || !hasNext}
            onPrevious={onPrevious}
            onNext={onNext}
          />
        }
      >
        <DataTable columns={columns} rows={items} rowKey={(row) => row.traceId} />
      </AdminListState>
    </div>
  );
}
