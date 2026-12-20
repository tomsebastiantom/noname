import { describe, expect, it } from "vitest";
import {
  createChildRunContext,
  createChildSpanContext,
  createTraceContext,
  normalizeTraceContext,
} from "./context";

const RUN = "11111111-1111-4111-8111-111111111111";
const ROOT = "22222222-2222-4222-8222-222222222222";
const CHILD = "33333333-3333-4333-8333-333333333333";
const TRACE = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const OTHER_TRACE = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const SPAN = "1111111111111111";
const PARENT_SPAN = "2222222222222222";

describe("trace context", () => {
  it("creates a root context with W3C-sized random ids", () => {
    const context = createTraceContext({ runId: RUN, rootRunId: RUN });

    expect(context.traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(context.traceId).not.toBe("0".repeat(32));
    expect(context.spanId).toMatch(/^[0-9a-f]{16}$/);
    expect(context.spanId).not.toBe("0".repeat(16));
    expect(context.runId).toBe(RUN);
    expect(context.rootRunId).toBe(RUN);
    expect(context.parentSpanId).toBeNull();
    expect(context.parentRunId).toBeNull();
  });

  it("makes a child span inherit the trace and run and points at the parent span", () => {
    const parent = createTraceContext({ runId: RUN, rootRunId: RUN });
    const child = createChildSpanContext(parent);

    expect(child.traceId).toBe(parent.traceId);
    expect(child.spanId).not.toBe(parent.spanId);
    expect(child.parentSpanId).toBe(parent.spanId);
    expect(child.runId).toBe(parent.runId);
    expect(child.rootRunId).toBe(parent.rootRunId);
    expect(child.parentRunId).toBe(parent.parentRunId);
  });

  it("makes a child run share the trace, inherit rootRunId and point parentRunId at the delegator", () => {
    const parent = createTraceContext({ runId: ROOT, rootRunId: ROOT });
    const child = createChildRunContext(parent, CHILD);

    expect(child.traceId).toBe(parent.traceId);
    expect(child.rootRunId).toBe(parent.rootRunId);
    expect(child.runId).toBe(CHILD);
    expect(child.parentRunId).toBe(parent.runId);
    expect(child.parentSpanId).toBe(parent.spanId);
    expect(child.spanId).not.toBe(parent.spanId);
  });

  it("accepts an existing trace with a parent span only when the trace id is supplied", () => {
    expect(() =>
      createTraceContext({
        runId: RUN,
        rootRunId: RUN,
        parentSpanId: PARENT_SPAN,
      }),
    ).toThrowError(/parentSpanId requires the parent's traceId/);

    const context = createTraceContext({
      runId: RUN,
      rootRunId: RUN,
      traceId: TRACE,
      parentSpanId: PARENT_SPAN,
    });
    expect(context.traceId).toBe(TRACE);
    expect(context.parentSpanId).toBe(PARENT_SPAN);
  });

  it("normalizes uppercase ids to the canonical lowercase form", () => {
    const context = normalizeTraceContext({
      traceId: TRACE.toUpperCase(),
      spanId: SPAN.toUpperCase(),
      parentSpanId: PARENT_SPAN.toUpperCase(),
      runId: RUN.toUpperCase(),
      rootRunId: ROOT.toUpperCase(),
      parentRunId: CHILD.toUpperCase(),
    });

    expect(context.traceId).toBe(TRACE);
    expect(context.spanId).toBe(SPAN);
    expect(context.parentSpanId).toBe(PARENT_SPAN);
    expect(context.runId).toBe(RUN);
    expect(context.rootRunId).toBe(ROOT);
    expect(context.parentRunId).toBe(CHILD);
  });

  it("rejects invalid ids, zero ids and self-parenting", () => {
    const base = {
      traceId: TRACE,
      spanId: SPAN,
      runId: RUN,
      rootRunId: ROOT,
    };
    expect(() => normalizeTraceContext({ ...base, traceId: "a".repeat(31) })).toThrowError(
      /traceId must be a non-zero 32-character hex id/,
    );
    expect(() => normalizeTraceContext({ ...base, traceId: "0".repeat(32) })).toThrowError(
      /traceId must be a non-zero 32-character hex id/,
    );
    expect(() => normalizeTraceContext({ ...base, spanId: "0".repeat(16) })).toThrowError(
      /spanId must be a non-zero 16-character hex id/,
    );
    expect(() => normalizeTraceContext({ ...base, runId: "not-a-uuid" })).toThrowError(
      /runId must be a UUID/,
    );
    expect(() =>
      normalizeTraceContext({ ...base, traceId: OTHER_TRACE, parentSpanId: SPAN }),
    ).toThrowError(/cannot be its own parent/);
    expect(() => normalizeTraceContext({ ...base, parentRunId: RUN })).toThrowError(
      /A run cannot be its own parent/,
    );
  });

  it("rejects a child run reusing the parent run id", () => {
    const parent = createTraceContext({ runId: ROOT, rootRunId: ROOT });
    expect(() => createChildRunContext(parent, ROOT)).toThrowError(
      /A child run must have a different runId/,
    );
  });

  it("rejects a non-root run without a parent run id", () => {
    expect(() => createTraceContext({ runId: RUN, rootRunId: ROOT })).toThrowError(
      /A root run must have runId equal to rootRunId/,
    );
    expect(() =>
      normalizeTraceContext({
        traceId: TRACE,
        spanId: SPAN,
        runId: RUN,
        rootRunId: ROOT,
      }),
    ).toThrowError(/A root run must have runId equal to rootRunId/);
  });
});
