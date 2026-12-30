import {
  observabilityRequestsRoutes,
  type RequestOutcome,
  requestTraceDetailSchema,
  type RequestTraceDetail,
  requestTracePageSchema,
  type RequestTracePage,
} from "@noname/contracts";
import { ApiFailureError, apiFetchDataParsed } from "../lib/api";
import { buildPageUrl } from "../lib/pagination";

export type {
  RequestOutcome,
  RequestSpan,
  RequestTraceDetail,
  RequestTracePage,
  RequestTraceSummary,
} from "@noname/contracts";

/** Concrete window plus the Requests filters the URL owns. */
export type RequestListFilters = {
  from: string;
  to: string;
  outcome?: RequestOutcome;
  route?: string;
  minDurationMs?: number;
  maxDurationMs?: number;
  traceId?: string;
  sessionId?: string;
};

export const REQUESTS_PAGE_SIZE = 25;

export async function fetchRequests(
  filters: RequestListFilters,
  request: { cursor?: string | null; limit?: number; signal?: AbortSignal } = {},
): Promise<RequestTracePage> {
  return apiFetchDataParsed(
    buildPageUrl(
      observabilityRequestsRoutes.list,
      {
        limit: request.limit ?? REQUESTS_PAGE_SIZE,
        ...(request.cursor ? { cursor: request.cursor } : {}),
      },
      {
        from: filters.from,
        to: filters.to,
        ...(filters.outcome ? { outcome: filters.outcome } : {}),
        ...(filters.route?.trim() ? { route: filters.route.trim() } : {}),
        ...(filters.minDurationMs !== undefined ? { minDurationMs: filters.minDurationMs } : {}),
        ...(filters.maxDurationMs !== undefined ? { maxDurationMs: filters.maxDurationMs } : {}),
        ...(filters.traceId?.trim() ? { traceId: filters.traceId.trim() } : {}),
        ...(filters.sessionId?.trim() ? { sessionId: filters.sessionId.trim() } : {}),
      },
    ),
    requestTracePageSchema,
    request.signal ? { signal: request.signal } : {},
  );
}

export async function fetchRequestTrace(
  traceId: string,
  filters: { from?: string; to?: string } = {},
  request: { signal?: AbortSignal } = {},
): Promise<RequestTraceDetail | null> {
  try {
    return await apiFetchDataParsed(
      buildPageUrl(
        observabilityRequestsRoutes.detail(traceId),
        {},
        {
          ...(filters.from ? { from: filters.from } : {}),
          ...(filters.to ? { to: filters.to } : {}),
        },
      ),
      requestTraceDetailSchema,
      request.signal ? { signal: request.signal } : {},
    );
  } catch (cause) {
    if (
      cause instanceof ApiFailureError &&
      (cause.code === "NOT_FOUND" || cause.code === "HTTP_404")
    ) {
      return null;
    }
    throw cause;
  }
}
