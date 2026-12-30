import {
  observabilityErrorsRoutes,
  type CursorPage,
  type ErrorIssue,
  type ErrorIssueDetail,
  type ErrorIssueStatus,
  type ErrorIssueStatusUpdate,
  errorIssueDetailSchema,
  errorIssueSchema,
  errorIssuesSchema,
} from "@noname/contracts";
import { apiFetchDataParsed } from "../lib/api";
import { buildPageUrl } from "../lib/pagination";

export type { ErrorIssue, ErrorIssueDetail, ErrorOccurrence } from "@noname/contracts";

/** Filter fields carried by the Errors URL and repeatable across page requests. */
export type ErrorIssueFilters = {
  from?: string;
  to?: string;
  q?: string;
  type?: string;
  route?: string;
  status?: ErrorIssueStatus;
  release?: string;
  service?: string;
};

export const ERROR_ISSUE_PAGE_SIZE = 25;

export async function fetchErrorIssues(
  filters: ErrorIssueFilters,
  request: { cursor?: string | null; limit?: number; signal?: AbortSignal } = {},
): Promise<CursorPage<ErrorIssue>> {
  return apiFetchDataParsed(
    buildPageUrl(
      observabilityErrorsRoutes.issues,
      {
        limit: request.limit ?? ERROR_ISSUE_PAGE_SIZE,
        ...(request.cursor ? { cursor: request.cursor } : {}),
      },
      filters,
    ),
    errorIssuesSchema,
    request.signal ? { signal: request.signal } : {},
  );
}

export async function fetchErrorIssue(
  issueId: string,
  filters: ErrorIssueFilters,
  request: { limit?: number; signal?: AbortSignal } = {},
): Promise<ErrorIssueDetail> {
  return apiFetchDataParsed(
    buildPageUrl(
      observabilityErrorsRoutes.issue(issueId),
      {
        ...(request.limit !== undefined ? { limit: request.limit } : {}),
      },
      {
        ...(filters.from ? { from: filters.from } : {}),
        ...(filters.to ? { to: filters.to } : {}),
      },
    ),
    errorIssueDetailSchema,
    request.signal ? { signal: request.signal } : {},
  );
}

/** Operator lifecycle transition (resolve/reopen/snooze) using the analytics:view permission. */
export async function updateErrorIssueStatus(
  issueId: string,
  update: ErrorIssueStatusUpdate,
  request: { from?: string; to?: string; signal?: AbortSignal } = {},
): Promise<ErrorIssue> {
  const url = buildPageUrl(
    observabilityErrorsRoutes.issue(issueId),
    {},
    {
      ...(request.from ? { from: request.from } : {}),
      ...(request.to ? { to: request.to } : {}),
    },
  );
  return apiFetchDataParsed(url, errorIssueSchema, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(update),
    ...(request.signal ? { signal: request.signal } : {}),
  });
}
