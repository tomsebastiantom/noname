import { ERROR_ISSUE_FINGERPRINT_RE } from "@noname/contracts";
import type { ErrorIssueFilters } from "../../../data/errors";
import { type AppLocation, appLocationHref } from "../../../platform/app-navigation";
import { appQueryValue, withAppQuery } from "../../../platform/app-url-state";

export type ErrorRange = "24h" | "7d" | "30d";
export type ErrorTypeFilter = "" | "unhandled" | "unhandledrejection" | "console" | "manual";
export type ErrorStatusFilter = "" | "open" | "resolved" | "snoozed";

export const EMPTY_ERROR_RANGE: ErrorRange = "24h";

export type ErrorsView = {
  range: ErrorRange;
  q: string;
  type: ErrorTypeFilter;
  status: ErrorStatusFilter;
  release: string;
  service: string;
  issue: string | null;
};

export const EMPTY_ERRORS_VIEW: ErrorsView = {
  range: EMPTY_ERROR_RANGE,
  q: "",
  type: "",
  status: "",
  release: "",
  service: "",
  issue: null,
};

export const ERROR_TYPE_FILTERS: readonly ErrorTypeFilter[] = [
  "",
  "unhandled",
  "unhandledrejection",
  "console",
  "manual",
];

export const ERROR_STATUS_FILTERS: readonly ErrorStatusFilter[] = [
  "",
  "open",
  "resolved",
  "snoozed",
];

export function isErrorRange(value: string): value is ErrorRange {
  return value === "24h" || value === "7d" || value === "30d";
}

export function isErrorTypeFilter(value: string): value is ErrorTypeFilter {
  return ERROR_TYPE_FILTERS.includes(value as ErrorTypeFilter);
}

export function isErrorStatusFilter(value: string): value is ErrorStatusFilter {
  return ERROR_STATUS_FILTERS.includes(value as ErrorStatusFilter);
}

export function parseErrorsView(location: AppLocation): ErrorsView {
  const rawRange = appQueryValue(location, "range") ?? "";
  const rawType = appQueryValue(location, "type") ?? "";
  const rawStatus = appQueryValue(location, "status") ?? "";
  const q = (appQueryValue(location, "q") ?? "").trim().slice(0, 160);
  const release = (appQueryValue(location, "release") ?? "").trim().slice(0, 160);
  const service = (appQueryValue(location, "service") ?? "").trim().slice(0, 160);
  const issue = (appQueryValue(location, "issue") ?? "").trim().toLowerCase();
  return {
    range: isErrorRange(rawRange) ? rawRange : EMPTY_ERROR_RANGE,
    q,
    type: isErrorTypeFilter(rawType) ? rawType : "",
    status: isErrorStatusFilter(rawStatus) ? rawStatus : "",
    release,
    service,
    issue: ERROR_ISSUE_FINGERPRINT_RE.test(issue) ? issue : null,
  };
}

/** Write the screen filters/issues while preserving unrelated query keys. */
export function errorsViewHref(view: ErrorsView, location: AppLocation): string {
  return appLocationHref(
    withAppQuery(location, {
      range: view.range === EMPTY_ERROR_RANGE ? null : view.range,
      q: view.q.trim() || null,
      type: view.type || null,
      status: view.status || null,
      release: view.release.trim() || null,
      service: view.service.trim() || null,
      issue: view.issue,
      cursor: null,
      page: null,
    }),
  );
}

export function errorsRangeWindow(
  range: ErrorRange,
  now: Date = new Date(),
): { from: string; to: string } {
  const spanMs =
    range === "24h"
      ? 24 * 60 * 60 * 1000
      : range === "7d"
        ? 7 * 24 * 60 * 60 * 1000
        : 30 * 24 * 60 * 60 * 1000;
  return {
    from: new Date(now.getTime() - spanMs).toISOString(),
    to: now.toISOString(),
  };
}

/** The pager's typed query. It excludes `issue`, so selecting an issue never reloads the list. */
export function errorsPagerQuery(
  view: Pick<ErrorsView, "range" | "q" | "type" | "status" | "release" | "service">,
  now: Date = new Date(),
): ErrorIssueFilters {
  const { from, to } = errorsRangeWindow(view.range, now);
  const q = view.q.trim();
  const release = view.release.trim();
  const service = view.service.trim();
  return {
    from,
    to,
    ...(q ? { q } : {}),
    ...(view.type ? { type: view.type } : {}),
    ...(view.status ? { status: view.status } : {}),
    ...(release ? { release } : {}),
    ...(service ? { service } : {}),
  };
}
