import { z } from "zod";
import type { RouteDescriptor } from "./flags";

/**
 * Trace rows cross the HTTP boundary (CON-01).
 *
 * The server (`analytics/jaeger-client.ts`) and the client (`admin/traces.ts`) declared these shapes twice, field for field,
 * and the client read `body.data ?? []` — so a renamed field became an empty trace list with no error anywhere. One
 * declaration here, parsed at the boundary instead.
 */
export const traceSummaryDtoSchema = z.object({
  traceId: z.string(),
  rootOperation: z.string(),
  durationMs: z.number(),
  startTime: z.string(),
  spanCount: z.number(),
  hasError: z.boolean(),
});

export const traceSpanDtoSchema = z.object({
  spanId: z.string(),
  operationName: z.string(),
  durationMs: z.number(),
  startTime: z.string(),
  depth: z.number(),
  serviceName: z.string(),
  tags: z.record(z.string(), z.string()),
});

export const traceDetailSchema = z.object({
  summary: traceSummaryDtoSchema,
  spans: z.array(traceSpanDtoSchema),
});

export const traceSummaryDtosSchema = z.array(traceSummaryDtoSchema);

/** The route paths live next to the shapes so a client cannot spell one independently (CON-01). */
export const analyticsTracesRoutes = {
  list: (limit: number, lookback: string) =>
    `/api/analytics/traces?limit=${encodeURIComponent(String(limit))}&lookback=${encodeURIComponent(lookback)}`,
  detail: (traceId: string) => `/api/analytics/traces/${encodeURIComponent(traceId)}`,
};

export type TraceSummaryDto = z.infer<typeof traceSummaryDtoSchema>;
export type TraceSpanDto = z.infer<typeof traceSpanDtoSchema>;
export type TraceDetail = z.infer<typeof traceDetailSchema>;

/**
 * The analytics routes that answer JSON, as descriptors.
 *
 * The chunk route is absent on purpose: it answers a stored JSON body (`c.body`) with the storage key as its address, not an
 * envelope, so there is no payload shape to contract beyond the key check it already performs.
 */
export const analyticsRouteTable = {
  traces: { method: "GET", path: "/api/analytics/traces", response: traceSummaryDtosSchema },
  traceDetail: {
    method: "GET",
    path: "/api/analytics/traces/:traceId",
    response: traceDetailSchema,
  },
} as const satisfies Record<string, RouteDescriptor<z.ZodTypeAny>>;
