import { context, propagation, type Context } from "@opentelemetry/api";

export type TraceCarrier = {
  traceparent?: string;
  tracestate?: string;
};

/** Inject active OTEL context for BullMQ job payloads (worker extracts via propagation.extract). */
export function injectTraceCarrier(): TraceCarrier {
  const carrier: Record<string, string> = {};
  propagation.inject(context.active(), carrier);
  return {
    traceparent: carrier.traceparent,
    tracestate: carrier.tracestate,
  };
}

/**
 * The consumer half of a queue handoff. A job without a carrier (delayed/cron work started with no
 * request trace) stays a root; a job with one is parented under the producing request span.
 */
export function extractTraceCarrier(data: unknown): Context | null {
  if (!data || typeof data !== "object") return null;
  const record = data as Record<string, unknown>;
  if (typeof record.traceparent !== "string" || record.traceparent.length === 0) return null;
  return propagation.extract(context.active(), {
    traceparent: record.traceparent,
    ...(typeof record.tracestate === "string" ? { tracestate: record.tracestate } : {}),
  });
}
