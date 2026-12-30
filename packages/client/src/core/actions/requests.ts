import type { RequestTraceDetail, RequestTraceSummary } from "@noname/contracts";
import { fetchRequests, fetchRequestTrace } from "../../data/requests";
import { ADMIN_STATE } from "../admin-state";
import type { CatalogActionHandler } from "./types";

export const REQUEST_ERROR_CODES = {
  list: "requests.loadFailed",
  detail: "requests.detailLoadFailed",
  notFound: "requests.notFound",
} as const;

const STATE = ADMIN_STATE.requests;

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

let listToken = 0;
let detailToken = 0;

/** Test-only reset of the request race guards between action tests. */
export function resetRequestsActionsForTests(): void {
  listToken = 0;
  detailToken = 0;
}

export const requestsActions = {
  loadRequestsAdmin: (async (params, setState) => {
    const record = recordOf(params);
    const from = text(record.from);
    const to = text(record.to);
    if (!from || !to) return;
    const cursor = text(record.cursor);
    const outcome =
      record.outcome === "ok" || record.outcome === "error" || record.outcome === "rejected"
        ? record.outcome
        : undefined;
    const route = text(record.route);
    const traceId = text(record.traceId);
    const sessionId = text(record.sessionId);
    const minDurationMs = numberValue(record.minDurationMs);
    const maxDurationMs = numberValue(record.maxDurationMs);
    const token = ++listToken;
    setState(STATE.error, null);
    if (!cursor) setState(STATE.items, []);
    setState(STATE.loading, true);
    try {
      const page = await fetchRequests(
        {
          from,
          to,
          ...(outcome ? { outcome } : {}),
          ...(route ? { route } : {}),
          ...(minDurationMs !== undefined ? { minDurationMs } : {}),
          ...(maxDurationMs !== undefined ? { maxDurationMs } : {}),
          ...(traceId ? { traceId } : {}),
          ...(sessionId ? { sessionId } : {}),
        },
        { ...(cursor ? { cursor } : {}) },
      );
      if (token !== listToken) return;
      setState(STATE.items, page.items as RequestTraceSummary[]);
      setState(STATE.nextCursor, page.nextCursor);
      setState(STATE.previousCursor, page.previousCursor);
    } catch {
      if (token !== listToken) return;
      setState(STATE.error, REQUEST_ERROR_CODES.list);
    } finally {
      if (token === listToken) setState(STATE.loading, false);
    }
  }) satisfies CatalogActionHandler,

  loadRequestTrace: (async (params, setState) => {
    const record = recordOf(params);
    const traceId = text(record.traceId);
    const from = text(record.from);
    const to = text(record.to);
    if (!traceId) {
      setState(STATE.selectedTraceId, null);
      setState(STATE.detail, null);
      setState(STATE.detailError, null);
      return;
    }
    const token = ++detailToken;
    setState(STATE.selectedTraceId, traceId);
    setState(STATE.detail, null);
    setState(STATE.detailError, null);
    setState(STATE.detailLoading, true);
    try {
      const detail: RequestTraceDetail | null = await fetchRequestTrace(traceId, {
        ...(from ? { from } : {}),
        ...(to ? { to } : {}),
      });
      if (token !== detailToken) return;
      if (!detail) setState(STATE.detailError, REQUEST_ERROR_CODES.notFound);
      else setState(STATE.detail, detail);
    } catch {
      if (token !== detailToken) return;
      setState(STATE.detailError, REQUEST_ERROR_CODES.detail);
    } finally {
      if (token === detailToken) setState(STATE.detailLoading, false);
    }
  }) satisfies CatalogActionHandler,
};
