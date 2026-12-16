import { useEffect, useRef, useState } from "react";
import type { FolderCatalogEntry } from "../../../data/folder-tree";
import type { ContentTypeSummary } from "../../../documents/content-entries";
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
  folders: FolderCatalogEntry[];
  labels: ContentEntryAdminLabels;
  onChange: (filters: ContentListFilters) => void;
}

export function ContentEntryToolbar({
  filters,
  types,
  folders,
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
    const folder = folders.find((candidate) => candidate.id === filters.folder);
    chips.push({
      key: "folder",
      label: `${labels.folderFilterLabel}: ${folder?.label ?? filters.folder}`,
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

  return (
    <div
      className="flex flex-col gap-3 rounded-lg border border-border bg-background p-3"
      role="search"
    >
      <div className="flex flex-wrap items-end gap-2">
        <label className="min-w-56 flex-1 text-sm">
          <span className="sr-only">{labels.searchEntriesPlaceholder}</span>
          <input
            ref={searchRef}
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
            aria-label={labels.searchEntriesPlaceholder}
            className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        </label>

        <details className="relative text-sm">
          <summary
            className="flex h-9 cursor-pointer list-none items-center gap-2 rounded-md border border-input bg-background px-3 [&::-webkit-details-marker]:hidden"
            aria-label={labels.contentTypeFilterLabel}
          >
            <span className="text-muted-foreground">{labels.contentTypeFilterLabel}:</span>
            <span>{typeSummary}</span>
          </summary>
          <div className="absolute right-0 z-20 mt-1 max-h-72 w-72 overflow-auto rounded-md border border-border bg-background p-2 shadow-lg">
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
                    checked={filters.types.includes(type.name)}
                    onChange={(event) => toggleType(type.name, event.target.checked)}
                  />
                  <span>{humanizeContentName(type.name)}</span>
                  <span className="ml-auto font-mono text-[11px] text-muted-foreground">
                    {type.name}
                  </span>
                </label>
              ))
            )}
          </div>
        </details>

        <label className="text-sm">
          <span className="sr-only">{labels.statusFilterLabel}</span>
          <select
            value={filters.status}
            onChange={(event) =>
              apply({ ...filters, status: event.target.value as ContentListStatus })
            }
            aria-label={labels.statusFilterLabel}
            className="h-9 rounded-md border border-input bg-background px-2"
          >
            <option value="">{labels.allStatusesFilterLabel}</option>
            {STATUS_VALUES.map((status) => (
              <option key={status} value={status}>
                {titleCaseStatus(status)}
              </option>
            ))}
          </select>
        </label>

        {folders.length > 0 ? (
          <label className="text-sm">
            <span className="sr-only">{labels.folderFilterLabel}</span>
            <select
              value={filters.folder}
              onChange={(event) => apply({ ...filters, folder: event.target.value })}
              aria-label={labels.folderFilterLabel}
              className="h-9 rounded-md border border-input bg-background px-2"
            >
              <option value="">{labels.allFoldersFilterLabel}</option>
              {folders.map((folder) => (
                <option key={folder.id} value={folder.id}>
                  {folder.label || folder.slug}
                </option>
              ))}
            </select>
          </label>
        ) : null}

        <label className="ml-auto text-sm">
          <span className="mr-1 text-muted-foreground">{labels.sortByLabel}</span>
          <select
            value={filters.sort}
            onChange={(event) => apply({ ...filters, sort: event.target.value as ContentListSort })}
            aria-label={labels.sortByLabel}
            className="h-9 rounded-md border border-input bg-background px-2"
          >
            {sortOptions(filters, labels).map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm">
          <span className="mr-1 text-muted-foreground">{labels.rowsPerPageLabel}</span>
          <select
            value={filters.pageSize}
            onChange={(event) =>
              apply({
                ...filters,
                pageSize: Number(event.target.value) as ContentListFilters["pageSize"],
              })
            }
            aria-label={labels.rowsPerPageLabel}
            className="h-9 rounded-md border border-input bg-background px-2"
          >
            {[25, 50, 100].map((size) => (
              <option key={size} value={size}>
                {size}
              </option>
            ))}
          </select>
        </label>
      </div>

      {hasChips ? (
        <div className="flex flex-wrap items-center gap-2" aria-label={labels.clearAllLabel}>
          {chips.map((chip) => (
            <span
              key={chip.key}
              className="inline-flex items-center gap-1 rounded-full border border-border bg-muted px-2 py-0.5 text-xs"
            >
              <span>{chip.label}</span>
              <button
                type="button"
                className="rounded-full px-1 text-muted-foreground hover:text-foreground"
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
              className="text-xs text-primary underline underline-offset-4"
              onClick={() => onChange(clearContentListFilters(filters))}
            >
              {labels.clearAllLabel}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
