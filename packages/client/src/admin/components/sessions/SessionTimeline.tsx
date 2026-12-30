import type { AdminComponentProps } from "@noname/catalog";
import type { SessionTimelineEntry } from "@noname/contracts";
import { Button } from "../../../components/ui/button";
import { appHref } from "../../../platform/app-url-state";
import { AdminListState } from "../shared/AdminListState";
import { DataTable, type DataTableColumn } from "../shared/DataTable";
import { PagerButtons } from "../shared/PagerButtons";

type SessionsLabels = AdminComponentProps<"SessionsAdmin">;

function formatTime(value: string): string {
  return new Date(value).toLocaleString();
}

function formatDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return minutes > 0 ? `${minutes}m ${seconds}s` : `${seconds}s`;
}

export function SessionTimeline({
  labels,
  items,
  loading,
  error,
  hasPrevious,
  hasNext,
  onPrevious,
  onNext,
  onRetry,
  onJumpReplay,
  replayAllowed,
  tracesAllowed,
  errorsPath,
  requestsPath,
  window,
}: Readonly<{
  labels: SessionsLabels;
  items: SessionTimelineEntry[];
  loading: boolean;
  error: string | null;
  hasPrevious: boolean;
  hasNext: boolean;
  onPrevious: () => void;
  onNext: () => void;
  onRetry: () => void;
  onJumpReplay: (timestampMs: number) => void;
  replayAllowed: boolean;
  tracesAllowed: boolean;
  errorsPath: string;
  requestsPath: string;
  window: { from: string; to: string };
}>) {
  function outcomeText(outcome: "ok" | "error" | "rejected"): string {
    if (outcome === "error") return labels.outcomeErrorLabel;
    if (outcome === "rejected") return labels.outcomeRejectedLabel;
    return labels.outcomeOkLabel;
  }

  const columns: DataTableColumn<SessionTimelineEntry>[] = [
    {
      key: "time",
      header: labels.timelineTimeColumnHeader,
      cell: (row) => (
        <span className="whitespace-nowrap text-xs tabular-nums">{formatTime(row.timestamp)}</span>
      ),
    },
    {
      key: "kind",
      header: labels.timelineKindColumnHeader,
      cell: (row) => (
        <span className="whitespace-nowrap text-xs">
          {row.kind === "event"
            ? labels.timelineEventKindLabel
            : row.kind === "error"
              ? labels.timelineErrorKindLabel
              : labels.timelineRequestKindLabel}
        </span>
      ),
    },
    {
      key: "detail",
      header: labels.timelineDetailColumnHeader,
      cell: (row) => {
        if (row.kind === "event") {
          return (
            <span className="text-sm">
              <span className="font-medium">{row.eventType}</span>
              {row.pageKey ? (
                <span className="text-muted-foreground"> · {row.pageKey}</span>
              ) : null}
            </span>
          );
        }
        if (row.kind === "error") {
          return (
            <span className="flex flex-wrap items-center gap-2 text-sm">
              <span className="font-medium break-words">{row.message || row.type}</span>
              <span className="text-xs text-muted-foreground">
                {row.service}
                {row.route ? ` · ${row.route}` : ""}
                {row.httpStatus ? ` · ${row.httpStatus}` : ""}
              </span>
              <a
                className="text-xs underline"
                href={appHref(errorsPath, { issue: row.issueId })}
              >
                {labels.timelineOpenIssueLabel}
              </a>
              {replayAllowed ? (
                <Button
                  type="button"
                  variant="link"
                  size="sm"
                  className="h-auto p-0 text-xs"
                  onClick={() => onJumpReplay(Date.parse(row.timestamp))}
                >
                  {labels.timelineJumpReplayLabel}
                </Button>
              ) : null}
            </span>
          );
        }
        return (
          <span className="flex flex-wrap items-center gap-2 text-sm">
            <span className="font-medium">{row.rootName}</span>
            <span className="text-xs text-muted-foreground">
              {row.route ?? ""} · {outcomeText(row.outcome)} · {formatDuration(row.durationMs)} ·{" "}
              {labels.requestSpansColumnHeader}: {row.spanCount}
            </span>
            {tracesAllowed && row.traceId ? (
              <a
                className="font-mono text-xs underline"
                href={appHref(requestsPath, {
                  from: window.from,
                  to: window.to,
                  trace: row.traceId,
                })}
              >
                {labels.timelineOpenRequestLabel}
              </a>
            ) : (
              <span className="text-xs text-muted-foreground">{labels.traceHiddenLabel}</span>
            )}
            {replayAllowed ? (
              <Button
                type="button"
                variant="link"
                size="sm"
                className="h-auto p-0 text-xs"
                onClick={() => onJumpReplay(Date.parse(row.timestamp))}
              >
                {labels.timelineJumpReplayLabel}
              </Button>
            ) : null}
          </span>
        );
      },
    },
  ];

  return (
    <div className="space-y-2">
      <div className="space-y-1">
        <p className="text-sm font-medium">{labels.sessionTimelineTitle}</p>
        <p className="text-xs text-muted-foreground">{labels.sessionTimelineHint}</p>
      </div>
      <AdminListState
      loading={loading}
      error={error}
      itemCount={items.length}
      loadingLabel={labels.sessionTimelineLoadingLabel}
      retryLabel={labels.retryLabel}
      onRetry={onRetry}
      emptyMessage={labels.sessionTimelineEmptyLabel}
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
      <DataTable columns={columns} rows={items} rowKey={(row) => `${row.kind}:${row.id}`} />
      </AdminListState>
    </div>
  );
}
