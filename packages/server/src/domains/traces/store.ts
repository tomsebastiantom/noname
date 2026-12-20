import { noteSwallowed } from "../../platform/swallowed";
import { normalizeTraceContext } from "./context";
import {
  assertTraceKindFields,
  buildTraceObservation,
  DEFAULT_TRACE_ATTRIBUTES,
  normalizeSpanError,
  outcomeFields,
  resolveTraceAttributes,
} from "./observation";
import { prepareTraceMetadata, prepareTracePayload, resolveTracePolicy } from "./payloads";
import {
  type ResolvedTraceAttributes,
  TRACE_APPROVAL_DECISIONS,
  TRACE_SPAN_KINDS,
  type TraceContext,
  type TraceErrorReporter,
  type TraceObservation,
  type TracePolicy,
  type TraceSpanEndInput,
  type TraceSpanHandle,
  type TraceSpanKind,
  type TraceSpanRef,
  type TraceStore,
  type TraceStoreError,
  type TraceStoreOptions,
} from "./types";
import { normalizeTokenUsage } from "./usage";
import { normalizeOrgId, traceError } from "./validation";

export const DEFAULT_TRACE_BATCH_SIZE = 200;
export const DEFAULT_TRACE_FLUSH_INTERVAL_MS = 2_000;
export const DEFAULT_TRACE_MAX_BUFFERED_SPANS = 10_000;

interface StartedSpanState {
  orgId: string;
  context: TraceContext;
  kind: TraceSpanKind;
  startedAt: Date;
  attributes: ResolvedTraceAttributes;
  closing: boolean;
  key: string;
}

function spanKey(orgId: string, context: TraceContext): string {
  return `${orgId}:${context.traceId}:${context.spanId}`;
}

const TRACE_ATTRIBUTE_KEYS: readonly (keyof ResolvedTraceAttributes)[] = [
  "name",
  "agentType",
  "registeredAgentId",
  "provider",
  "model",
  "promptHash",
  "promptVersion",
  "toolName",
  "toolVersion",
  "toolCallId",
  "capabilityId",
  "grantId",
  "approvalId",
  "idempotencyKey",
  "attempt",
  "maxAttempts",
  "retryOfSpanId",
];

function validatePositiveInteger(
  value: number | undefined,
  fallback: number,
  name: string,
): number {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < 1) {
    throw traceError("TRACE_INVALID_OPTION", `${name} must be a positive integer`, { name });
  }
  return value;
}

function validateFlushInterval(value: number | undefined): number {
  if (value === undefined) return DEFAULT_TRACE_FLUSH_INTERVAL_MS;
  if (!Number.isInteger(value) || value < 0) {
    throw traceError("TRACE_INVALID_OPTION", "flushIntervalMs must be a non-negative integer");
  }
  return value;
}

function assertKind(kind: string): TraceSpanKind {
  if (!(TRACE_SPAN_KINDS as readonly string[]).includes(kind)) {
    throw traceError("TRACE_INVALID_KIND", `Unknown trace span kind: ${kind}`);
  }
  return kind as TraceSpanKind;
}

function readClock(clock: () => Date): Date {
  const now = clock();
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) {
    throw traceError("TRACE_INVALID_TIMING", "clock() must return a valid Date");
  }
  return new Date(now.getTime());
}

function parseStartedAt(value: Date | string): Date {
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw traceError("TRACE_INVALID_TIMING", "startedAt must be a valid Date or ISO timestamp");
  }
  return date;
}

/**
 * Build the buffered trace writer.
 *
 * Writes are observational: `endSpan` never fails because ClickHouse or the object store is
 * unavailable. Span construction errors (a missing required field, an invalid context) reject
 * `endSpan`, so a caller's bug is visible in tests; sink/offload/timer failures are reported via
 * `onError` (default: `noteSwallowed`) and the batch is retried by the next flush.
 */
export function createTraceStore(options: TraceStoreOptions): TraceStore {
  if (!options?.sink || typeof options.sink.append !== "function") {
    throw traceError("TRACE_INVALID_OPTION", "createTraceStore requires a sink with append()");
  }
  const sink = options.sink;
  const offload = options.offload ?? null;
  const clock = options.clock ?? (() => new Date());
  const batchSize = validatePositiveInteger(
    options.batchSize,
    DEFAULT_TRACE_BATCH_SIZE,
    "batchSize",
  );
  const flushIntervalMs = validateFlushInterval(options.flushIntervalMs);
  const maxBufferedSpans = validatePositiveInteger(
    options.maxBufferedSpans,
    DEFAULT_TRACE_MAX_BUFFERED_SPANS,
    "maxBufferedSpans",
  );
  const triggerAt = Math.min(batchSize, maxBufferedSpans);
  const reporter: TraceErrorReporter =
    options.onError ??
    ((error) => {
      noteSwallowed(`traces.${error.operation}`, error.cause ?? error);
    });
  const report = (error: TraceStoreError): void => {
    try {
      reporter(error);
    } catch (cause) {
      noteSwallowed("traces.error-reporter", cause);
    }
  };
  const staticPolicy =
    typeof options.policy === "function" || options.policy === undefined
      ? null
      : resolveTracePolicy(options.policy);
  const policyForOrg = (orgId: string): TracePolicy => {
    if (staticPolicy) return staticPolicy;
    if (typeof options.policy === "function") return resolveTracePolicy(options.policy(orgId));
    return resolveTracePolicy(undefined);
  };

  // Handles are weakly held so a parked span (a handle the caller dropped after persisting its
  // ref) can be collected instead of living forever in the store. Duplicate-open detection uses
  // WeakRefs, so it never keeps a handle alive either.
  const spans = new WeakMap<TraceSpanHandle, StartedSpanState>();
  const activeSpanKeys = new Map<string, WeakRef<TraceSpanHandle>>();
  const closedHandles = new WeakSet<TraceSpanHandle>();
  const pending = new Set<Promise<unknown>>();

  const state: {
    buffer: TraceObservation[];
    flushing: Promise<void> | null;
    timer: ReturnType<typeof setInterval> | null;
    closed: boolean;
    closing: Promise<void> | null;
  } = {
    buffer: [],
    flushing: null,
    timer: null,
    closed: false,
    closing: null,
  };

  // The timer is a convenience, never a reason for the process to stay alive.
  if (flushIntervalMs > 0) {
    const timer = setInterval(() => {
      triggerAutoFlush();
    }, flushIntervalMs);
    timer.unref?.();
    state.timer = timer;
  }

  function triggerAutoFlush(): void {
    void flush().catch((cause: unknown) => {
      report({
        operation: "flush",
        cause,
        orgId: state.buffer[0]?.orgId,
        spans: state.buffer.length,
      });
    });
  }

  function enqueue(observation: TraceObservation): void {
    if (state.buffer.length >= maxBufferedSpans) {
      report({
        operation: "buffer_overflow",
        orgId: observation.orgId,
        spans: 1,
      });
      return;
    }
    state.buffer.push(observation);
    if (state.buffer.length >= triggerAt) triggerAutoFlush();
  }

  function pruneDeadActiveKeys(): void {
    if (activeSpanKeys.size <= 1024) return;
    for (const [key, ref] of activeSpanKeys) {
      if (ref.deref() === undefined) activeSpanKeys.delete(key);
    }
  }

  function makeHandle(
    orgId: string,
    context: TraceContext,
    kind: TraceSpanKind,
    startedAt: Date,
    attributes: ResolvedTraceAttributes,
  ): TraceSpanHandle {
    const key = spanKey(orgId, context);
    pruneDeadActiveKeys();
    const stateForHandle: StartedSpanState = {
      orgId,
      context,
      kind,
      startedAt,
      attributes,
      closing: false,
      key,
    };
    const handle: TraceSpanHandle = Object.freeze({
      orgId,
      context: Object.freeze({ ...context }),
      kind,
      startedAt: new Date(startedAt.getTime()),
      end: (input?: TraceSpanEndInput) => endSpan(handle, input),
      ref: () => ({
        orgId,
        context: { ...context },
        kind,
        startedAt: startedAt.toISOString(),
        attributes: { ...attributes },
      }),
    });
    spans.set(handle, stateForHandle);
    activeSpanKeys.set(key, new WeakRef(handle));
    return handle;
  }

  function startSpan(input: import("./types").StartTraceSpanInput): TraceSpanHandle {
    if (state.closed) {
      throw traceError("TRACE_STORE_CLOSED", "Trace store is closed", undefined, 409);
    }
    const orgId = normalizeOrgId(input.orgId);
    const context = normalizeTraceContext(input.context);
    const kind = assertKind(input.kind);
    const attributes = resolveTraceAttributes(input, DEFAULT_TRACE_ATTRIBUTES);
    const key = spanKey(orgId, context);
    if (activeSpanKeys.get(key)?.deref()) {
      throw traceError(
        "TRACE_SPAN_ALREADY_OPEN",
        "A span with this traceId/spanId is already open in this store",
        { traceId: context.traceId, spanId: context.spanId },
        409,
      );
    }
    return makeHandle(orgId, context, kind, readClock(clock), attributes);
  }

  function resumeSpan(ref: TraceSpanRef): TraceSpanHandle {
    if (state.closed) {
      throw traceError("TRACE_STORE_CLOSED", "Trace store is closed", undefined, 409);
    }
    if (!ref || typeof ref !== "object") {
      throw traceError("TRACE_INVALID_CONTEXT", "TraceSpanRef is required");
    }
    const orgId = normalizeOrgId(ref.orgId);
    const context = normalizeTraceContext(ref.context);
    const kind = assertKind(ref.kind);
    const startedAt = parseStartedAt(ref.startedAt);
    const attributes = resolveTraceAttributes(ref.attributes, DEFAULT_TRACE_ATTRIBUTES);
    const key = spanKey(orgId, context);
    const existing = activeSpanKeys.get(key)?.deref();
    if (existing) {
      const existingState = spans.get(existing);
      if (existingState) {
        const matches =
          existingState.kind === kind &&
          existingState.startedAt.getTime() === startedAt.getTime() &&
          existingState.context.traceId === context.traceId &&
          existingState.context.spanId === context.spanId &&
          existingState.context.runId === context.runId &&
          existingState.context.rootRunId === context.rootRunId &&
          (existingState.context.parentSpanId ?? null) === (context.parentSpanId ?? null) &&
          (existingState.context.parentRunId ?? null) === (context.parentRunId ?? null) &&
          TRACE_ATTRIBUTE_KEYS.every(
            (attribute) => existingState.attributes[attribute] === attributes[attribute],
          );
        if (!matches) {
          throw traceError(
            "TRACE_SPAN_REF_CONFLICT",
            "TraceSpanRef does not match the open span with this traceId/spanId",
            { traceId: context.traceId, spanId: context.spanId },
            409,
          );
        }
        // Adopt the existing open span: identity, timing and attributes are the same ref. This
        // is idempotent and does not depend on whether the old handle has been garbage-collected.
        return existing;
      }
    }
    return makeHandle(orgId, context, kind, startedAt, attributes);
  }

  async function buildAndEnqueue(
    started: StartedSpanState,
    patch: TraceSpanEndInput,
  ): Promise<TraceObservation> {
    const rawEndedAt = readClock(clock);
    // Wall clocks can step backwards; a duration must never be negative, and the end instant
    // cannot precede the real start instant captured in the handle.
    const endedAt = new Date(Math.max(started.startedAt.getTime(), rawEndedAt.getTime()));
    const attributes = resolveTraceAttributes(patch, started.attributes);
    assertTraceKindFields(started.kind, attributes, started.context.spanId);
    const policy = policyForOrg(started.orgId);
    const error = normalizeSpanError(patch.error);
    const outcome = outcomeFields(patch, error !== null);
    if (outcome.approvalDecision) {
      if (started.kind !== "approval") {
        throw traceError(
          "TRACE_INVALID_APPROVAL_DECISION",
          "approvalDecision is only valid on an approval span",
          { kind: started.kind },
        );
      }
      if (!(TRACE_APPROVAL_DECISIONS as readonly string[]).includes(outcome.approvalDecision)) {
        throw traceError("TRACE_INVALID_APPROVAL_DECISION", "Unknown approvalDecision", {
          approvalDecision: outcome.approvalDecision,
        });
      }
    }
    const usage = normalizeTokenUsage(patch.usage, policy);
    const base = {
      orgId: started.orgId,
      traceId: started.context.traceId,
      spanId: started.context.spanId,
      kind: started.kind,
    };
    const [args, result] = await Promise.all([
      prepareTracePayload(patch.args, { ...base, field: "args" }, policy, offload, report),
      prepareTracePayload(patch.result, { ...base, field: "result" }, policy, offload, report),
    ]);
    const metadataJson = prepareTraceMetadata(patch.metadata, policy);
    const observation = buildTraceObservation({
      orgId: started.orgId,
      context: started.context,
      kind: started.kind,
      startedAt: started.startedAt,
      endedAt,
      attributes,
      status: outcome.status,
      usage,
      finishReason: outcome.finishReason,
      stopReason: outcome.stopReason,
      args,
      result,
      error,
      approvalDecision: outcome.approvalDecision,
      metadataJson,
      policy,
    });
    enqueue(observation);
    return observation;
  }

  function endSpan(handle: TraceSpanHandle, input?: TraceSpanEndInput): Promise<TraceObservation> {
    if (state.closed) {
      return Promise.reject(
        traceError("TRACE_STORE_CLOSED", "Trace store is closed", undefined, 409),
      );
    }
    const started = spans.get(handle);
    if (!started) {
      const code = closedHandles.has(handle)
        ? "TRACE_SPAN_ALREADY_CLOSED"
        : "TRACE_SPAN_UNKNOWN_HANDLE";
      return Promise.reject(
        traceError(
          code,
          closedHandles.has(handle)
            ? "Trace span is already closed"
            : "Trace span handle does not belong to this store",
          undefined,
          409,
        ),
      );
    }
    if (started.closing) {
      return Promise.reject(
        traceError("TRACE_SPAN_ALREADY_CLOSED", "Trace span is already closing", undefined, 409),
      );
    }
    started.closing = true;
    const promise = (async () => {
      try {
        const observation = await buildAndEnqueue(started, input ?? {});
        spans.delete(handle);
        const active = activeSpanKeys.get(started.key);
        if (!active || active.deref() === handle) activeSpanKeys.delete(started.key);
        closedHandles.add(handle);
        return observation;
      } catch (cause) {
        // A rejected build/enqueue is recoverable: the span stays open so the caller can fix
        // the field and close it again. Only a successful close removes it.
        started.closing = false;
        throw cause;
      }
    })();
    pending.add(promise);
    const release = (): void => {
      pending.delete(promise);
    };
    promise.then(release, release);
    return promise;
  }

  function startFlush(batch: TraceObservation[]): Promise<void> {
    let run!: Promise<void>;
    run = Promise.resolve()
      .then(() => sink.append(batch))
      .catch((cause: unknown) => {
        const restored = batch.concat(state.buffer);
        const overflow = Math.max(0, restored.length - maxBufferedSpans);
        state.buffer = restored.slice(0, maxBufferedSpans);
        if (overflow > 0) {
          report({ operation: "buffer_overflow", orgId: batch[0]?.orgId, spans: overflow });
        }
        throw cause;
      })
      .finally(() => {
        if (state.flushing === run) state.flushing = null;
      });
    state.flushing = run;
    return run;
  }

  /**
   * Drain until the buffer is empty and no write is in flight.
   *
   * A failure of a flush that was already in flight when this call arrived is retried here: the
   * failed batch was restored, and the caller (close, or an explicit flush) waits for the retry.
   * A failure of a write this call started propagates with its batch restored for the next call.
   */
  async function flush(): Promise<void> {
    let unmetError: unknown;
    for (;;) {
      const active = state.flushing;
      if (active) {
        try {
          await active;
          unmetError = undefined;
        } catch (cause) {
          unmetError = cause;
        }
        continue;
      }
      if (state.buffer.length === 0) {
        if (unmetError !== undefined) throw unmetError;
        return;
      }
      // A fresh write will supersede the prior failure; do not report the recovered failure
      // after the restored buffer lands.
      unmetError = undefined;
      const batch = state.buffer;
      state.buffer = [];
      await startFlush(batch);
    }
  }

  function close(): Promise<void> {
    if (state.closing) return state.closing;
    state.closed = true;
    if (state.timer) {
      clearInterval(state.timer);
      state.timer = null;
    }
    state.closing = (async () => {
      await Promise.allSettled([...pending]);
      await flush();
    })();
    return state.closing;
  }

  return {
    startSpan,
    resumeSpan,
    endSpan,
    flush,
    close,
    pendingCount: () => state.buffer.length,
  };
}
