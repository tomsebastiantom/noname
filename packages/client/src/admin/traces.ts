import {
  analyticsTracesRoutes,
  type TraceDetail,
  type TraceSummaryDto,
  traceDetailSchema,
  traceSummaryDtosSchema,
} from "@noname/contracts";
import { ApiFailureError, apiFetchDataParsed } from "../lib/api";

/**
 * Trace queries (CON-01).
 *
 * These rows used to be typed here and on the server, twice, field for field — and read as `body.data ?? []`, so a renamed
 * field became an empty trace list rather than an error. The schema lives in `@noname/contracts` and is parsed at the
 * boundary, so drift fails with a field path.
 */
export type { TraceDetail, TraceSpanDto, TraceSummaryDto } from "@noname/contracts";

export async function fetchTraces(limit = 50, lookback = "1h"): Promise<TraceSummaryDto[]> {
  return apiFetchDataParsed(analyticsTracesRoutes.list(limit, lookback), traceSummaryDtosSchema);
}

export async function fetchTraceDetail(traceId: string): Promise<TraceDetail | null> {
  try {
    return await apiFetchDataParsed(analyticsTracesRoutes.detail(traceId), traceDetailSchema);
  } catch (cause) {
    // "No such trace" is the server's NOT_FOUND code (or the status-derived fallback when a body carries none), never a bare
    // status: a proxy 404 or a stale deploy must not read as "this trace does not exist" (CON-04).
    if (
      cause instanceof ApiFailureError &&
      (cause.code === "NOT_FOUND" || cause.code === "HTTP_404")
    ) {
      return null;
    }
    throw cause;
  }
}
