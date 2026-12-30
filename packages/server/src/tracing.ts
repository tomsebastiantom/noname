import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { W3CTraceContextPropagator } from "@opentelemetry/core";
import { context, propagation, trace } from "@opentelemetry/api";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { HttpInstrumentation } from "@opentelemetry/instrumentation-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { BatchSpanProcessor, type SpanProcessor } from "@opentelemetry/sdk-trace";
import { SpanRedactionProcessor } from "./platform/tracing/span-attributes";

const DEFAULT_OTLP_BASE = "http://localhost:4318";

/**
 * The OTLP signal endpoint. `OTEL_EXPORTER_OTLP_ENDPOINT` is a base URL by spec and the traces path is
 * appended here; `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` is already a full URL and wins. Accepting an
 * `/v1/traces` value in the base variable too keeps an existing deployment's value from becoming
 * `/v1/traces/v1/traces`.
 */
export function resolveOtlpTracesEndpoint(env: NodeJS.ProcessEnv = process.env): string {
  const full = env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT?.trim();
  if (full) return full;
  const base = (env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim() || DEFAULT_OTLP_BASE).replace(/\/+$/, "");
  if (base.endsWith("/v1/traces")) return base;
  try {
    const parsed = new URL(base);
    parsed.pathname = `${parsed.pathname.replace(/\/+$/, "")}/v1/traces`;
    return parsed.toString();
  } catch {
    console.warn("[tracing] invalid OTLP endpoint; using fallback", base);
    return `${base}/v1/traces`;
  }
}

/** The OpenTelemetry SDK and whether start ran — one mutable thing, process-wide by nature. */
const tracingState: { sdk: NodeSDK | null; started: boolean; stopping: Promise<void> | null } = {
  sdk: null,
  started: false,
  stopping: null,
};

/**
 * Builds the exact SDK the server starts. The explicit instrumentation list is deliberate: the bulk
 * auto-instrumentation package registered overlapping HTTP hooks under Bun, producing either two
 * server spans for one request or none at all. One HttpInstrumentation, an explicit W3C propagator and
 * an AsyncLocalStorage context manager give one server span whose parent is the incoming trace.
 * A processor is injectable so tests exercise this configuration without a collector.
 */
export function buildTracingSdk(options: { spanProcessor?: SpanProcessor } = {}): NodeSDK {
  const processor =
    options.spanProcessor ??
    new BatchSpanProcessor({
      exporter: new OTLPTraceExporter({
        url: resolveOtlpTracesEndpoint(),
      }),
      maxQueueSize: 2048,
      maxExportBatchSize: 512,
      scheduledDelayMillis: 5000,
      exportTimeoutMillis: 30000,
    });
  return new NodeSDK({
    resource: resourceFromAttributes({
      "service.name": "noname-server",
      "deployment.environment": process.env.NODE_ENV || "development",
    }),
    textMapPropagator: new W3CTraceContextPropagator(),
    contextManager: new AsyncLocalStorageContextManager(),
    spanProcessors: [new SpanRedactionProcessor(processor)],
    instrumentations: [
      // Incoming request spans are named by kernel/http/http-tracing once Hono has matched the route.
      new HttpInstrumentation(),
    ],
  });
}

/**
 * Start tracing — at preload time, before the modules it instruments are imported.
 *
 * Fails open on purpose: a missing or unreachable collector, or an instrumentation that throws on an exotic platform, must never keep
 * the server from booting. The failure is logged and tracing stays off (SRV-C-09).
 */
export function startTracing(): void {
  if (tracingState.started) return;
  const endpoint = resolveOtlpTracesEndpoint();
  try {
    tracingState.sdk = buildTracingSdk();
    tracingState.sdk.start();
    tracingState.started = true;
    // Deliberately console, not platform/logger: importing the logger pulls in prom-client and
    // lifecycle modules, which load node:http before this SDK starts and defeat instrumentation.
    console.log(`[tracing] OTLP exporter → ${endpoint}`);
  } catch (cause) {
    tracingState.sdk = null;
    tracingState.started = false;
    console.warn(
      `[tracing] disabled (failed open): ${cause instanceof Error ? cause.message : String(cause)}`,
    );
  }
}

/** Whether instrumentation is active — used by the boot test to assert fail-open behaviour. */
export function tracingStarted(): boolean {
  return tracingState.started;
}

/**
 * Shutdown is owned by the entrypoint (after its queue drain). Concurrent callers share one in-flight
 * promise, and sdk/started stay set until shutdown completes so `startTracing` cannot create a second
 * SDK while the first is draining.
 */
export function stopTracing(): Promise<void> {
  if (tracingState.stopping) return tracingState.stopping;
  const sdk = tracingState.sdk;
  if (!sdk) return Promise.resolve();

  const shutdown = (async () => {
    try {
      await sdk.shutdown();
    } catch (cause) {
      // Lazy by design: the swallowed-failure metric module must not load before instrumentation.
      const { noteSwallowed } = await import("./platform/swallowed");
      noteSwallowed("tracing.shutdown", cause);
    } finally {
      // NodeSDK registers global providers; unregister so a stopped/restarted process does not hand
      // spans to the shut-down provider.
      trace.disable();
      propagation.disable();
      context.disable();
      tracingState.sdk = null;
      tracingState.started = false;
      tracingState.stopping = null;
    }
  })();
  tracingState.stopping = shutdown;
  return shutdown;
}
