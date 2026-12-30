import type { Context } from "@opentelemetry/api";
import type { ReadableSpan, Span, SpanProcessor } from "@opentelemetry/sdk-trace-base";

/**
 * HTTP query strings carry credentials in this product (preview tokens, OAuth codes, signed links), so
 * instrumentation's raw `url.query`/`http.target` values must never leave the process. The HTTP
 * instrumentation records these attributes before any route code runs; this processor is the one place
 * that owns their redaction, applied to every finished span regardless of which instrumentation made it.
 */
const URL_ATTRIBUTES = ["url.full", "http.url"] as const;
const PATH_ATTRIBUTES = ["http.target"] as const;

/** Keep scheme/host/path, never the query or fragment. Relative targets keep only their path. */
export function stripQueryFromUrl(value: string): string {
  if (value.startsWith("/") || value.startsWith("?")) {
    const cut = value.search(/[?#]/);
    return cut === -1 ? value : value.slice(0, cut);
  }
  try {
    const parsed = new URL(value);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    const cut = value.search(/[?#]/);
    return cut === -1 ? value : value.slice(0, cut);
  }
}

/** Mutates the span's attribute bag in place. Exported so the exact policy is unit-testable. */
export function redactHttpSpanAttributes(attributes: Record<string, unknown>): void {
  delete attributes["url.query"];
  for (const key of URL_ATTRIBUTES) {
    const value = attributes[key];
    if (typeof value === "string") {
      attributes[key] = stripQueryFromUrl(value);
    }
  }
  for (const key of PATH_ATTRIBUTES) {
    const value = attributes[key];
    if (typeof value === "string") {
      attributes[key] = stripQueryFromUrl(value) || "/";
    }
  }
}

/**
 * Wraps the real span processor so redaction happens on the finished span, before the batch queue or
 * exporter sees it. The OTel SDK's finished-span attribute bag is mutable; the wrapper does not add a
 * second span pipeline.
 */
export class HttpAttributeSanitizingSpanProcessor implements SpanProcessor {
  constructor(private readonly inner: SpanProcessor) {}

  onStart(span: Span, parentContext: Context): void {
    this.inner.onStart(span, parentContext);
  }

  onEnd(span: ReadableSpan): void {
    redactHttpSpanAttributes(span.attributes as Record<string, unknown>);
    this.inner.onEnd(span);
  }

  shutdown(): Promise<void> {
    return this.inner.shutdown();
  }

  forceFlush(): Promise<void> {
    return this.inner.forceFlush();
  }
}
