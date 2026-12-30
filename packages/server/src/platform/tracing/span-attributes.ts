import { SpanKind, type Context } from "@opentelemetry/api";
import type { ReadableSpan, Span, SpanProcessor } from "@opentelemetry/sdk-trace-base";

/**
 * Span data must not leak capability tokens or bind values. Preview/report/notification routes put
 * tokens in path segments as well as query strings, so server spans keep only the matched
 * `http.route` template (set by kernel/http/http-tracing) and drop every raw URL/path attribute.
 * Query strings are stripped on non-server spans too. SQL/ClickHouse callers register the exact
 * sensitive values from their bind/query inputs, and the processor scrubs them from attributes,
 * exception events and status messages before the exporter sees the span.
 */
const RAW_SERVER_PATH_ATTRIBUTES = [
  "url.full",
  "url.path",
  "url.query",
  "http.url",
  "http.target",
] as const;
const URL_ATTRIBUTES = ["url.full", "http.url"] as const;
const PATH_ATTRIBUTES = ["http.target"] as const;
const sensitiveValues = new WeakMap<object, readonly string[]>();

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
export function redactHttpSpanAttributes(
  attributes: Record<string, unknown>,
  kind?: SpanKind,
): void {
  delete attributes["url.query"];
  const route = attributes["http.route"];
  if (kind === SpanKind.SERVER || typeof route === "string") {
    for (const key of RAW_SERVER_PATH_ATTRIBUTES) delete attributes[key];
    return;
  }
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

/** Collects scalar/structured bind or literal values for redaction. Booleans are not secrets. */
export function collectSensitiveValues(value: unknown, into: Set<string>): void {
  if (value === null || value === undefined) return;
  if (typeof value === "string") {
    if (value.length > 0) into.add(value);
    return;
  }
  if (typeof value === "number" || typeof value === "bigint") {
    into.add(String(value));
    return;
  }
  if (value instanceof Date) {
    into.add(value.toISOString());
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectSensitiveValues(item, into);
    return;
  }
  if (typeof value === "object") {
    for (const item of Object.values(value as Record<string, unknown>)) {
      collectSensitiveValues(item, into);
    }
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Replace exact known values; very short values only at token boundaries to avoid mangling text. */
export function redactSensitiveText(text: string, secrets: readonly string[]): string {
  let result = text;
  for (const secret of secrets) {
    if (secret.length === 0) continue;
    if (secret.length >= 3) {
      result = result.split(secret).join("[REDACTED]");
    } else {
      result = result.replace(
        new RegExp(`(?<![A-Za-z0-9_])${escapeRegExp(secret)}(?![A-Za-z0-9_])`, "g"),
        "[REDACTED]",
      );
    }
  }
  return result;
}

/** Register the bind/query values that must never leave this span. Ordered longest-first. */
export function registerSensitiveValues(span: object, values: Iterable<unknown>): void {
  const collected = new Set<string>();
  for (const value of values) collectSensitiveValues(value, collected);
  if (collected.size === 0) return;
  sensitiveValues.set(
    span,
    [...collected].sort((left, right) => right.length - left.length),
  );
}

function redactFinishedSpan(span: ReadableSpan): void {
  const attributes = span.attributes as Record<string, unknown>;
  redactHttpSpanAttributes(attributes, span.kind);

  const secrets = sensitiveValues.get(span);
  if (!secrets || secrets.length === 0) return;
  for (const [key, value] of Object.entries(attributes)) {
    if (typeof value === "string") attributes[key] = redactSensitiveText(value, secrets);
  }
  for (const event of span.events) {
    const eventAttributes = event.attributes as Record<string, unknown> | undefined;
    if (!eventAttributes) continue;
    for (const [key, value] of Object.entries(eventAttributes)) {
      if (typeof value === "string") {
        eventAttributes[key] = redactSensitiveText(value, secrets);
      }
    }
  }
  const status = span.status as { code: number; message?: string };
  if (typeof status.message === "string") {
    status.message = redactSensitiveText(status.message, secrets);
  }
}

/**
 * Wraps the real span processor so redaction happens on the finished span, before the batch queue or
 * exporter sees it. Covers the server SDK pipeline only; the separate browser-span re-export provider
 * (analytics/browser-span-export.ts) is a later browser-lane concern.
 */
export class SpanRedactionProcessor implements SpanProcessor {
  constructor(private readonly inner: SpanProcessor) {}

  onStart(span: Span, parentContext: Context): void {
    this.inner.onStart(span, parentContext);
  }

  onEnd(span: ReadableSpan): void {
    redactFinishedSpan(span);
    this.inner.onEnd(span);
  }

  shutdown(): Promise<void> {
    return this.inner.shutdown();
  }

  forceFlush(): Promise<void> {
    return this.inner.forceFlush();
  }
}
