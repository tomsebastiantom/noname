import { type ReactNode, useMemo, useState } from "react";
import {
  type ContentAdminEntryDto,
  documentIdFromFieldValue,
  listContentEntriesPage,
} from "../../documents/content-entries";
import { formatApiError } from "../../lib/api";
import type { CursorPageFetcher } from "../../lib/pagination";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { useCursorPager } from "../use-cursor-pager";

export type ReferenceFieldLabels = {
  entriesLoadingLabel: string;
  emptyLabel: string;
  selectedPrefix: string;
  clearLabel: string;
  missingTargetMessage: string;
  referenceSearchLabel: string;
  referenceSearchPlaceholder: string;
  referencePreviousLabel: string;
  referenceNextLabel: string;
  referenceNoMatchesLabel: string;
};

const REFERENCE_PAGE_SIZE = 20;

type ReferenceQuery = { targetContentType: string; q?: string };

function entryPickerBody(options: {
  loading: boolean;
  entries: ContentAdminEntryDto[];
  targetContentType: string;
  selectedDocumentId: string | null;
  labels: ReferenceFieldLabels;
  onChange: (value: string) => void;
  filtered: boolean;
}): ReactNode {
  if (options.loading && options.entries.length === 0) {
    return <p className="text-sm text-muted-foreground">{options.labels.entriesLoadingLabel}</p>;
  }
  if (options.entries.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        {options.filtered
          ? options.labels.referenceNoMatchesLabel
          : options.labels.emptyLabel.replace("{type}", options.targetContentType)}
      </p>
    );
  }
  return (
    <div className="flex max-h-40 flex-col gap-1 overflow-y-auto rounded-md border p-2">
      {options.entries.map((entry) => (
        <button
          key={entry.id}
          type="button"
          onClick={() => options.onChange(JSON.stringify({ documentId: entry.id }))}
          className={
            options.selectedDocumentId === entry.id
              ? "rounded bg-muted px-2 py-1.5 text-left text-sm font-medium"
              : "rounded px-2 py-1.5 text-left text-sm text-muted-foreground hover:bg-muted/60"
          }
        >
          {entry.label}
          <span className="ml-2 text-xs uppercase">{entry.status}</span>
        </button>
      ))}
    </div>
  );
}

export function ReferenceFieldInput({
  label,
  required,
  requiredSuffix,
  targetContentType,
  value,
  onChange,
  labels,
}: Readonly<{
  label: string;
  required: boolean;
  requiredSuffix: string;
  targetContentType: string;
  locale: string;
  value: string;
  onChange: (value: string) => void;
  labels: ReferenceFieldLabels;
}>) {
  const [draftQuery, setDraftQuery] = useState("");
  const [query, setQuery] = useState("");
  const pagerQuery = useMemo<ReferenceQuery>(
    () => ({ targetContentType, ...(query ? { q: query } : {}) }),
    [targetContentType, query],
  );
  const fetchPage = useMemo<CursorPageFetcher<ContentAdminEntryDto, ReferenceQuery>>(
    () =>
      ({ query: pageQuery, cursor, limit, signal }) =>
        pageQuery.targetContentType
          ? listContentEntriesPage(
              {
                types: [pageQuery.targetContentType],
                ...(pageQuery.q ? { q: pageQuery.q } : {}),
                ...(limit !== undefined ? { limit } : {}),
                ...(cursor !== null ? { cursor } : {}),
              },
              { signal },
            )
          : Promise.resolve({ items: [], nextCursor: null }),
    [],
  );
  const { pager, state } = useCursorPager<ContentAdminEntryDto, ReferenceQuery>({
    query: pagerQuery,
    limit: REFERENCE_PAGE_SIZE,
    fetchPage,
  });
  const loaded = { entries: [...state.items], nextCursor: state.nextCursor };
  const loading = state.loading;
  const error = state.error ? formatApiError(state.error) : null;

  function applySearch() {
    const next = draftQuery.trim();
    if (next === query) {
      void pager.loadFirst();
      return;
    }
    setQuery(next);
  }

  function nextPage() {
    void pager.next();
  }

  function previousPage() {
    void pager.previous();
  }

  const selectedDocumentId = documentIdFromFieldValue(value);
  const selectedEntry = selectedDocumentId
    ? loaded.entries.find((entry) => entry.id === selectedDocumentId)
    : undefined;

  if (!targetContentType) {
    return (
      <p className="text-sm text-destructive">
        {labels.missingTargetMessage.replace("{label}", label)}
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <Label>
        {label}
        {required ? requiredSuffix : ""}
        <span className="ml-2 text-xs font-normal text-muted-foreground">
          → {targetContentType}
        </span>
      </Label>

      {selectedEntry && (
        <p className="text-sm text-muted-foreground">
          {labels.selectedPrefix} {selectedEntry.label}
        </p>
      )}

      <div className="flex items-end gap-2">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <Label htmlFor={`reference-search-${label}`} className="text-xs">
            {labels.referenceSearchLabel}
          </Label>
          <Input
            id={`reference-search-${label}`}
            value={draftQuery}
            onChange={(event) => setDraftQuery(event.target.value)}
            placeholder={labels.referenceSearchPlaceholder}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                applySearch();
              }
            }}
          />
        </div>
        <Button type="button" variant="outline" size="sm" onClick={applySearch}>
          {labels.referenceSearchLabel}
        </Button>
      </div>

      {entryPickerBody({
        loading,
        entries: loaded.entries,
        targetContentType,
        selectedDocumentId,
        labels,
        onChange,
        filtered: query !== "",
      })}

      {state.previousCursors.length > 0 || state.nextCursor !== null ? (
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={loading || state.previousCursors.length === 0}
            onClick={previousPage}
          >
            {labels.referencePreviousLabel}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={loading || state.nextCursor === null}
            onClick={nextPage}
          >
            {labels.referenceNextLabel}
          </Button>
        </div>
      ) : null}

      {selectedDocumentId && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="self-start"
          onClick={() => onChange("")}
        >
          {labels.clearLabel}
        </Button>
      )}

      {error && <p className="text-sm text-destructive">{error}</p>}
    </div>
  );
}
