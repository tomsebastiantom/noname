import type { ContentAdminEntryDirection, ContentAdminEntrySort } from "@noname/contracts";
import {
  type ContentEntriesPageQuery,
  contentTypeFromPath,
} from "../../../documents/content-entries";

/**
 * URL-owned list state for the Content workspace (UX review D2/D3).
 *
 * The list filters and the open editor live in query parameters so refresh and shared links keep
 * them. The list component stays mounted (hidden) while the editor is open, so its CursorPager
 * history (including Previous cursors) survives Back without putting opaque cursors in the URL.
 */
export type ContentListSort =
  | "updated_desc"
  | "updated_asc"
  | "created_desc"
  | "created_asc"
  | "type_asc"
  | "label_asc"
  | "relevance_desc";

export type ContentListStatus = "" | "draft" | "published" | "archived";

export type ContentListPageSize = 25 | 50 | 100;
export const DEFAULT_CONTENT_LIST_PAGE_SIZE: ContentListPageSize = 50;

export interface ContentListFilters {
  q: string;
  types: string[];
  status: ContentListStatus;
  folder: string;
  sort: ContentListSort;
  pageSize: ContentListPageSize;
}

export type ContentEditorTarget =
  | { kind: "entry"; type: string; id: string; locale?: string }
  | { kind: "new"; type: string; locale?: string };

export interface ContentAdminLocation {
  /** The legacy `/admin/content/<type>` prefix, preserved in URLs while the type filter is unchanged. */
  baseType: string;
  filters: ContentListFilters;
  editor: ContentEditorTarget | null;
}

const SORTS = new Set<ContentListSort>([
  "updated_desc",
  "updated_asc",
  "created_desc",
  "created_asc",
  "type_asc",
  "label_asc",
  "relevance_desc",
]);
const STATUSES = new Set<ContentListStatus>(["draft", "published", "archived"]);
const PAGE_SIZES = new Set<number>([25, 50, 100]);

export function defaultContentListSort(q: string): ContentListSort {
  return q.trim() ? "relevance_desc" : "updated_desc";
}

function parseTypes(value: string | null, baseType: string): string[] {
  if (value === null) return baseType ? [baseType] : [];
  return [
    ...new Set(
      value
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean),
    ),
  ].sort();
}

function parseEditor(params: URLSearchParams): ContentEditorTarget | null {
  const locale = params.get("locale")?.trim() || undefined;
  const newType = params.get("new")?.trim();
  if (newType) return { kind: "new", type: newType, ...(locale ? { locale } : {}) };
  const rawEntry = params.get("entry")?.trim();
  if (!rawEntry) return null;
  const separator = rawEntry.indexOf(":");
  if (separator <= 0 || separator === rawEntry.length - 1) return null;
  const type = rawEntry.slice(0, separator).trim();
  const id = rawEntry.slice(separator + 1).trim();
  if (!type || !id) return null;
  return { kind: "entry", type, id, ...(locale ? { locale } : {}) };
}

export function parseContentAdminLocation(pathname: string, search: string): ContentAdminLocation {
  const baseType = contentTypeFromPath(pathname);
  const params = new URLSearchParams(search);
  const q = params.get("q")?.trim() ?? "";
  const sortParam = params.get("sort") as ContentListSort | null;
  const sort =
    sortParam && SORTS.has(sortParam) && (sortParam !== "relevance_desc" || q)
      ? sortParam
      : defaultContentListSort(q);
  const statusParam = params.get("status") as ContentListStatus | null;
  const status = statusParam && STATUSES.has(statusParam) ? statusParam : "";
  const folder = params.get("folder")?.trim() ?? "";
  const limitParam = Number(params.get("limit"));
  const pageSize =
    Number.isInteger(limitParam) && PAGE_SIZES.has(limitParam)
      ? (limitParam as ContentListPageSize)
      : DEFAULT_CONTENT_LIST_PAGE_SIZE;
  return {
    baseType,
    filters: {
      q,
      types: parseTypes(params.get("type"), baseType),
      status,
      folder,
      sort,
      pageSize,
    },
    editor: parseEditor(params),
  };
}

function sortToApi(sort: ContentListSort): {
  sort: ContentAdminEntrySort;
  direction: ContentAdminEntryDirection;
} {
  switch (sort) {
    case "updated_asc":
      return { sort: "updatedAt", direction: "asc" };
    case "created_desc":
      return { sort: "createdAt", direction: "desc" };
    case "created_asc":
      return { sort: "createdAt", direction: "asc" };
    case "type_asc":
      return { sort: "type", direction: "asc" };
    case "label_asc":
      return { sort: "label", direction: "asc" };
    case "relevance_desc":
      return { sort: "relevance", direction: "desc" };
    default:
      return { sort: "updatedAt", direction: "desc" };
  }
}

/** The pager query. The cursor stays in CursorPager history; page size is part of query identity. */
export function contentEntriesPagerQuery(filters: ContentListFilters): ContentEntriesPageQuery {
  const apiSort = sortToApi(filters.sort);
  return {
    ...(filters.q ? { q: filters.q } : {}),
    ...(filters.types.length > 0 ? { types: [...filters.types].sort() } : {}),
    ...(filters.status ? { status: filters.status } : {}),
    ...(filters.folder ? { folder: filters.folder } : {}),
    sort: apiSort.sort,
    direction: apiSort.direction,
    // Page size is part of the query identity so changing it resets to page one; the cursor
    // itself is still owned by CursorPager.
    limit: filters.pageSize,
  };
}

/** True when a search or narrowing filter is applied (sort alone is not a narrowing filter). */
export function hasContentListCriteria(filters: ContentListFilters): boolean {
  return (
    filters.q.length > 0 ||
    filters.types.length > 0 ||
    filters.status.length > 0 ||
    filters.folder.length > 0
  );
}

/** The sort is non-default, so it belongs in the removable chip row. */
export function hasNonDefaultContentSort(filters: ContentListFilters): boolean {
  return filters.sort !== defaultContentListSort(filters.q);
}

export function buildContentAdminUrl(location: ContentAdminLocation): string {
  const { baseType, filters, editor } = location;
  const legacyPath =
    baseType && filters.types.length === 1 && filters.types[0] === baseType
      ? `/admin/content/${encodeURIComponent(baseType)}`
      : "/admin/content";
  const params = new URLSearchParams();
  const q = filters.q.trim();
  if (q) params.set("q", q);
  if (!(legacyPath !== "/admin/content" && filters.types[0] === baseType)) {
    if (filters.types.length > 0) params.set("type", [...filters.types].sort().join(","));
  }
  if (filters.status) params.set("status", filters.status);
  if (filters.folder) params.set("folder", filters.folder);
  if (filters.sort !== defaultContentListSort(q)) params.set("sort", filters.sort);
  if (filters.pageSize !== DEFAULT_CONTENT_LIST_PAGE_SIZE) {
    params.set("limit", String(filters.pageSize));
  }
  if (editor) {
    if (editor.kind === "new") params.set("new", editor.type);
    else params.set("entry", `${editor.type}:${editor.id}`);
    if (editor.locale) params.set("locale", editor.locale);
  }
  const query = params.toString();
  return query ? `${legacyPath}?${query}` : legacyPath;
}

export function withContentListFilters(
  location: ContentAdminLocation,
  filters: ContentListFilters,
): ContentAdminLocation {
  return { ...location, filters };
}

export function withContentEditor(
  location: ContentAdminLocation,
  editor: ContentEditorTarget | null,
): ContentAdminLocation {
  return { ...location, editor };
}

export function clearContentListFilters(filters: ContentListFilters): ContentListFilters {
  return {
    q: "",
    types: [],
    status: "",
    folder: "",
    sort: defaultContentListSort(""),
    pageSize: filters.pageSize,
  };
}

/**
 * Apply a new search query. Relevance becomes the default sort while searching only if the operator
 * had not chosen a different sort; clearing the query returns a relevance sort to the default.
 */
export function withContentSearch(filters: ContentListFilters, q: string): ContentListFilters {
  const next = q.trim();
  if (next === filters.q) return filters;
  let sort = filters.sort;
  if (next) {
    if (sort === defaultContentListSort(filters.q)) sort = defaultContentListSort(next);
  } else if (sort === "relevance_desc") {
    sort = defaultContentListSort("");
  }
  return { ...filters, q: next, sort };
}
