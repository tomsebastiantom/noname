import { type Context, SpanKind, SpanStatusCode, trace } from "@opentelemetry/api";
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
const MAX_STORED_NAME_LENGTH = 128;
const DEFAULT_STORE_BATCH_SIZE = 50;
const MAX_STORE_BATCH_SIZE = 500;
const DEFAULT_MAX_BUFFERED_SPANS = 1000;
const MAX_TRACE_IDENTITIES = 5000;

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

/** Trace-level identity captured from a root span and applied to every descendant stored for it. */
export interface TraceIdentity {
  orgId: string;
  userId: string | null;
  sessionId: string | null;
  requestId: string | null;
}

function identityField(raw: Record<string, unknown>, key: string): string | null {
  const value = scalarAttributeToString(raw[key]);
  return value !== null && value.length > 0 ? value : null;
}

/** Identity attributes a root/owner span carried; an org is required. */
function rawTraceIdentity(raw: Record<string, unknown>): TraceIdentity | null {
  const orgId = identityField(raw, "org.id");
  if (!orgId) return null;
  return {
    orgId,
    userId: identityField(raw, "user.id"),
    sessionId: identityField(raw, "session.id"),
    requestId: identityField(raw, "request.id"),
  };
}

/**
 * A span may only ever add missing fields to an existing trace identity. A different org or a
 * different known user for the same trace id is a conflict: a second tenant must never take over
 * (or inherit) in-flight spans of another tenant that happened to reuse the client-supplied trace
 * id. Session/request differences are not treated as tenant conflicts; the first identity wins.
 */
function identityConflicts(existing: TraceIdentity, raw: Record<string, unknown>): boolean {
  const orgId = identityField(raw, "org.id");
  if (orgId && orgId !== existing.orgId) return true;
  const userId = identityField(raw, "user.id");
  return userId !== null && existing.userId !== null && userId !== existing.userId;
}

function fillMissingIdentity(existing: TraceIdentity, raw: Record<string, unknown>): TraceIdentity {
  return {
    orgId: existing.orgId,
    userId: existing.userId ?? identityField(raw, "user.id"),
    sessionId: existing.sessionId ?? identityField(raw, "session.id"),
    requestId: existing.requestId ?? identityField(raw, "request.id"),
  };
}

/** One trace's identity state, keyed by the W3C trace id (never by client org/user claims). */
interface TraceState {
  identity: TraceIdentity | null;
  active: number;
  conflicted: boolean;
}

/** Merge a span's identity attributes into the trace state without ever replacing an existing org. */
function applyIdentitySource(state: TraceState, raw: Record<string, unknown>): void {
  if (state.conflicted) return;
  if (state.identity) {
    if (identityConflicts(state.identity, raw)) {
      state.conflicted = true;
      return;
    }
    state.identity = fillMissingIdentity(state.identity, raw);
    return;
  }
  state.identity = rawTraceIdentity(raw);
}

/** Identity attributes a span carried, if it is a root/owner span; children may carry none. */
function spanAttributes(span: { attributes?: unknown }): Record<string, unknown> {
  return span.attributes && typeof span.attributes === "object"
    ? (span.attributes as Record<string, unknown>)
    : {};
}

/**
 * Stored span names are bounded and cannot be raw URLs/tokens: query/fragment tails are cut and a
 * URL-looking name falls back to the closed kind. HTTP server names are already `METHOD route
 * template`; this is a guard for future/manual spans, not the primary redaction path.
 */
export function storedSpanName(name: string, fallback: ObservabilitySpanKind): string {
  const trimmed = (name ?? "").trim();
  if (!trimmed) return fallback;
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(trimmed)) return fallback;
  const withoutQuery = trimmed.split(/[?#]/)[0] ?? "";
  const cleaned = [...withoutQuery]
    .filter((character) => {
      const code = character.charCodeAt(0);
      return code >= 32 && code !== 127;
    })
    .join("")
    .trim();
  return cleaned.length > 0 ? cleaned.slice(0, MAX_STORED_NAME_LENGTH) : fallback;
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
  /** Trace-level identity propagated from the root; fills org/user/session/request on children. */
  identity?: TraceIdentity | null;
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
  const rawAttributes: Record<string, unknown> = {
    ...(span.attributes as Record<string, unknown>),
  };
  const identity = options.identity;
  if (identity) {
    const fill = (key: string, value: string | null): void => {
      if (!value) return;
      const existing = scalarAttributeToString(rawAttributes[key]);
      if (existing === null || existing.length === 0) rawAttributes[key] = value;
    };
    fill("org.id", identity.orgId);
    fill("user.id", identity.userId);
    fill("session.id", identity.sessionId);
    fill("request.id", identity.requestId);
  }
  const attributes = storedSpanAttributes(rawAttributes);
  const orgId = attributes["org.id"] ?? "";
  // Probe/pre-auth spans still have no trusted tenant: they are deliberately not stored.
  if (!orgId) return null;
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
  const name = storedSpanName(span.name, kind);

  return {
    orgId,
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
  /** Hard ceiling on buffered spans; the oldest are dropped (and counted) when exceeded. */
  maxBufferSize?: number;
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
  private readonly maxBufferSize: number;
  private readonly onError: (cause: unknown) => void;
  private readonly traces = new Map<string, TraceState>();
  private buffer: ObservabilitySpan[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private draining: Promise<void> | null = null;
  private dropped = 0;

  constructor(options: SpanStoreProcessorOptions) {
    this.writer = options.writer;
    this.release = options.release ?? serverRelease();
    this.environment = options.environment ?? serverEnvironment();
    this.now = options.now ?? (() => Date.now());
    const requestedBatch = Math.trunc(options.batchSize ?? DEFAULT_STORE_BATCH_SIZE);
    this.batchSize = Math.min(
      MAX_STORE_BATCH_SIZE,
      Math.max(1, Number.isFinite(requestedBatch) ? requestedBatch : DEFAULT_STORE_BATCH_SIZE),
    );
    this.flushIntervalMs = options.flushIntervalMs ?? 1000;
    const requestedMax = Math.trunc(options.maxBufferSize ?? DEFAULT_MAX_BUFFERED_SPANS);
    this.maxBufferSize = Math.min(
      DEFAULT_MAX_BUFFERED_SPANS,
      Math.max(1, Number.isFinite(requestedMax) ? requestedMax : DEFAULT_MAX_BUFFERED_SPANS),
    );
    this.onError = options.onError ?? defaultStoreError;
  }

  /** Spans dropped by the buffer cap or a failed write (best-effort store accounting). */
  get droppedCount(): number {
    return this.dropped;
  }

  onStart(span: Span, parentContext: Context): void {
    try {
      const traceId = span.spanContext().traceId;
      if (!isValidSpanTraceId(traceId)) return;
      let state = this.traces.get(traceId);
      if (!state) {
        // Bounded map (eviction is documented as acceptable): an evicted still-active trace loses
        // its propagated identity and its later spans are safely skipped rather than misattributed.
        if (this.traces.size >= MAX_TRACE_IDENTITIES) {
          const oldest = this.traces.keys().next().value;
          if (oldest !== undefined) this.traces.delete(oldest);
        }
        state = { identity: null, active: 0, conflicted: false };
        this.traces.set(traceId, state);
      }
      state.active += 1;

      // Root spans carry org/user/session/request at creation (HTTP middleware sets identity at
      // span start, workers build attributes before start). Capture it once for the whole trace so
      // SQL/ClickHouse/queue children, which have none of these attributes, keep the same identity.
      // A conflicting root org/user marks the trace conflicted instead of replacing the identity.
      applyIdentitySource(state, spanAttributes(span as { attributes?: unknown }));
      const parent = trace.getSpan(parentContext);
      if (parent) {
        applyIdentitySource(state, spanAttributes(parent as { attributes?: unknown }));
      }
    } catch (cause) {
      this.onError(cause);
    }
  }

  onEnd(span: ReadableSpan): void {
    let traceId = "";
    try {
      traceId = span.spanContext().traceId;
      const state = isValidSpanTraceId(traceId) ? this.traces.get(traceId) : undefined;
      let identity: TraceIdentity | null;
      if (state) {
        applyIdentitySource(state, spanAttributes(span as { attributes?: unknown }));
        if (state.conflicted) {
          // The trace was already claimed by another org/user (or this span conflicts): do not
          // store any later span under either identity. Already-buffered spans from before the
          // conflict belong to the first identity and are not rewritten.
          this.dropped += 1;
          return;
        }
        identity = state.identity;
      } else {
        // Direct onEnd (tests) or an evicted state: only this span's own identity is available.
        identity = rawTraceIdentity(spanAttributes(span as { attributes?: unknown }));
      }

      const record = readableSpanToObservabilitySpan(span, {
        nowMs: this.now(),
        release: this.release,
        environment: this.environment,
        identity,
      });
      if (!record) return;
      if (this.buffer.length >= this.maxBufferSize) {
        this.buffer.shift();
        this.dropped += 1;
      }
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
    } finally {
      this.finishTrace(traceId);
    }
  }

  private finishTrace(traceId: string): void {
    if (!isValidSpanTraceId(traceId)) return;
    const state = this.traces.get(traceId);
    if (!state) return;
    if (state.active <= 1) this.traces.delete(traceId);
    else state.active -= 1;
  }

  private drain(): Promise<void> {
    if (this.draining) return this.draining;
    this.draining = (async () => {
      try {
        while (this.buffer.length > 0) {
          // Slice to the configured batch size so one large burst cannot produce an unbounded
          // ClickHouse insert or exceed the server's own request limits.
          const batch = this.buffer.splice(0, this.batchSize);
          try {
            await this.writer.write(batch);
          } catch (cause) {
            // Drop this batch rather than growing the buffer forever; every failure is recorded.
            this.dropped += batch.length;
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

  async shutdown(): Promise<void> {
    await this.forceFlush();
    await this.writer.close?.();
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
