import {
  observabilitySessionsRoutes,
  type SessionDetail,
  sessionDetailSchema,
  type SessionErrorsPage,
  sessionErrorsPageSchema,
  type SessionPage,
  sessionPageSchema,
  type SessionRequestsPage,
  sessionRequestsPageSchema,
  type SessionTimelinePage,
  sessionTimelinePageSchema,
} from "@noname/contracts";
import { ApiFailureError, apiFetchDataParsed } from "../lib/api";
import { buildPageUrl } from "../lib/pagination";

export type {
  ErrorOccurrence,
  SessionDetail,
  SessionErrorsPage,
  SessionPage,
  SessionRequestsPage,
  SessionSummary,
  SessionTimelineEntry,
  SessionTimelinePage,
} from "@noname/contracts";

/** Concrete window (ISO instants) required by every Sessions read. */
export type SessionWindow = { from: string; to: string };

export type SessionListFilters = SessionWindow & { q?: string };

export type SessionRequestFilters = SessionWindow & {
  outcome?: "ok" | "error" | "rejected";
  route?: string;
  minDurationMs?: number;
  maxDurationMs?: number;
  traceId?: string;
};

export const SESSIONS_PAGE_SIZE = 25;
export const SESSION_TIMELINE_PAGE_SIZE = 25;
export const SESSION_ERRORS_PAGE_SIZE = 25;
export const SESSION_REQUESTS_PAGE_SIZE = 25;

function pageRequest(request: { cursor?: string | null; limit?: number }, defaultLimit: number) {
  return {
    limit: request.limit ?? defaultLimit,
    ...(request.cursor ? { cursor: request.cursor } : {}),
  };
}

export async function fetchSessions(
  filters: SessionListFilters,
  request: { cursor?: string | null; limit?: number; signal?: AbortSignal } = {},
): Promise<SessionPage> {
  return apiFetchDataParsed(
    buildPageUrl(observabilitySessionsRoutes.list, pageRequest(request, SESSIONS_PAGE_SIZE), {
      from: filters.from,
      to: filters.to,
      q: filters.q?.trim() || undefined,
    }),
    sessionPageSchema,
    request.signal ? { signal: request.signal } : {},
  );
}

export async function fetchSession(
  sessionId: string,
  window: SessionWindow,
  request: { signal?: AbortSignal } = {},
): Promise<SessionDetail | null> {
  try {
    return await apiFetchDataParsed(
      buildPageUrl(
        observabilitySessionsRoutes.session(sessionId),
        {},
        {
          from: window.from,
          to: window.to,
        },
      ),
      sessionDetailSchema,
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

export async function fetchSessionTimeline(
  sessionId: string,
  filters: SessionWindow,
  request: { cursor?: string | null; limit?: number; signal?: AbortSignal } = {},
): Promise<SessionTimelinePage> {
  return apiFetchDataParsed(
    buildPageUrl(
      observabilitySessionsRoutes.timeline(sessionId),
      pageRequest(request, SESSION_TIMELINE_PAGE_SIZE),
      { from: filters.from, to: filters.to },
    ),
    sessionTimelinePageSchema,
    request.signal ? { signal: request.signal } : {},
  );
}

export async function fetchSessionErrors(
  sessionId: string,
  filters: SessionWindow,
  request: { cursor?: string | null; limit?: number; signal?: AbortSignal } = {},
): Promise<SessionErrorsPage> {
  return apiFetchDataParsed(
    buildPageUrl(
      observabilitySessionsRoutes.errors(sessionId),
      pageRequest(request, SESSION_ERRORS_PAGE_SIZE),
      { from: filters.from, to: filters.to },
    ),
    sessionErrorsPageSchema,
    request.signal ? { signal: request.signal } : {},
  );
}

export async function fetchSessionRequests(
  sessionId: string,
  filters: SessionRequestFilters,
  request: { cursor?: string | null; limit?: number; signal?: AbortSignal } = {},
): Promise<SessionRequestsPage> {
  return apiFetchDataParsed(
    buildPageUrl(
      observabilitySessionsRoutes.requests(sessionId),
      pageRequest(request, SESSION_REQUESTS_PAGE_SIZE),
      {
        from: filters.from,
        to: filters.to,
        ...(filters.outcome ? { outcome: filters.outcome } : {}),
        ...(filters.route?.trim() ? { route: filters.route.trim() } : {}),
        ...(filters.minDurationMs !== undefined ? { minDurationMs: filters.minDurationMs } : {}),
        ...(filters.maxDurationMs !== undefined ? { maxDurationMs: filters.maxDurationMs } : {}),
        ...(filters.traceId?.trim() ? { traceId: filters.traceId.trim() } : {}),
      },
    ),
    sessionRequestsPageSchema,
    request.signal ? { signal: request.signal } : {},
  );
}
