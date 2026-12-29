import type { ReactNode } from "react";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Button } from "../../../components/ui/button";
import { cn } from "../../../lib/utils";

/**
 * Shared list state machine for admin list surfaces.
 *
 * The component renders the state; the list still owns its data, filters, cursor pager and labels.
 * Keeping this in one place means every list has the same stable skeleton, the same distinction
 * between "nothing exists yet" and "the current filters have no matches", the same inline retry,
 * and the same place for its cursor pager.
 */
export type AdminListPhase = "loading" | "error" | "empty" | "noMatches" | "ready";

export function adminListPhase({
  loading,
  error,
  itemCount,
  hasFilters = false,
}: {
  loading: boolean;
  error?: string | null;
  itemCount: number;
  hasFilters?: boolean;
}): AdminListPhase {
  if (itemCount > 0) return "ready";
  if (error) return "error";
  if (loading) return "loading";
  return hasFilters ? "noMatches" : "empty";
}

function ListSkeleton({ label, rows }: { label: string; rows: number }) {
  return (
    <div role="status" aria-label={label} className="space-y-2">
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="h-10 w-full animate-pulse rounded-md bg-muted" />
      ))}
    </div>
  );
}

function ListError({
  message,
  retryLabel,
  onRetry,
}: {
  message: string;
  retryLabel: string;
  onRetry?: () => void;
}) {
  return (
    <Alert variant="destructive">
      <AlertDescription className="flex flex-wrap items-center gap-3">
        <span>{message}</span>
        {onRetry ? (
          <Button type="button" variant="outline" size="sm" onClick={onRetry}>
            {retryLabel}
          </Button>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}

export function AdminListState({
  loading,
  error = null,
  itemCount,
  hasFilters = false,
  loadingLabel,
  retryLabel,
  onRetry,
  emptyMessage,
  emptyAction,
  noMatchesMessage = emptyMessage,
  clearFiltersLabel,
  onClearFilters,
  pagination,
  loadingRows = 3,
  className,
  children,
}: {
  loading: boolean;
  itemCount: number;
  hasFilters?: boolean;
  loadingLabel: string;
  /** The read error, surfaced inline with Retry; an existing list stays visible when rows are present. */
  error?: string | null;
  retryLabel?: string;
  onRetry?: () => void;
  emptyMessage: ReactNode;
  /** Optional next action, supplied by the page with its real permission/disabled state. */
  emptyAction?: ReactNode;
  noMatchesMessage?: ReactNode;
  clearFiltersLabel?: string;
  onClearFilters?: () => void;
  pagination?: ReactNode;
  loadingRows?: number;
  className?: string;
  children: ReactNode;
}) {
  const phase = adminListPhase({
    loading,
    error,
    itemCount,
    hasFilters,
  });

  if (phase === "loading") {
    return <ListSkeleton label={loadingLabel} rows={loadingRows} />;
  }

  if (phase === "error") {
    return <ListError message={error ?? ""} retryLabel={retryLabel ?? ""} onRetry={onRetry} />;
  }

  if (phase === "empty" || phase === "noMatches") {
    return (
      <div
        className={cn(
          "flex flex-col items-start gap-3 rounded-md border border-dashed border-border bg-card p-4",
          className,
        )}
      >
        <div className="text-sm text-muted-foreground">
          {phase === "noMatches" ? noMatchesMessage : emptyMessage}
        </div>
        {phase === "empty" && emptyAction ? emptyAction : null}
        {phase === "noMatches" && onClearFilters && clearFiltersLabel ? (
          <Button type="button" variant="outline" size="sm" onClick={onClearFilters}>
            {clearFiltersLabel}
          </Button>
        ) : null}
      </div>
    );
  }

  return (
    <div className={cn("space-y-4", className)}>
      {error ? <ListError message={error} retryLabel={retryLabel ?? ""} onRetry={onRetry} /> : null}
      {children}
      {pagination ? <div className="flex justify-end">{pagination}</div> : null}
    </div>
  );
}
