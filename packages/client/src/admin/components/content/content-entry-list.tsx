import type { ContentAdminEntryDto } from "@noname/contracts";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ScopeCatalogEntry } from "../../../auth/document-scope";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Badge } from "../../../components/ui/badge";
import { Button } from "../../../components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../../../components/ui/table";
import {
  type ContentTypeSummary,
  listContentEntriesPage,
} from "../../../documents/content-entries";
import { formatApiError } from "../../../lib/api";
import { formatTimeAgo } from "../../../lib/format-time-ago";
import { CursorPager } from "../../../lib/pagination";
import { AdminPageActions, AdminPageToolbar } from "../shared/AdminPageSlots";
import { DataTable, type DataTableColumn } from "../shared/DataTable";
import type { FolderAccessState } from "../shared/ScopeCollectionPicker";
import {
  fillContentTemplate,
  formatFullTimestamp,
  humanizeContentName,
  titleCaseStatus,
} from "./content-admin-format";
import {
  buildContentAdminUrl,
  type ContentAdminLocation,
  type ContentListFilters,
  clearContentListFilters,
  contentEntriesPagerQuery,
  hasContentListCriteria,
} from "./content-admin-url";
import { ContentEntryToolbar } from "./content-entry-toolbar";
import type { ContentEntryAdminLabels } from "./content-entry-types";
import { ContentModal } from "./content-modal";

const SKELETON_ROWS = 6;
const SKELETON_ROW_KEYS = Array.from({ length: SKELETON_ROWS }, (_, index) => `skeleton-${index}`);

export interface ContentEntryListProps {
  location: ContentAdminLocation;
  hidden: boolean;
  types: ContentTypeSummary[];
  folderLabels: ReadonlyMap<string, string>;
  hasFolders: boolean;
  onFoldersLoaded: (entries: readonly ScopeCatalogEntry[]) => void;
  folderAccess: FolderAccessState;
  labels: ContentEntryAdminLabels;
  canCreate: boolean;
  metaLoading: boolean;
  metaError: string | null;
  onRetryMeta: () => void;
  refreshToken: number;
  notice: string | null;
  onChangeFilters: (filters: ContentListFilters) => void;
  onOpenEntry: (entry: ContentAdminEntryDto) => void;
  onNewEntry: (type: string) => void;
}

function FolderCell({
  entry,
  folderLabels,
}: {
  entry: ContentAdminEntryDto;
  folderLabels: ReadonlyMap<string, string>;
}) {
  if (!entry.collectionId) return <span className="text-muted-foreground">—</span>;
  return <span>{folderLabels.get(entry.collectionId) || entry.collectionId}</span>;
}

export function ContentEntryList({
  location,
  hidden,
  types,
  folderLabels,
  hasFolders,
  onFoldersLoaded,
  folderAccess,
  labels,
  canCreate,
  metaLoading,
  metaError,
  onRetryMeta,
  refreshToken,
  notice,
  onChangeFilters,
  onOpenEntry,
  onNewEntry,
}: ContentEntryListProps) {
  const filters = location.filters;
  const [chooserOpen, setChooserOpen] = useState(false);
  const pagerRef = useRef<CursorPager<
    ContentAdminEntryDto,
    ReturnType<typeof contentEntriesPagerQuery>
  > | null>(null);
  if (pagerRef.current === null) {
    pagerRef.current = new CursorPager({
      query: contentEntriesPagerQuery(filters),
      fetchPage: ({ query, cursor, limit, signal }) =>
        listContentEntriesPage(
          {
            ...query,
            ...(limit !== undefined ? { limit } : {}),
            ...(cursor !== null ? { cursor } : {}),
          },
          { signal },
        ),
    });
  }
  const pager = pagerRef.current;
  const subscribe = useCallback((listener: () => void) => pager.subscribe(listener), [pager]);
  const getSnapshot = useCallback(() => pager.getState(), [pager]);
  const pageState = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const query = useMemo(() => contentEntriesPagerQuery(filters), [filters]);

  // A changed filter/search/sort is a new query: CursorPager clears its history and fetches page one.
  useEffect(() => {
    void pager.setQuery(query);
  }, [pager, query]);
  useEffect(() => () => pager.dispose(), [pager]);

  // A mutation in the editor refreshes the current server page rather than splicing rows locally.
  const lastRefreshToken = useRef(refreshToken);
  useEffect(() => {
    if (lastRefreshToken.current === refreshToken) return;
    lastRefreshToken.current = refreshToken;
    void pager.reload();
  }, [pager, refreshToken]);

  const pageError = pageState.error ? formatApiError(pageState.error) : null;
  const initialLoading = pageState.loading && pageState.items.length === 0 && pageError === null;
  const loadingWithRows = pageState.loading && pageState.items.length > 0;
  const noCriteria = !hasContentListCriteria(filters);
  const emptyWorkspace = pageState.items.length === 0 && noCriteria;

  const openEntry = (entry: ContentAdminEntryDto) => {
    onOpenEntry(entry);
  };

  const columns: DataTableColumn<ContentAdminEntryDto>[] = [
    {
      key: "name",
      header: labels.nameColumnHeader,
      cell: (entry) => {
        const href = buildContentAdminUrl({
          ...location,
          editor: { kind: "entry", type: entry.type, id: entry.id },
        });
        return (
          <a
            href={href}
            className="font-medium underline-offset-4 hover:underline"
            onClick={(event) => {
              if (
                event.button !== 0 ||
                event.metaKey ||
                event.ctrlKey ||
                event.shiftKey ||
                event.altKey
              ) {
                return;
              }
              event.preventDefault();
              event.stopPropagation();
              openEntry(entry);
            }}
          >
            {entry.label || entry.id}
          </a>
        );
      },
    },
    {
      key: "type",
      header: labels.contentTypeColumnHeader,
      cell: (entry) => (
        <span className="flex flex-col">
          <span>{humanizeContentName(entry.type)}</span>
          <span className="font-mono text-[11px] text-muted-foreground">{entry.type}</span>
        </span>
      ),
    },
    {
      key: "status",
      header: labels.entryStatusColumnHeader,
      cell: (entry) => (
        <Badge
          variant={
            entry.status === "published"
              ? "success"
              : entry.status === "archived"
                ? "muted"
                : "secondary"
          }
        >
          {titleCaseStatus(entry.status)}
        </Badge>
      ),
    },
    ...(hasFolders
      ? [
          {
            key: "folder",
            header: labels.folderColumnHeader,
            cell: (entry: ContentAdminEntryDto) => (
              <FolderCell entry={entry} folderLabels={folderLabels} />
            ),
          } satisfies DataTableColumn<ContentAdminEntryDto>,
        ]
      : []),
    {
      key: "updated",
      header: labels.updatedColumnHeader,
      cell: (entry) => (
        <time dateTime={entry.updatedAt} title={formatFullTimestamp(entry.updatedAt)}>
          {formatTimeAgo(entry.updatedAt) || formatFullTimestamp(entry.updatedAt)}
        </time>
      ),
    },
  ];

  const selectedType = filters.types.length === 1 ? filters.types[0] : null;
  const newEntry = () => {
    if (!canCreate) return;
    if (selectedType) onNewEntry(selectedType);
    else setChooserOpen(true);
  };

  return (
    <div
      className="flex min-w-0 flex-col gap-4"
      hidden={hidden}
      style={hidden ? { display: "none" } : undefined}
    >
      {!hidden && canCreate ? (
        <AdminPageActions>
          <Button type="button" disabled={types.length === 0 && !selectedType} onClick={newEntry}>
            {labels.newEntryLabel}
          </Button>
        </AdminPageActions>
      ) : null}

      {!hidden ? (
        <AdminPageToolbar>
          <ContentEntryToolbar
            filters={filters}
            types={types}
            folderLabels={folderLabels}
            onFoldersLoaded={onFoldersLoaded}
            folderAccess={folderAccess}
            labels={labels}
            onChange={onChangeFilters}
          />
        </AdminPageToolbar>
      ) : null}

      {metaError ? (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center gap-3">
            <span>{metaError}</span>
            <Button type="button" variant="outline" size="sm" onClick={onRetryMeta}>
              {labels.retryLabel}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      {notice ? (
        <Alert>
          <AlertDescription>{notice}</AlertDescription>
        </Alert>
      ) : null}

      {pageError ? (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center gap-3">
            <span>{pageError}</span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                if (pageState.items.length === 0) void pager.loadFirst();
                else void pager.reload();
              }}
            >
              {labels.retryLabel}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      <div
        className={`relative min-h-32 overflow-x-auto rounded-lg border border-border ${
          loadingWithRows ? "opacity-60" : ""
        }`}
        aria-busy={pageState.loading}
      >
        {loadingWithRows ? (
          <div
            className="absolute inset-x-0 top-0 z-10 h-0.5 animate-pulse bg-primary"
            aria-hidden
          />
        ) : null}
        {initialLoading ? (
          <div role="status" aria-label={labels.loadingLabel} className="p-3">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{labels.nameColumnHeader}</TableHead>
                  <TableHead>{labels.contentTypeColumnHeader}</TableHead>
                  <TableHead>{labels.entryStatusColumnHeader}</TableHead>
                  {hasFolders ? <TableHead>{labels.folderColumnHeader}</TableHead> : null}
                  <TableHead>{labels.updatedColumnHeader}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody aria-hidden="true">
                {SKELETON_ROW_KEYS.map((rowKey) => (
                  <TableRow key={rowKey}>
                    <TableCell>
                      <div className="h-4 w-40 max-w-full animate-pulse rounded bg-muted" />
                    </TableCell>
                    <TableCell>
                      <div className="h-4 w-28 animate-pulse rounded bg-muted" />
                    </TableCell>
                    <TableCell>
                      <div className="h-4 w-20 animate-pulse rounded bg-muted" />
                    </TableCell>
                    {hasFolders ? (
                      <TableCell>
                        <div className="h-4 w-24 animate-pulse rounded bg-muted" />
                      </TableCell>
                    ) : null}
                    <TableCell>
                      <div className="h-4 w-24 animate-pulse rounded bg-muted" />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        ) : pageState.items.length > 0 ? (
          <DataTable
            columns={columns}
            rows={[...pageState.items]}
            rowKey={(entry) => `${entry.type}:${entry.id}`}
            rowLabel={(entry) =>
              fillContentTemplate(labels.openEntryLabelTemplate, {
                name: entry.label || entry.id,
              })
            }
            onRowClick={(entry) => openEntry(entry)}
          />
        ) : !pageError && !metaError ? (
          <div className="flex flex-col items-start gap-3 p-6">
            {emptyWorkspace ? (
              <>
                <p className="text-sm text-muted-foreground">
                  {types.length === 0 && !metaLoading
                    ? labels.noContentTypesLabel
                    : labels.entriesEmptyMessage}
                </p>
                {canCreate && (types.length > 0 || selectedType) ? (
                  <Button type="button" variant="outline" size="sm" onClick={newEntry}>
                    {labels.newEntryLabel}
                  </Button>
                ) : null}
              </>
            ) : (
              <>
                <p className="text-sm text-muted-foreground">{labels.noMatchingEntriesLabel}</p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => onChangeFilters(clearContentListFilters(filters))}
                >
                  {labels.clearFiltersLabel}
                </Button>
              </>
            )}
          </div>
        ) : null}
      </div>

      {pageState.items.length > 0 || pageState.loading ? (
        <footer className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <span className="text-muted-foreground">
            {fillContentTemplate(labels.pageLabelTemplate, { page: pageState.pageIndex + 1 })}
          </span>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={pageState.previousCursors.length === 0 || pageState.loading}
              onClick={() => void pager.previous()}
            >
              {labels.previousLabel}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={pageState.nextCursor === null || pageState.loading}
              onClick={() => void pager.next()}
            >
              {labels.nextLabel}
            </Button>
          </div>
        </footer>
      ) : null}

      {chooserOpen ? (
        <ContentModal
          title={labels.newEntryChooseTitle}
          closeLabel={labels.cancelLabel}
          onClose={() => setChooserOpen(false)}
        >
          <p className="mb-3 text-sm text-muted-foreground">{labels.newEntryChooseDescription}</p>
          {types.length === 0 ? (
            <p className="text-sm text-muted-foreground">{labels.noContentTypesLabel}</p>
          ) : (
            <ul className="flex flex-col gap-1">
              {types.map((type) => (
                <li key={type.name}>
                  <button
                    type="button"
                    className="flex w-full items-center justify-between gap-3 rounded-md border border-border px-3 py-2 text-left text-sm hover:bg-accent"
                    onClick={() => {
                      setChooserOpen(false);
                      onNewEntry(type.name);
                    }}
                  >
                    <span>{humanizeContentName(type.name)}</span>
                    <span className="font-mono text-[11px] text-muted-foreground">{type.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </ContentModal>
      ) : null}
    </div>
  );
}
