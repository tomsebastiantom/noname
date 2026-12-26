import { useEffect, useRef, useState } from "react";
import type { ScopeCatalogEntry } from "../../../auth/document-scope";
import { Button } from "../../../components/ui/button";
import { Input } from "../../../components/ui/input";
import { Label } from "../../../components/ui/label";
import type { ContentTypeSummary } from "../../../documents/content-entries";
import type { FolderAccessState } from "../shared/ScopeCollectionPicker";
import { ScopeCollectionPicker } from "../shared/ScopeCollectionPicker";
import { fillContentTemplate, humanizeContentName, titleCaseStatus } from "./content-admin-format";
import {
  type ContentListFilters,
  type ContentListSort,
  type ContentListStatus,
  clearContentListFilters,
  defaultContentListSort,
  hasContentListCriteria,
  hasNonDefaultContentSort,
  withContentSearch,
} from "./content-admin-url";
import type { ContentEntryAdminLabels } from "./content-entry-types";

const SEARCH_DEBOUNCE_MS = 300;

function sortOptions(filters: ContentListFilters, labels: ContentEntryAdminLabels) {
  const options: { value: ContentListSort; label: string }[] = [
    { value: "updated_desc", label: labels.sortRecentlyUpdatedLabel },
    { value: "updated_asc", label: labels.sortOldestUpdatedLabel },
    { value: "created_desc", label: labels.sortNewestCreatedLabel },
    { value: "created_asc", label: labels.sortOldestCreatedLabel },
    { value: "type_asc", label: labels.sortContentTypeLabel },
    { value: "label_asc", label: labels.sortNameLabel },
  ];
  if (filters.q) options.push({ value: "relevance_desc", label: labels.sortRelevanceLabel });
  return options;
}

const STATUS_VALUES: ContentListStatus[] = ["draft", "published", "archived"];

export interface ContentEntryToolbarProps {
  filters: ContentListFilters;
  types: ContentTypeSummary[];
  folderLabels: ReadonlyMap<string, string>;
  onFoldersLoaded: (entries: readonly ScopeCatalogEntry[]) => void;
  folderAccess: FolderAccessState;
  labels: ContentEntryAdminLabels;
  onChange: (filters: ContentListFilters) => void;
}

export function ContentEntryToolbar({
  filters,
  types,
  folderLabels,
  onFoldersLoaded,
  folderAccess,
  labels,
  onChange,
}: ContentEntryToolbarProps) {
  const [searchText, setSearchText] = useState(filters.q);
  const searchRef = useRef<HTMLInputElement>(null);
  const sortLabel =
    sortOptions(filters, labels).find((option) => option.value === filters.sort)?.label ??
    labels.sortRecentlyUpdatedLabel;

  // External filter changes (chip removal, Clear all, URL navigation) flow back into the input.
  useEffect(() => {
    setSearchText(filters.q);
  }, [filters.q]);

  // Debounced search commit (~300 ms). Escape/Enter commit immediately.
  useEffect(() => {
    const committed = searchText.trim();
    if (committed === filters.q) return;
    const timer = window.setTimeout(() => {
      onChange(withContentSearch(filters, committed));
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [searchText, filters, onChange]);

  // "/" focuses search when the user is not already typing in a field (UX review D2).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName.toLowerCase();
        if (tag === "input" || tag === "textarea" || tag === "select" || target.isContentEditable) {
          return;
        }
      }
      event.preventDefault();
      searchRef.current?.focus();
      searchRef.current?.select();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  const apply = (next: ContentListFilters) => {
    if (
      next.q === filters.q &&
      next.status === filters.status &&
      next.folder === filters.folder &&
      next.sort === filters.sort &&
      next.pageSize === filters.pageSize &&
      next.types.join(",") === filters.types.join(",")
    ) {
      return;
    }
    onChange(next);
  };

  const commitSearch = () => {
    const committed = searchText.trim();
    apply(withContentSearch(filters, committed));
  };

  const toggleType = (name: string, checked: boolean) => {
    const next = checked
      ? [...new Set([...filters.types, name])].sort()
      : filters.types.filter((type) => type !== name);
    apply({ ...filters, types: next });
  };

  const chips: {
    key: string;
    label: string;
    remove: () => void;
  }[] = [];
  if (filters.q) {
    chips.push({
      key: "q",
      label: fillContentTemplate(labels.searchFilterChipTemplate, { value: filters.q }),
      remove: () => onChange(withContentSearch(filters, "")),
    });
  }
  for (const type of filters.types) {
    chips.push({
      key: `type:${type}`,
      label: humanizeContentName(type),
      remove: () => apply({ ...filters, types: filters.types.filter((value) => value !== type) }),
    });
  }
  if (filters.status) {
    chips.push({
      key: "status",
      label: `${labels.statusFilterLabel}: ${titleCaseStatus(filters.status)}`,
      remove: () => apply({ ...filters, status: "" }),
    });
  }
  if (filters.folder) {
    chips.push({
      key: "folder",
      label: `${labels.folderFilterLabel}: ${folderLabels.get(filters.folder) ?? filters.folder}`,
      remove: () => apply({ ...filters, folder: "" }),
    });
  }
  if (hasNonDefaultContentSort(filters)) {
    chips.push({
      key: "sort",
      label: fillContentTemplate(labels.sortFilterChipTemplate, { label: sortLabel }),
      remove: () => apply({ ...filters, sort: defaultContentListSort(filters.q) }),
    });
  }
  const hasChips = chips.length > 0;
  const typeSummary =
    filters.types.length === 0
      ? labels.allContentTypesFilterLabel
      : filters.types.length === 1
        ? humanizeContentName(filters.types[0] as string)
        : `${labels.contentTypeFilterLabel}: ${filters.types.length}`;
  const canClearAll =
    hasChips || hasContentListCriteria(filters) || hasNonDefaultContentSort(filters);

  const fieldClass = "flex min-w-0 flex-col gap-1.5";
  const selectClass =
    "h-9 w-full min-w-0 rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2";

  return (
    <search aria-label={labels.searchEntriesLabel}>
      <form
        className="flex min-w-0 flex-col gap-3 rounded-lg border border-border bg-background p-3"
        onSubmit={(event) => {
          event.preventDefault();
          commitSearch();
        }}
      >
        <div className="grid min-w-0 grid-cols-1 items-end gap-x-4 gap-y-4 sm:grid-cols-2 xl:grid-cols-4">
          <div className={`${fieldClass} sm:col-span-2`}>
            <Label htmlFor="content-search">{labels.searchEntriesLabel}</Label>
            <div className="flex min-w-0 flex-wrap gap-2">
              <Input
                ref={searchRef}
                id="content-search"
                type="search"
                value={searchText}
                onChange={(event) => setSearchText(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    commitSearch();
                  } else if (event.key === "Escape") {
                    event.preventDefault();
                    setSearchText("");
                    if (filters.q) onChange(withContentSearch(filters, ""));
                  }
                }}
                placeholder={labels.searchEntriesPlaceholder}
                className="h-9 min-w-0 flex-1 basis-56"
              />
              <Button type="submit" variant="outline" size="sm" className="shrink-0">
                {labels.searchEntriesActionLabel}
              </Button>
            </div>
          </div>

          <div className={fieldClass}>
            <span id="content-type-filter-label" className="text-sm font-medium leading-none">
              {labels.contentTypeFilterLabel}
            </span>
            <details className="relative min-w-0 text-sm">
              <summary
                aria-labelledby="content-type-filter-label content-type-filter-value"
                className="flex h-9 w-full cursor-pointer list-none items-center gap-2 rounded-md border border-input bg-background px-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 [&::-webkit-details-marker]:hidden"
              >
                <span id="content-type-filter-value" className="min-w-0 flex-1 truncate">
                  {typeSummary}
                </span>
                <span aria-hidden="true" className="text-muted-foreground">
                  ▾
                </span>
              </summary>
              <div className="absolute left-0 z-20 mt-1 max-h-72 w-72 max-w-[calc(100vw-2rem)] overflow-auto rounded-md border border-border bg-background p-2 shadow-lg">
                {types.length === 0 ? (
                  <p className="px-1 py-2 text-xs text-muted-foreground">
                    {labels.noContentTypesLabel}
                  </p>
                ) : (
                  types.map((type) => (
                    <label
                      key={type.name}
                      className="flex cursor-pointer items-center gap-2 rounded px-1 py-1.5 hover:bg-accent"
                    >
                      <input
                        type="checkbox"
                        className="focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        checked={filters.types.includes(type.name)}
                        onChange={(event) => toggleType(type.name, event.target.checked)}
                      />
                      <span className="min-w-0 truncate">{humanizeContentName(type.name)}</span>
                      <span className="ml-auto font-mono text-[11px] text-muted-foreground">
                        {type.name}
                      </span>
                    </label>
                  ))
                )}
              </div>
            </details>
          </div>

          <div className={fieldClass}>
            <Label htmlFor="content-status-filter">{labels.statusFilterLabel}</Label>
            <select
              id="content-status-filter"
              value={filters.status}
              onChange={(event) =>
                apply({ ...filters, status: event.target.value as ContentListStatus })
              }
              className={selectClass}
            >
              <option value="">{labels.allStatusesFilterLabel}</option>
              {STATUS_VALUES.map((status) => (
                <option key={status} value={status}>
                  {titleCaseStatus(status)}
                </option>
              ))}
            </select>
          </div>

          <div className={`${fieldClass} sm:col-span-2`}>
            <Label htmlFor="content-folder-filter">{labels.folderFilterLabel}</Label>
            <ScopeCollectionPicker
              id="content-folder-filter"
              value={filters.folder}
              onChange={(value) => apply({ ...filters, folder: value })}
              labels={labels}
              emptyLabel={labels.allFoldersFilterLabel}
              ariaLabel={labels.folderFilterLabel}
              valueLabel={filters.folder ? folderLabels.get(filters.folder) : undefined}
              onPageItems={onFoldersLoaded}
              folderAccess={folderAccess}
            />
          </div>

          <div className={fieldClass}>
            <Label htmlFor="content-sort-by">{labels.sortByLabel}</Label>
            <select
              id="content-sort-by"
              value={filters.sort}
              onChange={(event) =>
                apply({ ...filters, sort: event.target.value as ContentListSort })
              }
              className={selectClass}
            >
              {sortOptions(filters, labels).map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>

          <div className={fieldClass}>
            <Label htmlFor="content-rows-per-page">{labels.rowsPerPageLabel}</Label>
            <select
              id="content-rows-per-page"
              value={filters.pageSize}
              onChange={(event) =>
                apply({
                  ...filters,
                  pageSize: Number(event.target.value) as ContentListFilters["pageSize"],
                })
              }
              className={selectClass}
            >
              {[25, 50, 100].map((size) => (
                <option key={size} value={size}>
                  {size}
                </option>
              ))}
            </select>
          </div>
        </div>

        {hasChips ? (
          <section className="flex flex-wrap items-center gap-2" aria-label={labels.clearAllLabel}>
            {chips.map((chip) => (
              <span
                key={chip.key}
                className="inline-flex max-w-full items-center gap-1 rounded-full border border-border bg-muted px-2 py-0.5 text-xs"
              >
                <span className="min-w-0 break-words">{chip.label}</span>
                <button
                  type="button"
                  className="rounded-full px-1 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  aria-label={fillContentTemplate(labels.filterChipRemoveTemplate, {
                    label: chip.label,
                  })}
                  onClick={chip.remove}
                >
                  ×
                </button>
              </span>
            ))}
            {canClearAll ? (
              <button
                type="button"
                className="rounded text-xs text-primary underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => onChange(clearContentListFilters(filters))}
              >
                {labels.clearAllLabel}
              </button>
            ) : null}
          </section>
        ) : null}
      </form>
    </search>
  );
}
