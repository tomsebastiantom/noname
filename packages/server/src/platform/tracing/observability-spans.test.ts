import { context, propagation, SpanKind, SpanStatusCode, trace } from "@opentelemetry/api";
import { InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { afterEach, describe, expect, it } from "vitest";
import { registerSensitiveValues } from "./span-attributes";
import {
  SpanStoreProcessor,
  combineSpanProcessors,
  readableSpanToObservabilitySpan,
  spanOutcome,
  storedSpanAttributes,
  type ObservabilitySpan,
  type SpanStore,
} from "./observability-spans";
import { buildTracingSdk } from "../../tracing";

function memoryWriter(): SpanStore & { batches: ObservabilitySpan[][] } {
  const batches: ObservabilitySpan[][] = [];
  return {
    batches,
    async write(spans) {
      batches.push(spans);
    },
  };
}

function fakeReadableSpan(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    spanContext: () => ({
      traceId: "a".repeat(32),
      spanId: "b".repeat(16),
      traceFlags: 1,
    }),
    parentSpanContext: undefined,
    name: "GET /hello/:id",
    kind: SpanKind.SERVER,
    startTime: [1_700_000_000, 0],
    duration: [0, 42_000_000],
    status: { code: SpanStatusCode.UNSET },
    attributes: {
      "org.id": "org-1",
      "user.id": "user-7",
      "http.route": "/hello/:id",
      "http.response.status_code": 200,
      "url.full": "https://store.test/hello/abc?token=secret",
      "db.query.text": "SELECT 'secret'",
      "custom.arbitrary": "not allowed",
    },
    resource: { attributes: { "service.name": "noname-server" } },
    ...overrides,
  } as unknown as Parameters<typeof readableSpanToObservabilitySpan>[0];
}

afterEach(() => {
  trace.disable();
  propagation.disable();
  context.disable();
});

describe("stored span sanitizer", () => {
  it("keeps only the closed read-model attribute vocabulary and bounds values", () => {
    const attributes = storedSpanAttributes({
      "org.id": "org-1",
      "http.route": "/hello/:id",
      "url.full": "https://store.test/a?token=secret",
      "url.path": "/a",
      "http.url": "/a?token=secret",
      body: '{"password":"x"}',
      cookie: "session=secret",
      "exception.message": "token=secret",
      custom: "x",
      "db.query.text": "SELECT 1",
    });
    expect(attributes).toEqual({
      "org.id": "org-1",
      "http.route": "/hello/:id",
    });
  });
});

describe("readable server span conversion", () => {
  it("maps trusted identity, route, status/outcome and a server-stamped TTL", () => {
    const record = readableSpanToObservabilitySpan(fakeReadableSpan(), {
      nowMs: 1_700_000_100_000,
      release: "v2026.12.30-1",
      environment: "production",
    });
    expect(record).not.toBeNull();
    expect(record?.orgId).toBe("org-1");
    expect(record?.userId).toBe("user-7");
    expect(record?.route).toBe("/hello/:id");
    expect(record?.service).toBe("noname-server");
    expect(record?.kind).toBe("server");
    expect(record?.name).toBe("GET /hello/:id");
    expect(record?.status).toBe("ok");
    expect(record?.outcome).toBe("ok");
    expect(record?.release).toBe("v2026.12.30-1");
    expect(record?.environment).toBe("production");
    expect(record?.attributes).toEqual({
      "org.id": "org-1",
      "user.id": "user-7",
      "http.route": "/hello/:id",
      "http.response.status_code": "200",
    });
    expect(record?.expiresAtMs).toBe(1_700_000_100_000 + 30 * 24 * 60 * 60 * 1000);
  });

  it("derives rejected for a 4xx and error for a 5xx/ERROR span", () => {
    expect(spanOutcome("ok", { "http.response.status_code": "404" })).toBe("rejected");
    expect(spanOutcome("ok", { "http.response.status_code": "503" })).toBe("error");
    expect(spanOutcome("error", { "http.response.status_code": "400" })).toBe("error");
    expect(spanOutcome("ok", {})).toBe("ok");
  });

  it("skips a non-recording/ID-less span so no anonymous row is stored", () => {
    const record = readableSpanToObservabilitySpan(
      fakeReadableSpan({
        spanContext: () => ({ traceId: "0".repeat(32), spanId: "0".repeat(16) }),
      }),
      { nowMs: 1, release: "dev", environment: "development" },
    );
    expect(record).toBeNull();
  });
});

describe("SpanStoreProcessor", () => {
  it("batches finished spans and flushes them to the injected writer", async () => {
    const writer = memoryWriter();
    const processor = new SpanStoreProcessor({
      writer,
      now: () => 1_700_000_000_000,
      batchSize: 2,
    });
    processor.onEnd(fakeReadableSpan());
    expect(writer.batches).toHaveLength(0);
    processor.onEnd(
      fakeReadableSpan({
        spanContext: () => ({ traceId: "c".repeat(32), spanId: "d".repeat(16), traceFlags: 1 }),
      }),
    );
    await processor.forceFlush();
    expect(writer.batches).toHaveLength(1);
    expect(writer.batches[0]).toHaveLength(2);
  });

  it("records a writer failure instead of throwing out of onEnd", async () => {
    const errors: unknown[] = [];
    const processor = new SpanStoreProcessor({
      writer: {
        async write() {
          throw new Error("clickhouse down");
        },
      },
      onError: (cause) => errors.push(cause),
      batchSize: 1,
    });
    expect(() => processor.onEnd(fakeReadableSpan())).not.toThrow();
    await processor.forceFlush();
    expect(errors).toHaveLength(1);
  });

  it("a failing processor does not stop its sibling (exporter path stays healthy)", async () => {
    const seen: string[] = [];
    const composite = combineSpanProcessors([
      {
        onStart() {},
        onEnd() {
          throw new Error("boom");
        },
        forceFlush: async () => undefined,
        shutdown: async () => undefined,
      },
      {
        onStart() {},
        onEnd() {
          seen.push("sibling");
        },
        forceFlush: async () => undefined,
        shutdown: async () => undefined,
      },
    ]);
    expect(() => composite.onEnd(fakeReadableSpan() as never)).not.toThrow();
    expect(seen).toEqual(["sibling"]);
  });
});

describe("server OTel finish path stores redacted spans", () => {
  it("runs redaction before the store and keeps the optional exporter", async () => {
    const exporter = new InMemorySpanExporter();
    const exportProcessor = new SimpleSpanProcessor(exporter);
    const writer = memoryWriter();
    const sdk = buildTracingSdk({
      spanProcessor: exportProcessor,
      spanWriter: writer,
      // Test-controlled release stamp: buildTracingSdk defaults to the shared process convention.
    });
    sdk.start();
    const span = trace.getTracer("test").startSpan("GET /boom", {
      kind: SpanKind.SERVER,
      attributes: {
        "org.id": "org-1",
        "http.route": "/boom",
        "http.response.status_code": 500,
        "error.type": "Error",
        "url.full": "https://store.test/boom?token=top-secret",
      },
    });
    registerSensitiveValues(span, ["top-secret"]);
    span.setAttribute("error.type", "token=top-secret");
    span.setStatus({ code: SpanStatusCode.ERROR });
    span.end();
    // SimpleSpanProcessor defers export until the resource's async attributes resolve.
    await exportProcessor.forceFlush();
    // Both sinks saw the span; the store saw the redacted attributes only.
    expect(exporter.getFinishedSpans()).toHaveLength(1);
    // shutdown() also shuts the in-memory exporter down (it drops its spans), but flushes the store.
    await sdk.shutdown();
    const stored = writer.batches.flat();
    expect(stored).toHaveLength(1);
    expect(stored[0]?.outcome).toBe("error");
    expect(stored[0]?.attributes["error.type"]).not.toContain("top-secret");
    expect(stored[0]?.attributes["url.full"]).toBeUndefined();
    expect(stored[0]?.release).toBe("dev");
    expect(stored[0]?.environment).toBe("test"); // bun test sets NODE_ENV=test
  });
});
