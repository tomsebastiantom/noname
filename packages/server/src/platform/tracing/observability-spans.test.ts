import {
  context,
  propagation,
  ROOT_CONTEXT,
  SpanKind,
  SpanStatusCode,
  trace,
} from "@opentelemetry/api";
import { InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { Hono } from "hono";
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
import { runTracedJob } from "../../kernel/runtime/bullmq-workers";
import { httpTracingMiddleware } from "../../kernel/http/http-tracing";
import { requestIdMiddleware } from "../../kernel/http/request-id";
import { orgMiddleware } from "../org";
import { tracePostgresClient } from "./sql";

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

  it("skips a span still without an org (health/ready probe or pre-auth request)", () => {
    const record = readableSpanToObservabilitySpan(
      fakeReadableSpan({
        name: "GET /health",
        attributes: { "http.route": "/health", "http.response.status_code": 200 },
      }),
      { nowMs: 1, release: "dev", environment: "development" },
    );
    expect(record).toBeNull();
  });

  it("bounds stored names and strips query/fragment and URL-looking names", () => {
    const withQuery = readableSpanToObservabilitySpan(
      fakeReadableSpan({ name: "GET /secret?token=top-secret#fragment" }),
      { nowMs: 1, release: "dev", environment: "development" },
    );
    expect(withQuery?.name).toBe("GET /secret");
    expect(JSON.stringify(withQuery)).not.toContain("top-secret");
    const urlNamed = readableSpanToObservabilitySpan(
      fakeReadableSpan({ name: "https://store.test/path?token=top-secret" }),
      { nowMs: 1, release: "dev", environment: "development" },
    );
    expect(urlNamed?.name).toBe("server");
    const long = readableSpanToObservabilitySpan(fakeReadableSpan({ name: "x".repeat(400) }), {
      nowMs: 1,
      release: "dev",
      environment: "development",
    });
    expect(long?.name.length).toBeLessThanOrEqual(128);
  });
});

describe("SpanStoreProcessor", () => {
  function spanWithId(index: number) {
    return fakeReadableSpan({
      spanContext: () => ({
        traceId: "a".repeat(32),
        spanId: index.toString(16).padStart(16, "0"),
        traceFlags: 1,
      }),
    });
  }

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

  it("drains the buffer in batchSize slices instead of one unbounded insert", async () => {
    const writer = memoryWriter();
    const processor = new SpanStoreProcessor({ writer, batchSize: 2, maxBufferSize: 10 });
    for (let index = 1; index <= 5; index += 1) processor.onEnd(spanWithId(index));
    await processor.forceFlush();
    expect(writer.batches.map((batch) => batch.length)).toEqual([2, 2, 1]);
    expect(writer.batches.flat()).toHaveLength(5);
  });

  it("caps the buffer, drops the oldest spans and records the loss", async () => {
    const writer = memoryWriter();
    const processor = new SpanStoreProcessor({ writer, batchSize: 100, maxBufferSize: 3 });
    for (let index = 1; index <= 5; index += 1) processor.onEnd(spanWithId(index));
    await processor.forceFlush();
    expect(processor.droppedCount).toBe(2);
    expect(writer.batches.flat()).toHaveLength(3);
  });

  it("flushes and closes the writer on shutdown", async () => {
    let closes = 0;
    const batches: ObservabilitySpan[][] = [];
    const writer: SpanStore = {
      async write(spans) {
        batches.push(spans);
      },
      async close() {
        closes += 1;
      },
    };
    const processor = new SpanStoreProcessor({ writer, now: () => 1_700_000_000_000 });
    processor.onEnd(fakeReadableSpan());
    await processor.shutdown();
    expect(batches.flat()).toHaveLength(1);
    expect(closes).toBe(1);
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

describe("trace-level identity propagation", () => {
  const SESSION_ID = "0f8fad5b-d9cb-469f-a165-70867728950e";

  function httpApp(): Hono {
    const app = new Hono();
    app.use("*", requestIdMiddleware);
    app.use("*", orgMiddleware);
    app.use("*", httpTracingMiddleware);
    return app;
  }

  it("stores the HTTP root and its SQL child with the same trusted org/user/session/request", async () => {
    const exportProcessor = new SimpleSpanProcessor(new InMemorySpanExporter());
    const writer = memoryWriter();
    const sdk = buildTracingSdk({ spanProcessor: exportProcessor, spanWriter: writer });
    sdk.start();
    const app = httpApp();
    app.get("/api/sql", async (c) => {
      const db = { unsafe: async () => [{ id: 1 }] };
      // Pass the tracer explicitly: this test module loads sql.ts before the SDK starts, whereas
      // production preloads tracing first. The child span shape is identical.
      const traced = tracePostgresClient(db, trace.getTracer("test-sql"));
      await traced.unsafe("select 1");
      return c.text("ok");
    });

    const response = await app.request("http://localhost/api/sql", {
      headers: {
        "x-org-id": "org-1",
        "x-user-id": "user-7",
        "x-request-id": "req-12345678",
        "x-session-id": SESSION_ID,
      },
    });
    expect(response.status).toBe(200);
    await exportProcessor.forceFlush();
    await sdk.shutdown();

    const stored = writer.batches.flat();
    const root = stored.find((span) => span.kind === "server");
    const sql = stored.find((span) => span.name.startsWith("SQL"));
    expect(root).toBeDefined();
    expect(sql).toBeDefined();
    for (const span of [root, sql]) {
      expect(span?.orgId).toBe("org-1");
      expect(span?.userId).toBe("user-7");
      expect(span?.sessionId).toBe(SESSION_ID);
      expect(span?.requestId).toBe("req-12345678");
      expect(span?.attributes["org.id"]).toBe("org-1");
      expect(span?.attributes["session.id"]).toBe(SESSION_ID);
    }
  });

  it("stores a worker root and its child step with the same org/user/session", async () => {
    const exportProcessor = new SimpleSpanProcessor(new InMemorySpanExporter());
    const writer = memoryWriter();
    const sdk = buildTracingSdk({ spanProcessor: exportProcessor, spanWriter: writer });
    sdk.start();
    const job = {
      id: "job-1",
      name: "test-job",
      attemptsMade: 0,
      data: { orgId: "org-w", userId: "user-9", sessionId: SESSION_ID },
      opts: { attempts: 1 },
    };
    await runTracedJob(
      "test-queue",
      job as never,
      async () => {
        trace.getTracer("worker-test").startSpan("worker.step").end();
        return "done";
      },
      undefined,
      null,
    );
    await exportProcessor.forceFlush();
    await sdk.shutdown();

    const stored = writer.batches.flat();
    const root = stored.find((span) => span.name === "bullmq.process test-queue");
    const child = stored.find((span) => span.name === "worker.step");
    expect(root).toBeDefined();
    expect(child).toBeDefined();
    for (const span of [root, child]) {
      expect(span?.orgId).toBe("org-w");
      expect(span?.userId).toBe("user-9");
      expect(span?.sessionId).toBe(SESSION_ID);
    }
  });

  it("stores no row for a probe/pre-auth span that still has no trusted org", async () => {
    const exportProcessor = new SimpleSpanProcessor(new InMemorySpanExporter());
    const writer = memoryWriter();
    const sdk = buildTracingSdk({ spanProcessor: exportProcessor, spanWriter: writer });
    sdk.start();
    const app = httpApp();
    app.get("/health", (c) => c.text("ok"));
    await app.request("http://localhost/health");
    trace.getTracer("probe").startSpan("probe").end();
    await exportProcessor.forceFlush();
    await sdk.shutdown();
    expect(writer.batches.flat()).toHaveLength(0);
  });

  it("drops later spans when a different org claims the same client-supplied trace id", async () => {
    const exportProcessor = new SimpleSpanProcessor(new InMemorySpanExporter());
    const writer = memoryWriter();
    const sdk = buildTracingSdk({ spanProcessor: exportProcessor, spanWriter: writer });
    sdk.start();
    const traceId = "a".repeat(32);
    const parent = trace.setSpanContext(ROOT_CONTEXT, {
      traceId,
      spanId: "1".repeat(16),
      traceFlags: 1,
      isRemote: true,
    });
    const tracer = trace.getTracer("conflict-test");
    const rootA = tracer.startSpan(
      "rootA",
      {
        kind: SpanKind.SERVER,
        attributes: { "org.id": "org-A", "user.id": "user-A", "session.id": SESSION_ID },
      },
      parent,
    );
    const childA = tracer.startSpan("childA", {}, trace.setSpan(parent, rootA));
    childA.end();

    // A second tenant reuses the same trace id (e.g. a forged traceparent). Its root and child, and
    // every later span of this trace, are dropped; the first identity is never overwritten.
    const rootB = tracer.startSpan(
      "rootB",
      {
        kind: SpanKind.SERVER,
        attributes: { "org.id": "org-B", "user.id": "user-B", "session.id": SESSION_ID },
      },
      parent,
    );
    const childB = tracer.startSpan("childB", {}, trace.setSpan(parent, rootB));
    childB.end();
    rootB.end();
    rootA.end();
    await exportProcessor.forceFlush();
    await sdk.shutdown();

    const stored = writer.batches.flat();
    expect(stored.map((span) => span.name)).toEqual(["childA"]);
    expect(stored.every((span) => span.orgId === "org-A")).toBe(true);
    expect(stored.some((span) => span.orgId === "org-B")).toBe(false);
    expect(stored.some((span) => span.name === "rootB" || span.name === "childB")).toBe(false);
  });

  it("drops later spans when the same org's trace is claimed with a different user", async () => {
    const exportProcessor = new SimpleSpanProcessor(new InMemorySpanExporter());
    const writer = memoryWriter();
    const sdk = buildTracingSdk({ spanProcessor: exportProcessor, spanWriter: writer });
    sdk.start();
    const parent = trace.setSpanContext(ROOT_CONTEXT, {
      traceId: "b".repeat(32),
      spanId: "2".repeat(16),
      traceFlags: 1,
      isRemote: true,
    });
    const tracer = trace.getTracer("conflict-test");
    const rootA = tracer.startSpan(
      "userRootA",
      { kind: SpanKind.SERVER, attributes: { "org.id": "org-A", "user.id": "user-A" } },
      parent,
    );
    const childA = tracer.startSpan("userChildA", {}, trace.setSpan(parent, rootA));
    childA.end();
    const rootB = tracer.startSpan(
      "userRootB",
      { kind: SpanKind.SERVER, attributes: { "org.id": "org-A", "user.id": "user-B" } },
      parent,
    );
    const childB = tracer.startSpan("userChildB", {}, trace.setSpan(parent, rootB));
    childB.end();
    rootB.end();
    rootA.end();
    await exportProcessor.forceFlush();
    await sdk.shutdown();

    const stored = writer.batches.flat();
    expect(stored.map((span) => span.name)).toEqual(["userChildA"]);
    expect(stored.every((span) => span.userId === "user-A")).toBe(true);
    expect(stored.some((span) => span.userId === "user-B")).toBe(false);
  });
});
