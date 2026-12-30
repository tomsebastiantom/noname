import { context, propagation, SpanKind, SpanStatusCode, trace } from "@opentelemetry/api";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { httpTracingMiddleware } from "./kernel/http/http-tracing";
import { buildTracingSdk } from "./tracing";

/**
 * Load-order independence of HTTP server-span capture.
 *
 * The old `HttpInstrumentation` created its server span by patching `node:http` through a
 * require/import load hook. Under Bun, if the builtin was already loaded before the SDK enabled the
 * instrumentation — a reused `--parallel` worker, a static import above, another preload — that hook
 * never runs and the exporter receives zero server spans. That is the mechanism behind the
 * http-tracing full-suite flake.
 *
 * Every HTTP module here is loaded *before* the SDK starts, in one file, so there is no later
 * require that could accidentally re-enter the hook. On the parent this file fails deterministically
 * (zero SERVER spans); the request-boundary span makes it pass regardless of module order.
 */
describe("HTTP server spans with a preloaded node:http", () => {
  let sdk: ReturnType<typeof buildTracingSdk>;
  let exporter: InMemorySpanExporter;
  let processor: SimpleSpanProcessor;
  let server: {
    close(): void;
    once(event: string, listener: () => void): void;
    address(): unknown;
  };
  let port = 0;

  async function request(path: string, headers: Record<string, string> = {}): Promise<Response> {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, { headers });
    await response.text();
    // Resource async attributes resolve before export; await the processor's completion signal.
    await processor.forceFlush();
    return response;
  }

  beforeAll(async () => {
    exporter = new InMemorySpanExporter();
    processor = new SimpleSpanProcessor(exporter);
    sdk = buildTracingSdk({ spanProcessor: processor });
    sdk.start();

    const app = new Hono();
    app.use("*", httpTracingMiddleware);
    app.get("/hello/:id", (c) => c.text("ok"));
    server = serve({ fetch: app.fetch, port: 0 }) as unknown as typeof server;
    await new Promise<void>((resolve) => server.once("listening", () => resolve()));
    port = (server.address() as { port: number }).port;
  });

  afterAll(async () => {
    server?.close();
    await sdk?.shutdown();
    // Release the global provider/propagator/context manager like http-tracing.test so another test
    // file in the same worker never inherits this SDK's globals.
    trace.disable();
    propagation.disable();
    context.disable();
  });

  beforeEach(() => {
    exporter.reset();
  });

  it("creates a SERVER span even though node:http was loaded before instrumentation", async () => {
    await request("/hello/abc");

    const spans = exporter.getFinishedSpans().filter((span) => span.kind === SpanKind.SERVER);
    expect(spans).toHaveLength(1);
    expect(spans[0]?.name).toBe("GET /hello/:id");
    expect(spans[0]?.attributes["http.route"]).toBe("/hello/:id");
    expect(spans[0]?.attributes["http.response.status_code"]).toBe(200);
    expect(spans[0]?.status.code).toBe(SpanStatusCode.UNSET);
  });

  it("honors the caller's W3C trace context from the preloaded path", async () => {
    const traceId = "0123456789abcdef0123456789abcdef";
    const parentSpanId = "0123456789abcdef";
    await request("/hello/abc", {
      traceparent: `00-${traceId}-${parentSpanId}-01`,
    });

    const span = exporter.getFinishedSpans().find((entry) => entry.kind === SpanKind.SERVER);
    expect(span?.spanContext().traceId).toBe(traceId);
    expect(
      (span as unknown as { parentSpanContext?: { spanId?: string } }).parentSpanContext?.spanId,
    ).toBe(parentSpanId);
  });
});
