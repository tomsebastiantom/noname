import { useEffect, useMemo, useState } from "react";
import { fetchScopeCollections, type ScopeCatalogEntry } from "../../../auth/document-scope";
import { Button } from "../../../components/ui/button";
import { Input } from "../../../components/ui/input";
import { useCursorPager } from "../../../components/use-cursor-pager";
import type { CursorPageFetcher } from "../../../lib/pagination";

export type ScopeCollectionPickerLabels = {
  folderSearchLabel: string;
  folderSearchPlaceholder: string;
  folderSearchActionLabel: string;
  folderPreviousLabel: string;
  folderNextLabel: string;
  folderLoadingLabel: string;
  folderLoadErrorLabel: string;
  folderNoMatchesLabel: string;
  folderReadOnlyHint?: string;
};

export type FolderAccessState = "allowed" | "denied" | "unavailable" | "loading";

type CollectionPickerQuery = { q?: string };

/**
 * Server-searchable, cursor-paged folder picker.
 *
 * The server page is the only transport: Previous/Next follow its factual `nextCursor`, and `q`
 * searches slug/label on the server. The current value always stays an option even when it is not
 * on the visible page, so opening the editor never clears or hides a saved folder.
 */
type ScopeCollectionPickerProps = {
  id: string;
  value: string;
  onChange: (value: string) => void;
  labels: ScopeCollectionPickerLabels;
  emptyLabel: string;
  valueLabel?: string;
  ariaLabel?: string;
  onPageItems?: (items: readonly ScopeCatalogEntry[]) => void;
  className?: string;
  /**
   * The collection catalogue is a scope-management read. A document editor without `scope:manage`
   * or `auth:manage` keeps the current folder value but must not ask for the catalogue (D-046).
   * `unavailable`/`loading` means the session check itself did not answer: do not show role copy.
   */
  folderAccess: FolderAccessState;
};

function ReadOnlyFolder({
  id,
  value,
  labels,
  emptyLabel,
  ariaLabel,
  className,
  folderAccess,
}: Pick<
  ScopeCollectionPickerProps,
  "id" | "value" | "labels" | "emptyLabel" | "ariaLabel" | "className" | "folderAccess"
>) {
  const hintId = `${id}-read-only-hint`;
  const showHint = folderAccess === "denied" && Boolean(labels.folderReadOnlyHint);
  return (
    <div className={className ?? "flex min-w-0 flex-col gap-1.5"}>
      <Input
        id={id}
        value={value}
        readOnly
        placeholder={emptyLabel}
        aria-label={ariaLabel}
        aria-describedby={showHint ? hintId : undefined}
        aria-readonly="true"
      />
      {showHint ? (
        <p id={hintId} className="text-xs text-muted-foreground">
          {labels.folderReadOnlyHint}
        </p>
      ) : null}
    </div>
  );
}

function ScopeCollectionPickerCatalog({
  id,
  value,
  onChange,
  labels,
  emptyLabel,
  valueLabel,
  ariaLabel,
  onPageItems,
  className,
}: ScopeCollectionPickerProps) {
  const [draft, setDraft] = useState("");
  const [q, setQ] = useState("");
  const query = useMemo<CollectionPickerQuery>(() => (q ? { q } : {}), [q]);
  const fetchPage = useMemo<CursorPageFetcher<ScopeCatalogEntry, CollectionPickerQuery>>(
    () =>
      ({ query: pageQuery, cursor, limit, signal }) =>
        fetchScopeCollections({
          ...(pageQuery.q ? { q: pageQuery.q } : {}),
          ...(limit !== undefined ? { limit } : {}),
          ...(cursor !== null ? { cursor } : {}),
          signal,
        }),
    [],
  );
  const { pager, state } = useCursorPager<ScopeCatalogEntry, CollectionPickerQuery>({
    query,
    limit: 25,
    fetchPage,
  });

  useEffect(() => {
    if (state.items.length > 0) onPageItems?.(state.items);
  }, [state.items, onPageItems]);

  const options = useMemo(() => {
    const rows = state.items.filter((entry): entry is ScopeCatalogEntry & { id: string } =>
      Boolean(entry.id),
    );
    if (value && !rows.some((entry) => entry.id === value)) {
      return [...rows, { id: value, slug: value, label: valueLabel || value, parentId: null }];
    }
    return rows;
  }, [state.items, value, valueLabel]);

  const search = () => {
    const next = draft.trim();
    if (next === q) {
      void pager.loadFirst();
      return;
    }
    setQ(next);
  };

  return (
    <div className={className ?? "flex min-w-0 flex-col gap-1.5"}>
      <div className="flex min-w-0 flex-wrap gap-2">
        <Input
          id={`${id}-search`}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder={labels.folderSearchPlaceholder}
          aria-label={labels.folderSearchLabel}
          className="h-9 min-w-0 flex-1 basis-40"
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              search();
            }
          }}
        />
        <Button type="button" variant="outline" size="sm" className="shrink-0" onClick={search}>
          {labels.folderSearchActionLabel}
        </Button>
      </div>
      <select
        id={id}
        aria-label={ariaLabel}
        className="h-9 w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">{emptyLabel}</option>
        {options.map((folder) => (
          <option key={folder.id} value={folder.id}>
            {folder.label || folder.slug}
          </option>
        ))}
      </select>
      {state.previousCursors.length > 0 || state.nextCursor !== null ? (
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={state.loading || state.previousCursors.length === 0}
            onClick={() => void pager.previous()}
          >
            {labels.folderPreviousLabel}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={state.loading || state.nextCursor === null}
            onClick={() => void pager.next()}
          >
            {labels.folderNextLabel}
          </Button>
        </div>
      ) : null}
      {state.loading ? (
        <p className="text-xs text-muted-foreground">{labels.folderLoadingLabel}</p>
      ) : null}
      {state.error ? (
        <p className="text-xs text-muted-foreground" role="status">
          {labels.folderLoadErrorLabel}
        </p>
      ) : null}
      {!state.loading && !state.error && state.items.length === 0 && q ? (
        <p className="text-xs text-muted-foreground">{labels.folderNoMatchesLabel}</p>
      ) : null}
    </div>
  );
}

export function ScopeCollectionPicker(props: ScopeCollectionPickerProps) {
  if (props.folderAccess !== "allowed") {
    return <ReadOnlyFolder {...props} />;
  }
  return <ScopeCollectionPickerCatalog {...props} />;
}
