// The determinism regression for the old module-load hook lives in http-tracing-preloaded.test.ts:
// there every HTTP module is loaded before the SDK starts, so the old HttpInstrumentation never
// attaches. This file keeps the production-like dynamic-import order.
import { context, propagation, SpanKind, SpanStatusCode, trace } from "@opentelemetry/api";
import { InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildTracingSdk } from "./tracing";

/**
 * The real Bun/Hono path with the exact production SDK configuration. These cases fail on the parent:
 * the bulk auto-instrumentation produced zero or two server spans and ignored the incoming trace, the
 * old org middleware never named the route, and raw URL query attributes were exported.
 */
describe("HTTP server spans", () => {
  let sdk: ReturnType<typeof buildTracingSdk>;
  let exporter: InMemorySpanExporter;
  let processor: SimpleSpanProcessor;
  let server: {
    close(): void;
    once(event: string, listener: () => void): void;
    address(): unknown;
  };
  let port = 0;
  let lastActive: { traceId: string; spanId: string } | undefined;

  async function request(path: string, headers: Record<string, string> = {}): Promise<Response> {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, { headers });
    await response.text();
    // The SDK resource resolves async attributes (host id) before SimpleSpanProcessor exports;
    // await the real completion signal instead of sleeping.
    await processor.forceFlush();
    return response;
  }

  function serverSpans() {
    return exporter.getFinishedSpans().filter((span) => span.kind === SpanKind.SERVER);
  }

  beforeAll(async () => {
    exporter = new InMemorySpanExporter();
    processor = new SimpleSpanProcessor(exporter);
    sdk = buildTracingSdk({ spanProcessor: processor });
    sdk.start();

    // Dynamic after the SDK starts, exactly like tracing-preload -> index.
    const [
      { Hono },
      { serve },
      { handleDomainError },
      { NotFoundError, ServiceUnavailableError },
      { httpTracingMiddleware, recordHttpError },
      { requestIdMiddleware },
      { ORG_ID_KEY, USER_ID_KEY },
      { tracePostgresClient },
    ] = await Promise.all([
      import("hono"),
      import("@hono/node-server"),
      import("./kernel/errors/error-handler"),
      import("./kernel/errors/domain-error"),
      import("./kernel/http/http-tracing"),
      import("./kernel/http/request-id"),
      import("./platform/org"),
      import("./platform/tracing/sql"),
    ]);
    const app = new Hono();
    app.use("*", requestIdMiddleware);
    app.use("*", async (c, next) => {
      const org = c.req.header("x-test-org");
      if (org) c.set(ORG_ID_KEY, org);
      const user = c.req.header("x-test-user");
      if (user) c.set(USER_ID_KEY, user);
      await next();
    });
    app.use("*", httpTracingMiddleware);
    app.get("/hello/:id", (c) => {
      const active = trace.getActiveSpan()?.spanContext();
      lastActive = active && { traceId: active.traceId, spanId: active.spanId };
      return c.text("ok");
    });
    app.get("/secret/:id", (c) => c.text("ok"));
    app.get("/preview/:token", (c) => c.text("ok"));
    app.get("/missing", () => {
      throw new NotFoundError("thing", "id-1");
    });
    app.get("/unavailable", () => {
      throw new ServiceUnavailableError("downstream down");
    });
    app.get("/boom", () => {
      throw new Error("kaboom");
    });
    app.get("/db-fail", async () => {
      const db = {
        unsafe: (_query: string, _params?: unknown[]): unknown =>
          Promise.reject(new Error('invalid input syntax for type integer: "998877"')),
      };
      const traced = tracePostgresClient(db);
      await traced.unsafe("select $1::int", ["998877"]);
    });
    app.onError((error, c) => {
      recordHttpError(error);
      return handleDomainError(error, c) ?? c.json({ error: "Internal server error" }, 500);
    });

    server = serve({ fetch: app.fetch, port: 0 }) as unknown as typeof server;
    await new Promise<void>((resolve) => server.once("listening", () => resolve()));
    const address = server.address() as { port: number };
    port = address.port;
  }, 30_000);

  afterAll(async () => {
    server?.close();
    await sdk?.shutdown();
    trace.disable();
    propagation.disable();
    context.disable();
  });

  beforeEach(() => {
    exporter.reset();
    lastActive = undefined;
  });

  it("creates exactly one server span and honors the incoming W3C trace context", async () => {
    const traceId = "0123456789abcdef0123456789abcdef";
    const parentSpanId = "0123456789abcdef";
    await request("/hello/abc", {
      traceparent: `00-${traceId}-${parentSpanId}-01`,
    });

    const spans = serverSpans();
    expect(spans).toHaveLength(1);
    expect(spans[0]?.spanContext().traceId).toBe(traceId);
    expect(spans[0]?.spanContext().spanId).not.toBe(parentSpanId);
    expect(lastActive?.traceId).toBe(traceId);
    expect(lastActive?.spanId).toBe(spans[0]?.spanContext().spanId);
    expect(
      (spans[0] as unknown as { parentSpanContext?: { spanId?: string } }).parentSpanContext
        ?.spanId,
    ).toBe(parentSpanId);
  });

  it("names the span with the matched route template and records verified identity and request id", async () => {
    const response = await request("/hello/abc", {
      "x-test-org": "org-1",
      "x-test-user": "user-7",
      "x-request-id": "req-12345678",
      "x-session-id": "0f8fad5b-d9cb-469f-a165-70867728950e",
    });
    const span = serverSpans()[0];
    expect(span?.name).toBe("GET /hello/:id");
    expect(span?.attributes["http.route"]).toBe("/hello/:id");
    expect(span?.attributes["org.id"]).toBe("org-1");
    expect(span?.attributes["user.id"]).toBe("user-7");
    expect(span?.attributes["request.id"]).toBe("req-12345678");
    expect(span?.attributes["session.id"]).toBe("0f8fad5b-d9cb-469f-a165-70867728950e");
    expect(response.headers.get("x-request-id")).toBe("req-12345678");
  });

  it("removes query tokens from every exported URL attribute", async () => {
    await request("/secret/abc?token=top-secret-token&view=full");
    const span = serverSpans()[0];
    expect(span).toBeDefined();
    expect(JSON.stringify(span?.attributes)).not.toContain("top-secret-token");
    expect(span?.attributes["url.query"]).toBeUndefined();
    expect(span?.attributes["http.route"]).toBe("/secret/:id");
    if (typeof span?.attributes["url.full"] === "string") {
      expect(span.attributes["url.full"]).not.toContain("?");
    }
    if (typeof span?.attributes["http.url"] === "string") {
      expect(span.attributes["http.url"]).not.toContain("?");
    }
    if (typeof span?.attributes["http.target"] === "string") {
      expect(span.attributes["http.target"]).toBe("/secret/abc");
    }
  });

  it("never exports a capability token in a path, only the matched route template", async () => {
    await request("/preview/path-token-secret");
    const span = serverSpans()[0];
    expect(span).toBeDefined();
    expect(span?.attributes["http.route"]).toBe("/preview/:token");
    for (const key of ["url.full", "url.path", "http.url", "http.target", "url.query"]) {
      expect(span?.attributes[key]).toBeUndefined();
    }
    const exported = JSON.stringify({
      name: span?.name,
      attributes: span?.attributes,
      events: span?.events,
    });
    expect(exported).not.toContain("path-token-secret");
  });

  it("classifies a thrown domain 4xx as a non-error span carrying its domain code", async () => {
    await request("/missing");
    const span = serverSpans()[0];
    expect(span?.attributes["error.type"]).toBe("NOT_FOUND");
    expect(span?.status.code).toBe(SpanStatusCode.UNSET);
    expect(
      span?.attributes["http.response.status_code"] ?? span?.attributes["http.status_code"],
    ).toBe(404);
  });

  it("marks a 5xx domain error as an ERROR span", async () => {
    await request("/unavailable");
    const span = serverSpans()[0];
    expect(span?.attributes["error.type"]).toBe("SERVICE_UNAVAILABLE");
    expect(span?.status.code).toBe(SpanStatusCode.ERROR);
  });

  it("marks an unhandled exception as an ERROR span with an exception event", async () => {
    await request("/boom");
    const span = serverSpans()[0];
    expect(span?.status.code).toBe(SpanStatusCode.ERROR);
    expect(span?.attributes["error.type"]).toBe("Error");
    expect(span?.events.some((event) => event.name === "exception")).toBe(true);
  });

  it("redacts a failing DB child's bind value from the HTTP parent span", async () => {
    await request("/db-fail");
    const spans = exporter.getFinishedSpans();
    expect(spans.some((span) => span.kind === SpanKind.SERVER)).toBe(true);
    expect(spans.some((span) => span.name === "SQL SELECT")).toBe(true);
    const exported = JSON.stringify(
      spans.map((span) => ({
        name: span.name,
        attributes: span.attributes,
        events: span.events,
        status: span.status,
      })),
    );
    expect(exported).not.toContain("998877");
  });

  it("ignores a non-UUID session header instead of storing arbitrary text", async () => {
    await request("/hello/abc", { "x-session-id": "not-a-uuid token=secret-text" });
    const span = serverSpans()[0];
    expect(span).toBeDefined();
    expect(span?.attributes["session.id"]).toBeUndefined();
    expect(JSON.stringify(span?.attributes)).not.toContain("secret-text");
  });
});
