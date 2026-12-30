import { type Context, SpanKind, SpanStatusCode } from "@opentelemetry/api";
import type { ReadableSpan, Span, SpanProcessor } from "@opentelemetry/sdk-trace-base";
import { serverEnvironment, serverRelease } from "../deployment";

/**
 * The queryable span read model shared by browser ingest and the server OTel finish path.
 *
 * `observability_spans` is a dedicated ClickHouse table, not `trace_observations` (agent/workflow
 * runs) and not `analytics_events`. Browser spans arrive sanitized by the ingest boundary; server
 * spans arrive here after `SpanRedactionProcessor` has scrubbed the finished span. This module is
 * intentionally lightweight — it has no ClickHouse import — so `tracing-preload` can import it
 * without loading the client or anything that would interfere with instrumentation startup.
 */
export const OBSERVABILITY_SPAN_KINDS = [
  "page_load",
  "action",
  "fetch",
  "server",
  "client",
  "internal",
  "producer",
  "consumer",
] as const;

export type ObservabilitySpanKind = (typeof OBSERVABILITY_SPAN_KINDS)[number];
export type ObservabilitySpanStatus = "ok" | "error";
export type ObservabilitySpanOutcome = "ok" | "error" | "rejected";

export const OBSERVABILITY_SPAN_RETENTION_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_STORED_DURATION_MS = 24 * 60 * 60 * 1000;
const MAX_STORED_ATTRIBUTE_ENTRIES = 32;
const MAX_STORED_ATTRIBUTE_VALUE_LENGTH = 256;

/**
 * The closed attribute vocabulary stored for the admin read model. Raw URLs/paths, SQL bind text,
 * exception/message text and arbitrary attributes are deliberately absent; the OTLP/Jaeger export
 * still carries the redacted full span for engineering use.
 */
export const STORED_SPAN_ATTRIBUTE_KEYS = new Set<string>([
  "org.id",
  "user.id",
  "session.id",
  "request.id",
  "http.method",
  "http.request.method",
  "http.response.status_code",
  "http.status_code",
  "http.route",
  "error.type",
  "db.system",
  "db.system.name",
  "db.operation",
  "db.operation.name",
  "db.sql.table",
  "db.collection.name",
  "db.rows_affected",
  "db.rows_returned",
  "messaging.system",
  "messaging.destination.name",
  "bullmq.queue",
  "bullmq.job.name",
  "bullmq.job.id",
  "bullmq.attempt",
  "bullmq.publish.count",
  "action.name",
  "page.key",
]);

/** One span as stored in `observability_spans`. All tenant/release fields are server-owned. */
export interface ObservabilitySpan {
  orgId: string;
  traceId: string;
  spanId: string;
  parentSpanId: string | null;
  service: string;
  kind: ObservabilitySpanKind;
  name: string;
  startTimeMs: number;
  durationMs: number;
  status: ObservabilitySpanStatus;
  outcome: ObservabilitySpanOutcome;
  route: string | null;
  sessionId: string | null;
  userId: string | null;
  requestId: string | null;
  release: string;
  environment: string;
  attributes: Record<string, string>;
  ingestedAtMs: number;
  expiresAtMs: number;
}

export interface SpanStore {
  write(spans: ObservabilitySpan[]): Promise<void>;
  close?(): Promise<void>;
}

const TRACE_ID_RE = /^[0-9a-f]{32}$/;
const SPAN_ID_RE = /^[0-9a-f]{16}$/;

export function isValidSpanTraceId(value: string): boolean {
  return TRACE_ID_RE.test(value) && value !== "0".repeat(32);
}

export function isValidSpanId(value: string): boolean {
  return SPAN_ID_RE.test(value) && value !== "0".repeat(16);
}

export function spanExpiryFor(
  ingestedAtMs: number,
  retentionDays = OBSERVABILITY_SPAN_RETENTION_DAYS,
): number {
  return ingestedAtMs + retentionDays * DAY_MS;
}

function scalarAttributeToString(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return null;
}

/**
 * Bounded allowlist for the attributes stored on a span row. Used for browser ingest (after its
 * stricter wire sanitizer) and for server spans after redaction. Anything outside the vocabulary is
 * dropped, so a future attribute cannot silently leak into the admin read model.
 */
export function storedSpanAttributes(raw: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  let entries = 0;
  for (const [key, value] of Object.entries(raw)) {
    if (entries >= MAX_STORED_ATTRIBUTE_ENTRIES) break;
    if (!STORED_SPAN_ATTRIBUTE_KEYS.has(key)) continue;
    const text = scalarAttributeToString(value);
    if (text === null) continue;
    out[key] =
      text.length > MAX_STORED_ATTRIBUTE_VALUE_LENGTH
        ? text.slice(0, MAX_STORED_ATTRIBUTE_VALUE_LENGTH)
        : text;
    entries += 1;
  }
  return out;
}

export function spanOutcome(
  status: ObservabilitySpanStatus,
  attributes: Record<string, string>,
): ObservabilitySpanOutcome {
  if (status === "error") return "error";
  const codeText = attributes["http.response.status_code"] ?? attributes["http.status_code"];
  const code = codeText === undefined ? undefined : Number(codeText);
  if (code !== undefined && Number.isInteger(code)) {
    if (code >= 500) return "error";
    if (code >= 400) return "rejected";
  }
  return "ok";
}

function otelKindToStored(kind: SpanKind): ObservabilitySpanKind {
  switch (kind) {
    case SpanKind.SERVER:
      return "server";
    case SpanKind.CLIENT:
      return "client";
    case SpanKind.PRODUCER:
      return "producer";
    case SpanKind.CONSUMER:
      return "consumer";
    default:
      return "internal";
  }
}

function hrTimeToMs(value: readonly [number, number]): number {
  return value[0] * 1000 + value[1] / 1_000_000;
}

function nonEmpty(value: string): string | null {
  return value.length > 0 ? value : null;
}

export interface ReadableSpanConvertOptions {
  nowMs: number;
  release: string;
  environment: string;
}

/**
 * Convert a finished, already-redacted server span to the stored read-model shape. Returns null for
 * a non-recording/ID-less span so the table never receives a row without a valid W3C identity.
 */
export function readableSpanToObservabilitySpan(
  span: ReadableSpan,
  options: ReadableSpanConvertOptions,
): ObservabilitySpan | null {
  const context = span.spanContext();
  if (!isValidSpanTraceId(context.traceId) || !isValidSpanId(context.spanId)) return null;

  const parentSpanId = span.parentSpanContext?.spanId;
  const rawAttributes = span.attributes as Record<string, unknown>;
  const attributes = storedSpanAttributes(rawAttributes);
  const status: ObservabilitySpanStatus =
    span.status.code === SpanStatusCode.ERROR ? "error" : "ok";
  const kind = otelKindToStored(span.kind);
  const service = scalarAttributeToString(
    (span.resource?.attributes as Record<string, unknown> | undefined)?.["service.name"],
  );

  const startTimeMs = Math.max(0, Math.round(hrTimeToMs(span.startTime)));
  const durationMs = Math.min(
    MAX_STORED_DURATION_MS,
    Math.max(0, Math.round(hrTimeToMs(span.duration))),
  );
  const name = span.name.trim().slice(0, 128) || kind;

  return {
    orgId: attributes["org.id"] ?? "",
    traceId: context.traceId,
    spanId: context.spanId,
    parentSpanId: parentSpanId !== undefined && isValidSpanId(parentSpanId) ? parentSpanId : null,
    service: service ?? "noname-server",
    kind,
    name,
    startTimeMs,
    durationMs,
    status,
    outcome: spanOutcome(status, attributes),
    route: nonEmpty(attributes["http.route"] ?? ""),
    sessionId: nonEmpty(attributes["session.id"] ?? ""),
    userId: nonEmpty(attributes["user.id"] ?? ""),
    requestId: nonEmpty(attributes["request.id"] ?? ""),
    release: options.release,
    environment: options.environment,
    attributes,
    ingestedAtMs: options.nowMs,
    expiresAtMs: spanExpiryFor(options.nowMs),
  };
}

/** Shared default store: lazily loads the ClickHouse adapter, so importing this module never loads it. */
let defaultSpanStore: SpanStore | null = null;

export function getDefaultSpanStore(): SpanStore {
  if (defaultSpanStore) return defaultSpanStore;
  let adapter: Promise<SpanStore> | null = null;
  defaultSpanStore = {
    async write(spans) {
      if (spans.length === 0) return;
      adapter ??= import("./clickhouse-spans").then((module) => module.createClickHouseSpanStore());
      await (await adapter).write(spans);
    },
    async close() {
      if (!adapter) return;
      const resolved = await adapter;
      await resolved.close?.();
    },
  };
  return defaultSpanStore;
}

function defaultStoreError(cause: unknown): void {
  // Lazy so the error hook's own modules never load during tracing preload.
  void import("../swallowed")
    .then((module) => module.noteSwallowed("tracing.span-store", cause))
    .catch(() => undefined);
}

export interface SpanStoreProcessorOptions {
  writer: SpanStore;
  /** Server-owned deployment stamp; defaults resolve from the shared convention at construction. */
  release?: string;
  environment?: string;
  now?: () => number;
  batchSize?: number;
  flushIntervalMs?: number;
  onError?: (cause: unknown) => void;
}

/**
 * Stores finished server spans in the same ClickHouse table browser spans land in. It runs after
 * `SpanRedactionProcessor` in `buildTracingSdk`, so it only ever sees redacted spans. Writes are
 * batched/best-effort: a ClickHouse outage never fails a request or throws out of `onEnd`.
 */
export class SpanStoreProcessor implements SpanProcessor {
  private readonly writer: SpanStore;
  private readonly release: string;
  private readonly environment: string;
  private readonly now: () => number;
  private readonly batchSize: number;
  private readonly flushIntervalMs: number;
  private readonly onError: (cause: unknown) => void;
  private buffer: ObservabilitySpan[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private draining: Promise<void> | null = null;

  constructor(options: SpanStoreProcessorOptions) {
    this.writer = options.writer;
    this.release = options.release ?? serverRelease();
    this.environment = options.environment ?? serverEnvironment();
    this.now = options.now ?? (() => Date.now());
    this.batchSize = options.batchSize ?? 50;
    this.flushIntervalMs = options.flushIntervalMs ?? 1000;
    this.onError = options.onError ?? defaultStoreError;
  }

  onStart(_span: Span, _parentContext: Context): void {}

  onEnd(span: ReadableSpan): void {
    try {
      const record = readableSpanToObservabilitySpan(span, {
        nowMs: this.now(),
        release: this.release,
        environment: this.environment,
      });
      if (!record) return;
      this.buffer.push(record);
      if (this.buffer.length >= this.batchSize) {
        void this.drain();
      } else if (this.timer === null) {
        this.timer = setTimeout(() => {
          this.timer = null;
          void this.drain();
        }, this.flushIntervalMs);
        (this.timer as { unref?: () => void }).unref?.();
      }
    } catch (cause) {
      this.onError(cause);
    }
  }

  private drain(): Promise<void> {
    if (this.draining) return this.draining;
    this.draining = (async () => {
      try {
        while (this.buffer.length > 0) {
          const batch = this.buffer;
          this.buffer = [];
          try {
            await this.writer.write(batch);
          } catch (cause) {
            // Drop this batch rather than growing the buffer forever; every failure is recorded.
            this.onError(cause);
          }
        }
      } finally {
        this.draining = null;
      }
    })();
    return this.draining;
  }

  forceFlush(): Promise<void> {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    return this.drain();
  }

  shutdown(): Promise<void> {
    return this.forceFlush();
  }
}

function callSafely(action: () => void): void {
  try {
    action();
  } catch (cause) {
    defaultStoreError(cause);
  }
}

/**
 * Forwards one finished span to several processors without letting one failure stop the others
 * (e.g. ClickHouse unavailable must not block the OTLP export for the same span).
 */
export function combineSpanProcessors(processors: readonly SpanProcessor[]): SpanProcessor {
  return {
    onStart(span, parentContext) {
      for (const processor of processors) callSafely(() => processor.onStart(span, parentContext));
    },
    onEnd(span) {
      for (const processor of processors) callSafely(() => processor.onEnd(span));
    },
    async forceFlush() {
      for (const processor of processors) {
        try {
          await processor.forceFlush?.();
        } catch (cause) {
          defaultStoreError(cause);
        }
      }
    },
    async shutdown() {
      for (const processor of processors) {
        try {
          await processor.shutdown?.();
        } catch (cause) {
          defaultStoreError(cause);
        }
      }
    },
  };
}
