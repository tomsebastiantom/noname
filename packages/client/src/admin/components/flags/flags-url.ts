import { MAX_FLAG_SEARCH_LENGTH, type FlagStatus, type FlagType } from "@noname/contracts";
import { type FlagListFilters, normalizeFlagListFilters } from "../../../data/flags";
import { type AppLocation, appLocationHref } from "../../../platform/app-navigation";
import { appQueryValue, withAppQuery } from "../../../platform/app-url-state";

export type FlagStatusFilter = "" | FlagStatus;
export type FlagTypeFilter = "" | FlagType;

export type FlagsListFilters = {
  q: string;
  status: FlagStatusFilter;
  type: FlagTypeFilter;
};

export const EMPTY_FLAG_LIST_FILTERS: FlagsListFilters = { q: "", status: "", type: "" };

export function isFlagStatusFilter(value: string): value is FlagStatusFilter {
  return value === "" || value === "active" || value === "inactive" || value === "archived";
}

export function isFlagTypeFilter(value: string): value is FlagTypeFilter {
  return value === "" || value === "boolean" || value === "multivariate" || value === "percentage";
}

/** URL filters are canonical working state: trim search, ignore unknown values, never carry a cursor. */
export function parseFlagListFilters(location: AppLocation): FlagsListFilters {
  const q = (appQueryValue(location, "q") ?? "").trim().slice(0, MAX_FLAG_SEARCH_LENGTH);
  const status = appQueryValue(location, "status") ?? "";
  const type = appQueryValue(location, "type") ?? "";
  return {
    q,
    status: isFlagStatusFilter(status) ? status : "",
    type: isFlagTypeFilter(type) ? type : "",
  };
}

/** Replace the flags filter params and preserve any unrelated query parameters. */
export function serializeFlagListFilters(filters: FlagsListFilters, location: AppLocation): string {
  return appLocationHref(
    withAppQuery(location, {
      q: filters.q.trim() || null,
      status: filters.status || null,
      type: filters.type || null,
      cursor: null,
      page: null,
    }),
  );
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
