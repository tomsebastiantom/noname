import { randomBytes } from "node:crypto";
import type { TraceContext } from "./types";
import { normalizeSpanId, normalizeTraceId, normalizeUuid, traceError } from "./validation";

const ZERO_TRACE_ID = "0".repeat(32);
const ZERO_SPAN_ID = "0".repeat(16);

export function newTraceId(): string {
  let traceId = randomBytes(16).toString("hex");
  while (traceId === ZERO_TRACE_ID) traceId = randomBytes(16).toString("hex");
  return traceId;
}

export function newSpanId(): string {
  let spanId = randomBytes(8).toString("hex");
  while (spanId === ZERO_SPAN_ID) spanId = randomBytes(8).toString("hex");
  return spanId;
}

export function normalizeTraceContext(context: TraceContext): TraceContext {
  if (!context || typeof context !== "object") {
    throw traceError("TRACE_INVALID_CONTEXT", "TraceContext is required");
  }
  const traceId = normalizeTraceId(context.traceId);
  const spanId = normalizeSpanId(context.spanId);
  const parentSpanId =
    context.parentSpanId === null || context.parentSpanId === undefined
      ? null
      : normalizeSpanId(context.parentSpanId, "parentSpanId");
  if (parentSpanId && parentSpanId === spanId) {
    throw traceError("TRACE_INVALID_PARENT_SPAN", "A span cannot be its own parent", {
      spanId,
    });
  }
  const runId = normalizeUuid(context.runId, "runId");
  const rootRunId = normalizeUuid(context.rootRunId, "rootRunId");
  const parentRunId =
    context.parentRunId === null || context.parentRunId === undefined
      ? null
      : normalizeUuid(context.parentRunId, "parentRunId");
  if (parentRunId && parentRunId === runId) {
    throw traceError("TRACE_INVALID_PARENT_RUN", "A run cannot be its own parent", { runId });
  }
  if (!parentRunId && runId !== rootRunId) {
    throw traceError(
      "TRACE_INVALID_CONTEXT",
      "A root run must have runId equal to rootRunId; supply parentRunId for a child run",
      { runId, rootRunId },
    );
  }
  return { traceId, spanId, parentSpanId, runId, rootRunId, parentRunId };
}

export interface CreateTraceContextInput {
  runId: string;
  rootRunId: string;
  parentRunId?: string | null;
  /** Pass the parent's traceId when a span starts with an existing parent span. */
  traceId?: string | null;
  parentSpanId?: string | null;
}

/** Start a new trace (or a span in an existing trace) for a run. */
export function createTraceContext(input: CreateTraceContextInput): TraceContext {
  const runId = normalizeUuid(input.runId, "runId");
  const rootRunId = normalizeUuid(input.rootRunId, "rootRunId");
  const parentRunId =
    input.parentRunId === null || input.parentRunId === undefined
      ? null
      : normalizeUuid(input.parentRunId, "parentRunId");
  const parentSpanId =
    input.parentSpanId === null || input.parentSpanId === undefined
      ? null
      : normalizeSpanId(input.parentSpanId, "parentSpanId");
  if (parentSpanId && (input.traceId === null || input.traceId === undefined)) {
    throw traceError(
      "TRACE_INVALID_CONTEXT",
      "A parentSpanId requires the parent's traceId; use createChildSpanContext instead",
    );
  }
  const traceId =
    input.traceId === null || input.traceId === undefined
      ? newTraceId()
      : normalizeTraceId(input.traceId);
  return normalizeTraceContext({
    traceId,
    spanId: newSpanId(),
    parentSpanId,
    runId,
    rootRunId,
    parentRunId,
  });
}

/** New child span in the same run and trace; its parent is the supplied span. */
export function createChildSpanContext(parent: TraceContext): TraceContext {
  const normalized = normalizeTraceContext(parent);
  return normalizeTraceContext({
    traceId: normalized.traceId,
    spanId: newSpanId(),
    parentSpanId: normalized.spanId,
    runId: normalized.runId,
    rootRunId: normalized.rootRunId,
    parentRunId: normalized.parentRunId,
  });
}

/**
 * New child run sharing the parent's trace. The child root span is parented to the parent span;
 * `rootRunId` is inherited and `parentRunId` points at the delegating run.
 */
export function createChildRunContext(parent: TraceContext, childRunId: string): TraceContext {
  const normalized = normalizeTraceContext(parent);
  const runId = normalizeUuid(childRunId, "childRunId");
  if (runId === normalized.runId) {
    throw traceError("TRACE_INVALID_PARENT_RUN", "A child run must have a different runId", {
      runId,
    });
  }
  return normalizeTraceContext({
    traceId: normalized.traceId,
    spanId: newSpanId(),
    parentSpanId: normalized.spanId,
    runId,
    rootRunId: normalized.rootRunId,
    parentRunId: normalized.runId,
  });
}
