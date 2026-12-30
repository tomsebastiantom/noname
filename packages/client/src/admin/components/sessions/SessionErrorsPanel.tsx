import type { AdminComponentProps } from "@noname/catalog";
import type { ErrorOccurrence } from "@noname/contracts";
import { appHref } from "../../../platform/app-url-state";
import { AdminListState } from "../shared/AdminListState";
import { DataTable, type DataTableColumn } from "../shared/DataTable";
import { PagerButtons } from "../shared/PagerButtons";

type SessionsLabels = AdminComponentProps<"SessionsAdmin">;

export function SessionErrorsPanel({
  labels,
  items,
  loading,
  error,
  hasPrevious,
  hasNext,
  onPrevious,
  onNext,
  onRetry,
  errorsPath,
}: Readonly<{
  labels: SessionsLabels;
  items: ErrorOccurrence[];
  loading: boolean;
  error: string | null;
  hasPrevious: boolean;
  hasNext: boolean;
  onPrevious: () => void;
  onNext: () => void;
  onRetry: () => void;
  errorsPath: string;
}>) {
  const columns: DataTableColumn<ErrorOccurrence>[] = [
    {
      key: "time",
      header: labels.errorTimeColumnHeader,
      cell: (row) => (
        <span className="whitespace-nowrap text-xs tabular-nums">
          {new Date(row.timestamp).toLocaleString()}
        </span>
      ),
    },
    {
      key: "message",
      header: labels.errorMessageColumnHeader,
      cell: (row) => <span className="text-sm break-words">{row.message || row.type}</span>,
    },
    {
      key: "service",
      header: labels.errorServiceColumnHeader,
      cell: (row) => <span className="text-xs">{row.service}</span>,
    },
    {
      key: "route",
      header: labels.errorRouteColumnHeader,
      cell: (row) => <span className="text-xs">{row.route ?? labels.routeUnavailableLabel}</span>,
    },
    {
      key: "status",
      header: labels.errorStatusColumnHeader,
      cell: (row) => <span className="text-xs tabular-nums">{row.httpStatus ?? row.source}</span>,
    },
    {
      key: "issue",
      header: "",
      cell: (row) => (
        <a className="text-xs underline" href={appHref(errorsPath, { issue: row.issueId })}>
          {labels.openIssueLabel}
        </a>
      ),
    },
  ];

  return (
    <div className="space-y-2">
      <div className="space-y-1">
        <p className="text-sm font-medium">{labels.sessionErrorsTitle}</p>
        <p className="text-xs text-muted-foreground">{labels.sessionErrorsHint}</p>
      </div>
      <AdminListState
        loading={loading}
        error={error}
        itemCount={items.length}
        loadingLabel={labels.sessionErrorsLoadingLabel}
        retryLabel={labels.retryLabel}
        onRetry={onRetry}
        emptyMessage={labels.sessionErrorsEmptyLabel}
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
        <DataTable columns={columns} rows={items} rowKey={(row) => row.occurrenceId} />
      </AdminListState>
    </div>
  );
}
