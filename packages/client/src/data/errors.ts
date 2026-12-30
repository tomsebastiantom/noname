import {
  analyticsErrorsRoutes,
  type CursorPage,
  type ErrorIssue,
  type ErrorIssueDetail,
  errorIssueDetailSchema,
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
};

export const ERROR_ISSUE_PAGE_SIZE = 25;

export async function fetchErrorIssues(
  filters: ErrorIssueFilters,
  request: { cursor?: string | null; limit?: number; signal?: AbortSignal } = {},
): Promise<CursorPage<ErrorIssue>> {
  return apiFetchDataParsed(
    buildPageUrl(
      analyticsErrorsRoutes.issues,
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
      analyticsErrorsRoutes.issue(issueId),
      {
        ...(request.limit !== undefined ? { limit: request.limit } : {}),
      },
      filters,
    ),
    errorIssueDetailSchema,
    request.signal ? { signal: request.signal } : {},
  );
}
