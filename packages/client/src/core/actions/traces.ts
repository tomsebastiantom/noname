import { fetchTraceDetail, fetchTraces } from "../../data/traces";
import { ADMIN_STATE } from "../admin-state";
import { actionError } from "./action-error";
import type { CatalogActionHandler } from "./types";

/** Stable codes for failures without a server message; `TracesAdmin` maps them to its label props. */
export const TRACE_ERROR_CODES = {
  load: "traces.loadFailed",
  notFound: "traces.notFound",
  detail: "traces.detailLoadFailed",
} as const;

let detailRequestToken = 0;

export const tracesActions = {
  loadTracesAdmin: (async (_params, setState) => {
    setState(ADMIN_STATE.traces.loading, true);
    setState(ADMIN_STATE.traces.error, null);
    try {
      const traces = await fetchTraces(50, "1h");
      setState(ADMIN_STATE.traces.traces, traces);
    } catch (err) {
      setState(ADMIN_STATE.traces.error, actionError(err, TRACE_ERROR_CODES.load));
      setState(ADMIN_STATE.traces.traces, []);
    } finally {
      setState(ADMIN_STATE.traces.loading, false);
    }
  }) satisfies CatalogActionHandler,

  loadTraceDetail: (async (params, setState) => {
    const traceId = String((params as { traceId?: string }).traceId ?? "");
    if (!traceId) return;
    const requestToken = ++detailRequestToken;
    setState(ADMIN_STATE.traces.selectedTraceId, traceId);
    setState(ADMIN_STATE.traces.detailLoading, true);
    setState(ADMIN_STATE.traces.detailError, null);
    try {
      const detail = await fetchTraceDetail(traceId);
      if (requestToken !== detailRequestToken) return;
      if (!detail) {
        setState(ADMIN_STATE.traces.detailError, TRACE_ERROR_CODES.notFound);
        setState(ADMIN_STATE.traces.detailSpans, []);
        return;
      }
      setState(ADMIN_STATE.traces.selectedTraceId, traceId);
      setState(ADMIN_STATE.traces.detailSpans, detail.spans);
    } catch (err) {
      if (requestToken !== detailRequestToken) return;
      setState(ADMIN_STATE.traces.detailError, actionError(err, TRACE_ERROR_CODES.detail));
      setState(ADMIN_STATE.traces.detailSpans, []);
    } finally {
      if (requestToken === detailRequestToken) {
        setState(ADMIN_STATE.traces.detailLoading, false);
      }
    }
  }) satisfies CatalogActionHandler,
};
