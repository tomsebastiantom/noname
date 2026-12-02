import { getNodeAutoInstrumentations } from "@opentelemetry/auto-instrumentations-node";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { BatchSpanProcessor } from "@opentelemetry/sdk-trace";
import { logRaw } from "./platform/logger";
import { noteSwallowed } from "./platform/swallowed";

const otlpEndpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT || "http://localhost:4318/v1/traces";

/** The OpenTelemetry SDK and whether start ran — one mutable thing, process-wide by nature. */
const tracingState: { sdk: NodeSDK | null; started: boolean } = { sdk: null, started: false };

function buildSdk(): NodeSDK {
  return new NodeSDK({
    resource: resourceFromAttributes({
      "service.name": "noname-server",
      "deployment.environment": process.env.NODE_ENV || "development",
    }),
    spanProcessors: [
      new BatchSpanProcessor({
        exporter: new OTLPTraceExporter({ url: otlpEndpoint }),
        maxQueueSize: 2048,
        maxExportBatchSize: 512,
        scheduledDelayMillis: 5000,
        exportTimeoutMillis: 30000,
      }),
    ],
    instrumentations: [
      getNodeAutoInstrumentations({
        "@opentelemetry/instrumentation-http": { enabled: true },
        "@opentelemetry/instrumentation-pg": { enabled: true },
        "@opentelemetry/instrumentation-ioredis": { enabled: true },
        "@opentelemetry/instrumentation-aws-sdk": { enabled: true },
        "@opentelemetry/instrumentation-fs": { enabled: false },
        "@opentelemetry/instrumentation-dns": { enabled: false },
        "@opentelemetry/instrumentation-net": { enabled: false },
      }),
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
  try {
    tracingState.sdk = buildSdk();
    tracingState.sdk.start();
    tracingState.started = true;
    logRaw("info", `[tracing] OTLP exporter → ${otlpEndpoint}`);
  } catch (cause) {
    tracingState.sdk = null;
    logRaw(
      "warn",
      `[tracing] disabled (failed open): ${cause instanceof Error ? cause.message : String(cause)}`,
    );
  }
}

/** Whether instrumentation is active — used by the boot test to assert fail-open behaviour. */
export function tracingStarted(): boolean {
  return tracingState.started;
}

export async function stopTracing(): Promise<void> {
  await tracingState.sdk?.shutdown().catch((cause) => noteSwallowed("tracing.shutdown", cause));
}

process.on("SIGTERM", () => {
  void tracingState.sdk
    ?.shutdown()
    .catch((cause) => noteSwallowed("tracing.shutdown-detached", cause));
});
