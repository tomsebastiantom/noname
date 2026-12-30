import type {
  ErrorOccurrence,
  RequestTraceSummary,
  SessionDetail,
  SessionTimelineEntry,
} from "@noname/contracts";
import {
  applyReplayRetention,
  fetchReplayRetention,
  fetchReplaySessionPlayback,
  type ReplayPlaybackState,
  type ReplayRetentionApply,
  type ReplayRetentionUsage,
  saveReplayRetention,
} from "../../data/session-replay";
import {
  fetchSession,
  fetchSessionErrors,
  fetchSessionRequests,
  fetchSessions,
  fetchSessionTimeline,
} from "../../data/sessions";
import { getDeploymentReplayPolicy } from "../../platform/browser-replay-policy";
import { ADMIN_STATE } from "../admin-state";
import type { CatalogActionHandler } from "./types";

export const SESSION_ERROR_CODES = {
  list: "sessions.loadFailed",
  detail: "sessions.detailLoadFailed",
  notFound: "sessions.notFound",
  timeline: "sessions.timelineFailed",
  errors: "sessions.errorsFailed",
  requests: "sessions.requestsFailed",
  playback: "sessions.playbackFailed",
  retention: "sessions.retentionFailed",
} as const;

const STATE = ADMIN_STATE.sessions;

function recordOf(params: unknown): Record<string, unknown> {
  return params && typeof params === "object" ? (params as Record<string, unknown>) : {};
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function numberValue(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) {
    return Number(value);
  }
  return undefined;
}

function requestFilterParams(record: Record<string, unknown>) {
  const outcome: "ok" | "error" | "rejected" | undefined =
    record.outcome === "ok" || record.outcome === "error" || record.outcome === "rejected"
      ? record.outcome
      : undefined;
  const route = text(record.route);
  const traceId = text(record.traceId);
  const minDurationMs = numberValue(record.minDurationMs);
  const maxDurationMs = numberValue(record.maxDurationMs);
  return {
    ...(outcome ? { outcome } : {}),
    ...(route ? { route } : {}),
    ...(minDurationMs !== undefined ? { minDurationMs } : {}),
    ...(maxDurationMs !== undefined ? { maxDurationMs } : {}),
    ...(traceId ? { traceId } : {}),
  };
}

let listToken = 0;
let detailToken = 0;
let timelineToken = 0;
let errorsToken = 0;
let requestsToken = 0;
let playbackToken = 0;

/** Test-only reset of the request race guards between action tests. */
export function resetSessionsActionsForTests(): void {
  listToken = 0;
  detailToken = 0;
  timelineToken = 0;
  errorsToken = 0;
  requestsToken = 0;
  playbackToken = 0;
}

export const sessionsActions = {
  loadSessionsAdmin: (async (params, setState) => {
    const record = recordOf(params);
    const from = text(record.from);
    const to = text(record.to);
    const cursor = text(record.cursor);
    if (!from || !to) return;
    const token = ++listToken;
    setState(STATE.error, null);
    if (!cursor) setState(STATE.items, []);
    setState(STATE.loading, true);
    try {
      const page = await fetchSessions(
        { from, to, ...(text(record.q) ? { q: text(record.q) } : {}) },
        { ...(cursor ? { cursor } : {}) },
      );
      if (token !== listToken) return;
      setState(STATE.items, page.items);
      setState(STATE.nextCursor, page.nextCursor);
      setState(STATE.previousCursor, page.previousCursor);
    } catch {
      if (token !== listToken) return;
      setState(STATE.error, SESSION_ERROR_CODES.list);
    } finally {
      if (token === listToken) setState(STATE.loading, false);
    }
  }) satisfies CatalogActionHandler,

  loadSessionDetail: (async (params, setState) => {
    const record = recordOf(params);
    const sessionId = text(record.sessionId);
    const from = text(record.from);
    const to = text(record.to);
    if (!sessionId || !from || !to) {
      setState(STATE.selectedSessionId, null);
      setState(STATE.detail, null);
      setState(STATE.detailError, null);
      return;
    }
    const token = ++detailToken;
    setState(STATE.selectedSessionId, sessionId);
    setState(STATE.detail, null);
    setState(STATE.detailError, null);
    setState(STATE.detailLoading, true);
    try {
      const detail: SessionDetail | null = await fetchSession(sessionId, { from, to });
      if (token !== detailToken) return;
      if (!detail) setState(STATE.detailError, SESSION_ERROR_CODES.notFound);
      else setState(STATE.detail, detail);
    } catch {
      if (token !== detailToken) return;
      setState(STATE.detailError, SESSION_ERROR_CODES.detail);
    } finally {
      if (token === detailToken) setState(STATE.detailLoading, false);
    }
  }) satisfies CatalogActionHandler,

  loadSessionTimeline: (async (params, setState) => {
    const record = recordOf(params);
    const sessionId = text(record.sessionId);
    const from = text(record.from);
    const to = text(record.to);
    if (!sessionId || !from || !to) return;
    const cursor = text(record.cursor);
    const token = ++timelineToken;
    setState(STATE.timelineError, null);
    if (!cursor) setState(STATE.timeline, []);
    setState(STATE.timelineLoading, true);
    try {
      const page = await fetchSessionTimeline(
        sessionId,
        { from, to },
        { ...(cursor ? { cursor } : {}) },
      );
      if (token !== timelineToken) return;
      setState(STATE.timeline, page.items as SessionTimelineEntry[]);
      setState(STATE.timelineNextCursor, page.nextCursor);
      setState(STATE.timelinePreviousCursor, page.previousCursor);
    } catch {
      if (token !== timelineToken) return;
      setState(STATE.timelineError, SESSION_ERROR_CODES.timeline);
    } finally {
      if (token === timelineToken) setState(STATE.timelineLoading, false);
    }
  }) satisfies CatalogActionHandler,

  loadSessionErrors: (async (params, setState) => {
    const record = recordOf(params);
    const sessionId = text(record.sessionId);
    const from = text(record.from);
    const to = text(record.to);
    if (!sessionId || !from || !to) return;
    const cursor = text(record.cursor);
    const token = ++errorsToken;
    setState(STATE.errorsError, null);
    if (!cursor) setState(STATE.errors, []);
    setState(STATE.errorsLoading, true);
    try {
      const page = await fetchSessionErrors(
        sessionId,
        { from, to },
        { ...(cursor ? { cursor } : {}) },
      );
      if (token !== errorsToken) return;
      setState(STATE.errors, page.items as ErrorOccurrence[]);
      setState(STATE.errorsNextCursor, page.nextCursor);
      setState(STATE.errorsPreviousCursor, page.previousCursor);
    } catch {
      if (token !== errorsToken) return;
      setState(STATE.errorsError, SESSION_ERROR_CODES.errors);
    } finally {
      if (token === errorsToken) setState(STATE.errorsLoading, false);
    }
  }) satisfies CatalogActionHandler,

  loadSessionRequests: (async (params, setState) => {
    const record = recordOf(params);
    const sessionId = text(record.sessionId);
    const from = text(record.from);
    const to = text(record.to);
    if (!sessionId || !from || !to) return;
    const cursor = text(record.cursor);
    const token = ++requestsToken;
    setState(STATE.requestsError, null);
    if (!cursor) setState(STATE.requests, []);
    setState(STATE.requestsLoading, true);
    try {
      const page = await fetchSessionRequests(
        sessionId,
        { from, to, ...requestFilterParams(record) },
        { ...(cursor ? { cursor } : {}) },
      );
      if (token !== requestsToken) return;
      setState(STATE.requests, page.items as RequestTraceSummary[]);
      setState(STATE.requestsNextCursor, page.nextCursor);
      setState(STATE.requestsPreviousCursor, page.previousCursor);
    } catch {
      if (token !== requestsToken) return;
      setState(STATE.requestsError, SESSION_ERROR_CODES.requests);
    } finally {
      if (token === requestsToken) setState(STATE.requestsLoading, false);
    }
  }) satisfies CatalogActionHandler,

  playSessionReplay: (async (params, setState) => {
    const record = recordOf(params);
    const sessionId = text(record.sessionId);
    if (!sessionId) return;
    const storageKeys = Array.isArray(record.storageKeys)
      ? record.storageKeys.filter((key): key is string => typeof key === "string" && key.length > 0)
      : [];
    const token = ++playbackToken;
    setState(STATE.playback, { status: "loading" } satisfies ReplayPlaybackState);
    try {
      const playback = await fetchReplaySessionPlayback(storageKeys);
      if (token !== playbackToken) return;
      setState(STATE.playback, playback);
    } catch {
      if (token !== playbackToken) return;
      setState(STATE.playback, {
        status: "error",
        message: SESSION_ERROR_CODES.playback,
      } satisfies ReplayPlaybackState);
    }
  }) satisfies CatalogActionHandler,

  clearSessionReplay: (async (_params, setState) => {
    playbackToken += 1;
    setState(STATE.playback, null);
  }) satisfies CatalogActionHandler,

  loadSessionsReplayPrivacy: (async (_params, setState) => {
    // A host read: the same sample predicate and SDK defaults the browser observability init uses.
    setState(STATE.privacy, getDeploymentReplayPolicy());
  }) satisfies CatalogActionHandler,

  loadSessionReplayRetention: (async (params, setState) => {
    if (recordOf(params).enabled === false) return;
    setState(STATE.retentionLoading, true);
    setState(STATE.retentionError, null);
    try {
      const view: ReplayRetentionUsage = await fetchReplayRetention();
      setState(STATE.retention, view);
    } catch {
      setState(STATE.retentionError, SESSION_ERROR_CODES.retention);
    } finally {
      setState(STATE.retentionLoading, false);
    }
  }) satisfies CatalogActionHandler,

  saveSessionReplayRetention: (async (params, setState) => {
    const record = recordOf(params);
    const update: { retentionDays?: number; maxBytes?: number } = {};
    const days = numberValue(record.retentionDays);
    const bytes = numberValue(record.maxBytes);
    if (days !== undefined && days > 0) update.retentionDays = Math.floor(days);
    if (bytes !== undefined && bytes > 0) update.maxBytes = Math.round(bytes);
    setState(STATE.retentionSaving, true);
    setState(STATE.retentionSaved, false);
    setState(STATE.retentionError, null);
    try {
      const view: ReplayRetentionUsage = await saveReplayRetention(update);
      setState(STATE.retention, view);
      setState(STATE.retentionSaved, true);
    } catch {
      setState(STATE.retentionError, SESSION_ERROR_CODES.retention);
    } finally {
      setState(STATE.retentionSaving, false);
    }
  }) satisfies CatalogActionHandler,

  applySessionReplayRetention: (async (_params, setState) => {
    setState(STATE.retentionSaving, true);
    setState(STATE.retentionError, null);
    try {
      const applied: ReplayRetentionApply = await applyReplayRetention();
      setState(STATE.retentionApplied, applied);
      const view: ReplayRetentionUsage = await fetchReplayRetention();
      setState(STATE.retention, view);
    } catch {
      setState(STATE.retentionError, SESSION_ERROR_CODES.retention);
    } finally {
      setState(STATE.retentionSaving, false);
    }
  }) satisfies CatalogActionHandler,
};
