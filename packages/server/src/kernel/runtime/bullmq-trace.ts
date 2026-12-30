import {
  context,
  propagation,
  SpanKind,
  SpanStatusCode,
  trace,
  type Attributes,
  type Context,
  type Tracer,
} from "@opentelemetry/api";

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

function publishErrorType(error: unknown): string {
  if (error && typeof error === "object" && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && code.length > 0) return code;
  }
  return error instanceof Error ? error.name : "Error";
}

/**
 * The Queue-layer publish span. Carrier injection stays at each producer call (guard-enforced), so
 * the publish span and the worker span are siblings under the producing request.
 */
export async function traceQueuePublish<T>(
  queueName: string,
  jobNames: readonly string[],
  operation: () => Promise<T>,
  tracer: Tracer = trace.getTracer("noname-server.bullmq-queue"),
): Promise<T> {
  const attributes: Attributes = {
    "messaging.system": "bullmq",
    "messaging.destination.name": queueName,
    "bullmq.queue": queueName,
    "bullmq.publish.count": jobNames.length,
  };
  if (jobNames.length > 0) attributes["bullmq.job.names"] = jobNames.join(",");
  return tracer.startActiveSpan(
    `bullmq.publish ${queueName}`,
    { kind: SpanKind.PRODUCER, attributes },
    async (span) => {
      try {
        return await operation();
      } catch (error) {
        span.setAttribute("error.type", publishErrorType(error));
        span.recordException(error instanceof Error ? error : new Error(String(error)));
        span.setStatus({ code: SpanStatusCode.ERROR });
        throw error;
      } finally {
        span.end();
      }
    },
  );
}
