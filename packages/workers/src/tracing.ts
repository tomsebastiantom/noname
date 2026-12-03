/**
 * One span per edge request (WRK-10).
 *
 * The edge described its requests in logs — id, site, org source, lane — but emitted **no span**, so an incident could be followed line by line and never joined to the
 * trace that crossed the API. The OpenTelemetry SDK is a dependency of this package; what it cannot do here is *configure* itself, because a Worker has no process to
 * own a provider. So the edge uses the API only: if the host (or a test) registers a provider, spans are recorded; if nothing is registered, the API's no-op tracer
 * makes this free. That is the same shape Cloudflare's own Workers instrumentation takes — instrument at the request boundary, let the runtime supply the exporter.
 */
import {
  context as otelContext,
  type Span,
  SpanKind,
  SpanStatusCode,
  trace,
} from "@opentelemetry/api";
import type { RequestContext } from "./request-context";

const TRACER_NAME = "noname-edge";

/** A parent context built from the caller's `traceparent` trace id, so the edge joins the caller's trace rather than starting a second one. */
function parentContextFor(traceId: string | null) {
  if (!traceId) return otelContext.active();
  // A valid (non-zero) trace id is the only thing traceparent gives us here; the span id and flags of the remote parent are not needed to join the trace.
  return trace.setSpanContext(otelContext.active(), {
    traceId,
    spanId: traceId.slice(0, 16),
    traceFlags: 1,
    isRemote: true,
  });
}

/**
 * Start the request span. Attributes are the ones the log line carries, so a log line and its span can be matched by request id.
 */
export function startRequestSpan(
  context: RequestContext,
  attributes: Record<string, string> = {},
): Span {
  const tracer = trace.getTracer(TRACER_NAME);
  const span = tracer.startSpan(
    "edge.request",
    {
      kind: SpanKind.SERVER,
      attributes: {
        "http.request.method": context.method,
        "url.path": context.path,
        "edge.request_id": context.requestId,
        "edge.org_source": context.orgSource,
        "edge.identity_lane": context.lane,
        ...(context.siteId ? { "edge.site_id": context.siteId } : {}),
        ...attributes,
      },
    },
    parentContextFor(context.traceId),
  );
  return span;
}

/** Close the span with the outcome the response carried. */
export function endRequestSpan(span: Span, status: number, durationMs: number): void {
  span.setAttributes({
    "http.response.status_code": status,
    "edge.duration_ms": durationMs,
  });
  if (status >= 500) {
    span.setStatus({ code: SpanStatusCode.ERROR, message: `edge responded ${status}` });
  }
  span.end();
}
