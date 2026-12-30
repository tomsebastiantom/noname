import {
  InMemorySpanExporter,
  BasicTracerProvider,
  SimpleSpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import { describe, expect, it } from "vitest";
import {
  HttpAttributeSanitizingSpanProcessor,
  redactHttpSpanAttributes,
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

  it("removes url.query and every token from the attribute bag", () => {
    const attributes: Record<string, unknown> = {
      "url.full": "https://preview.test/page?token=top-secret-token",
      "url.query": "token=top-secret-token",
      "url.path": "/page",
      "http.url": "https://preview.test/page?token=top-secret-token",
      "http.target": "/page?token=top-secret-token",
      "http.route": "/page",
    };
    redactHttpSpanAttributes(attributes);

    expect(attributes).toEqual({
      "url.full": "https://preview.test/page",
      "url.path": "/page",
      "http.url": "https://preview.test/page",
      "http.target": "/page",
      "http.route": "/page",
    });
    expect(JSON.stringify(attributes)).not.toContain("top-secret-token");
  });

  it("sanitizes the attributes of a finished span before the exporter sees them", () => {
    const exporter = new InMemorySpanExporter();
    const provider = new BasicTracerProvider({
      spanProcessors: [new HttpAttributeSanitizingSpanProcessor(new SimpleSpanProcessor(exporter))],
    });
    const span = provider.getTracer("test").startSpan("GET /page", {
      attributes: {
        "url.full": "https://preview.test/page?token=top-secret-token",
        "url.query": "token=top-secret-token",
        "http.target": "/page?token=top-secret-token",
      },
    });
    span.end();

    const [finished] = exporter.getFinishedSpans();
    expect(finished?.attributes["url.query"]).toBeUndefined();
    expect(finished?.attributes["url.full"]).toBe("https://preview.test/page");
    expect(finished?.attributes["http.target"]).toBe("/page");
    expect(JSON.stringify(finished?.attributes)).not.toContain("top-secret-token");
  });
});
