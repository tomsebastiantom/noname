import { ROOT_CONTEXT, SpanKind, SpanStatusCode, trace as otelTrace } from "@opentelemetry/api";
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import { describe, expect, it } from "vitest";
import {
  redactHttpSpanAttributes,
  registerSensitiveValues,
  SpanRedactionProcessor,
  stripQueryFromUrl,
} from "./span-attributes";

describe("HTTP span URL redaction", () => {
  it("strips query strings and fragments from absolute and relative URLs", () => {
    expect(stripQueryFromUrl("https://preview.test/page?token=secret#frag")).toBe(
      "https://preview.test/page",
    );
    expect(stripQueryFromUrl("/api/hello?token=secret")).toBe("/api/hello");
    expect(stripQueryFromUrl("?token=secret")).toBe("");
  });

  it("drops every raw server path attribute, leaving only the matched route template", () => {
    const attributes: Record<string, unknown> = {
      "url.full": "https://preview.test/preview/top-secret-token",
      "url.query": "token=top-secret-token",
      "url.path": "/preview/top-secret-token",
      "http.url": "https://preview.test/preview/top-secret-token",
      "http.target": "/preview/top-secret-token",
      "http.route": "/preview/:token",
    };
    redactHttpSpanAttributes(attributes, SpanKind.SERVER);

    expect(attributes).toEqual({ "http.route": "/preview/:token" });
    expect(JSON.stringify(attributes)).not.toContain("top-secret-token");
  });

  it("still strips query strings from non-server spans", () => {
    const attributes: Record<string, unknown> = {
      "url.full": "https://preview.test/page?token=top-secret-token",
      "url.query": "token=top-secret-token",
      "url.path": "/page",
      "http.url": "https://preview.test/page?token=top-secret-token",
      "http.target": "/page?token=top-secret-token",
    };
    redactHttpSpanAttributes(attributes);

    expect(attributes).toEqual({
      "url.full": "https://preview.test/page",
      "url.path": "/page",
      "http.url": "https://preview.test/page",
      "http.target": "/page",
    });
    expect(JSON.stringify(attributes)).not.toContain("top-secret-token");
  });

  it("sanitizes a finished server span before the exporter sees its attributes or events", () => {
    const exporter = new InMemorySpanExporter();
    const provider = new BasicTracerProvider({
      spanProcessors: [new SpanRedactionProcessor(new SimpleSpanProcessor(exporter))],
    });
    const span = provider.getTracer("test").startSpan("GET /preview/:token", {
      kind: SpanKind.SERVER,
      attributes: {
        "url.full": "https://preview.test/preview/top-secret-token",
        "url.path": "/preview/top-secret-token",
        "http.target": "/preview/top-secret-token",
        "http.route": "/preview/:token",
      },
    });
    registerSensitiveValues(span, ["998877", "secret@example.com"]);
    span.setStatus({ code: SpanStatusCode.ERROR, message: 'failed for "998877"' });
    span.recordException(
      new Error('invalid input syntax for integer: "998877" (secret@example.com)'),
    );
    span.end();

    const [finished] = exporter.getFinishedSpans();
    expect(finished?.attributes).toEqual({ "http.route": "/preview/:token" });
    const serialized = JSON.stringify({
      attributes: finished?.attributes,
      events: finished?.events,
    });
    expect(serialized).not.toContain("top-secret-token");
    expect(serialized).not.toContain("998877");
    expect(serialized).not.toContain("secret@example.com");
    expect(finished?.status.message).not.toContain("998877");
  });

  it("redacts a bind value from a parent span after the child that registered it has ended", () => {
    const exporter = new InMemorySpanExporter();
    const provider = new BasicTracerProvider({
      spanProcessors: [new SpanRedactionProcessor(new SimpleSpanProcessor(exporter))],
    });
    const tracer = provider.getTracer("trace-redaction-test");
    const parent = tracer.startSpan("worker.parent");
    const child = tracer.startSpan("sql.child", {}, otelTrace.setSpan(ROOT_CONTEXT, parent));
    registerSensitiveValues(child, ["998877"]);
    child.recordException(new Error('invalid input syntax for type integer: "998877"'));
    child.end();
    parent.recordException(new Error('child failed: invalid input syntax "998877"'));
    parent.setStatus({ code: SpanStatusCode.ERROR, message: 'failed with "998877"' });
    parent.end();

    const spans = exporter.getFinishedSpans();
    expect(spans).toHaveLength(2);
    const exported = JSON.stringify(
      spans.map((span) => ({
        attributes: span.attributes,
        events: span.events,
        status: span.status,
      })),
    );
    expect(exported).not.toContain("998877");
    expect(spans.find((span) => span.name === "worker.parent")?.status.message).not.toContain(
      "998877",
    );
  });
});
