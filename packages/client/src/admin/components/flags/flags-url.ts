import { MAX_FLAG_SEARCH_LENGTH, type FlagStatus, type FlagType } from "@noname/contracts";
import {
  type FlagListFilters,
  normalizeFlagListFilters,
} from "../../../data/flags";

export type FlagStatusFilter = "" | FlagStatus;
export type FlagTypeFilter = "" | FlagType;

export type FlagsListFilters = {
  q: string;
  status: FlagStatusFilter;
  type: FlagTypeFilter;
};

export const EMPTY_FLAG_LIST_FILTERS: FlagsListFilters = { q: "", status: "", type: "" };

function isFlagStatus(value: string): value is FlagStatus {
  return value === "active" || value === "inactive" || value === "archived";
}

function isFlagType(value: string): value is FlagType {
  return value === "boolean" || value === "multivariate" || value === "percentage";
}

/** URL filters are canonical working state: trim search, ignore unknown values, never carry a cursor. */
export function parseFlagListFilters(search: string): FlagsListFilters {
  const params = new URLSearchParams(search);
  const q = (params.get("q") ?? "").trim().slice(0, MAX_FLAG_SEARCH_LENGTH);
  const status = params.get("status") ?? "";
  const type = params.get("type") ?? "";
  return {
    q,
    status: isFlagStatus(status) ? status : "",
    type: isFlagType(type) ? type : "",
  };
}

/** Replace the flags filter params and preserve any unrelated query parameters. */
export function buildFlagListPath(
  pathname: string,
  search: string,
  filters: FlagsListFilters,
  hash = "",
): string {
  const params = new URLSearchParams(search);
  params.delete("q");
  params.delete("status");
  params.delete("type");
  params.delete("cursor");
  params.delete("page");
  const q = filters.q.trim();
  if (q) params.set("q", q);
  if (filters.status) params.set("status", filters.status);
  if (filters.type) params.set("type", filters.type);
  const query = params.toString();
  return `${pathname}${query ? `?${query}` : ""}${hash}`;
}

/** The pager's typed query: omit empty search/filter values so equal filters have one identity. */
export function flagsPagerQuery(filters: FlagsListFilters): FlagListFilters {
  return normalizeFlagListFilters({
    ...(filters.q.trim() ? { q: filters.q.trim() } : {}),
    ...(filters.status ? { status: filters.status } : {}),
    ...(filters.type ? { type: filters.type } : {}),
  });
}

export function hasFlagListFilters(filters: FlagsListFilters): boolean {
  return filters.q.trim().length > 0 || filters.status.length > 0 || filters.type.length > 0;
}

export function clearFlagListFilters(): FlagsListFilters {
  return { ...EMPTY_FLAG_LIST_FILTERS };
}
