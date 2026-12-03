import { trace } from "@opentelemetry/api";
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createRequestContext } from "./request-context";
import { endRequestSpan, startRequestSpan } from "./tracing";

/**
 * WRK-10: the edge emitted one log line per request and **no span**, so a request could be followed in logs but never joined to the trace that crossed the API. These
 * tests register a real provider with an in-memory exporter — the shape a Worker host supplies — and assert what the edge actually records.
 */
const exporter = new InMemorySpanExporter();
const provider = new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });

beforeAll(() => {
  trace.setGlobalTracerProvider(provider);
});

afterAll(async () => {
  await provider.shutdown();
});

describe("edge request spans", () => {
  it("records one server span carrying the same fields the log line has", () => {
    exporter.reset();
    const context = createRequestContext("GET", "/products/demo-sneakers", {
      siteId: "yogastore",
      orgSource: "host",
      lane: "assertion",
      requestId: "req-1",
    });

    const span = startRequestSpan(context);
    endRequestSpan(span, 200, 12);

    const [recorded] = exporter.getFinishedSpans();
    expect(recorded?.name).toBe("edge.request");
    expect(recorded?.kind).toBe(1); // SERVER
    expect(recorded?.attributes).toMatchObject({
      "http.request.method": "GET",
      "url.path": "/products/demo-sneakers",
      "edge.request_id": "req-1",
      "edge.site_id": "yogastore",
      "edge.org_source": "host",
      "edge.identity_lane": "assertion",
      "http.response.status_code": 200,
      "edge.duration_ms": 12,
    });
  });

  it("marks a 5xx response as an error span, so a failing edge is visible in the trace", () => {
    exporter.reset();
    const span = startRequestSpan(createRequestContext("GET", "/health"));
    endRequestSpan(span, 503, 3);

    const [recorded] = exporter.getFinishedSpans();
    expect(recorded?.status.code).toBe(2); // ERROR
    expect(recorded?.status.message).toContain("503");
  });

  it("joins the caller's trace when a valid traceparent arrived, instead of starting a second trace", () => {
    exporter.reset();
    const callerTraceId = "4bf92f3577b34da6a3ce929d0e0e4736";
    const context = createRequestContext("GET", "/", {
      traceparent: `00-${callerTraceId}-00f067aa0ba902b7-01`,
    });

    const span = startRequestSpan(context);
    endRequestSpan(span, 200, 1);

    const [recorded] = exporter.getFinishedSpans();
    expect(recorded?.spanContext().traceId).toBe(callerTraceId);
  });
});
