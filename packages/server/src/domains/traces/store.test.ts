import { describe, expect, it, vi } from "vitest";
import { createChildRunContext, createChildSpanContext, createTraceContext } from "./context";
import { createTraceStore } from "./store";
import type { TraceObservation, TraceSink } from "./types";

const RUN = "11111111-1111-4111-8111-111111111111";
const CHILD_RUN = "22222222-2222-4222-8222-222222222222";
const APPROVAL = "33333333-3333-4333-8333-333333333333";
const ROOT_TRACE = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

function makeClock(start: string) {
  const state = { current: new Date(start) };
  return {
    now: () => new Date(state.current.getTime()),
    set: (iso: string) => {
      state.current = new Date(iso);
    },
  };
}

function makeSink() {
  const append = vi.fn(async (_observations: readonly TraceObservation[]) => {});
  return { sink: { append } satisfies TraceSink, append };
}

function rootContext() {
  return createTraceContext({ runId: RUN, rootRunId: RUN });
}

describe("trace span construction", () => {
  it("builds a run span with real start/end timestamps and policy fields", async () => {
    const clock = makeClock("2026-12-19T12:00:00.000Z");
    const { sink } = makeSink();
    const store = createTraceStore({
      sink,
      clock: clock.now,
      batchSize: 50,
      flushIntervalMs: 0,
    });
    const context = rootContext();
    const handle = store.startSpan({
      orgId: "org-1",
      context,
      kind: "run",
      name: "  run  ",
    });

    expect(handle.startedAt).toEqual(new Date("2026-12-19T12:00:00.000Z"));
    expect(handle.kind).toBe("run");
    expect(handle.context).toEqual(context);
    clock.set("2026-12-19T12:00:01.500Z");
    const observation = await handle.end({ status: "ok" });

    expect(observation).toMatchObject({
      schemaVersion: 1,
      orgId: "org-1",
      traceId: context.traceId,
      spanId: context.spanId,
      parentSpanId: null,
      runId: RUN,
      rootRunId: RUN,
      parentRunId: null,
      kind: "run",
      name: "run",
      status: "ok",
      attempt: 1,
      maxAttempts: null,
      retryOfSpanId: null,
      redactionMode: "redacted",
      retentionPolicy: "default",
      retentionDays: 30,
      metadataJson: "{}",
      approvalId: null,
      approvalDecision: null,
      toolCallId: null,
    });
    expect(observation.startedAt).toEqual(new Date("2026-12-19T12:00:00.000Z"));
    expect(observation.endedAt).toEqual(new Date("2026-12-19T12:00:01.500Z"));
    expect(observation.durationMs).toBe(1500);
    expect(observation.expiresAt).toEqual(new Date("2027-01-18T12:00:01.500Z"));
    expect(observation.usage.unknownFields).toHaveLength(6);
    expect(observation.usage.costUnknown).toBe(true);
    expect(observation.args).toEqual({
      inlineJson: "null",
      ref: null,
      sha256: null,
      bytes: null,
    });
    expect(observation.result.inlineJson).toBe("null");
    expect(observation.error).toBeNull();
    expect(store.pendingCount()).toBe(1);

    const ref = handle.ref();
    expect(ref).toEqual({
      orgId: "org-1",
      context,
      kind: "run",
      startedAt: "2026-12-19T12:00:00.000Z",
      attributes: expect.objectContaining({ name: "run", attempt: 1 }),
    });
    expect(JSON.parse(JSON.stringify(ref))).toEqual(ref);
  });

  it("parents step spans and child-run root spans through the context", async () => {
    const clock = makeClock("2026-12-19T12:00:00.000Z");
    const { sink } = makeSink();
    const store = createTraceStore({
      sink,
      clock: clock.now,
      batchSize: 50,
      flushIntervalMs: 0,
    });
    const root = store.startSpan({ orgId: "org-1", context: rootContext(), kind: "run" });
    const stepContext = createChildSpanContext(root.context);
    const step = store.startSpan({ orgId: "org-1", context: stepContext, kind: "step" });
    clock.set("2026-12-19T12:00:02.000Z");
    const stepObservation = await step.end();
    expect(stepObservation.parentSpanId).toBe(root.context.spanId);
    expect(stepObservation.traceId).toBe(root.context.traceId);
    expect(stepObservation.runId).toBe(RUN);

    const childRunContext = createChildRunContext(root.context, CHILD_RUN);
    const childRun = store.startSpan({
      orgId: "org-1",
      context: childRunContext,
      kind: "run",
    });
    clock.set("2026-12-19T12:00:03.000Z");
    const childObservation = await childRun.end();
    expect(childObservation.traceId).toBe(root.context.traceId);
    expect(childObservation.rootRunId).toBe(RUN);
    expect(childObservation.runId).toBe(CHILD_RUN);
    expect(childObservation.parentRunId).toBe(RUN);
    expect(childObservation.parentSpanId).toBe(root.context.spanId);
  });

  it("requires model, tool and approval identity before writing a row", async () => {
    const clock = makeClock("2026-12-19T12:00:00.000Z");
    const { sink } = makeSink();
    const store = createTraceStore({
      sink,
      clock: clock.now,
      batchSize: 50,
      flushIntervalMs: 0,
    });
    const model = store.startSpan({
      orgId: "org-1",
      context: rootContext(),
      kind: "model_attempt",
    });
    const modelObservation = await model.end({
      provider: "openai",
      model: "gpt-x",
      promptHash: "hash",
      promptVersion: "v3",
      usage: { input: 10, output: 5, total: 15, cacheRead: 2 },
      finishReason: "stop",
      stopReason: "model_finished",
      status: "ok",
    });
    expect(modelObservation).toMatchObject({
      provider: "openai",
      model: "gpt-x",
      promptHash: "hash",
      promptVersion: "v3",
      finishReason: "stop",
      stopReason: "model_finished",
    });
    expect(modelObservation.usage).toMatchObject({ input: 10, output: 5, total: 15, cacheRead: 2 });
    expect(modelObservation.usage.unknownFields).toEqual(["cacheWrite", "reasoning"]);

    const modelMissing = store.startSpan({
      orgId: "org-1",
      context: rootContext(),
      kind: "model_attempt",
    });
    await expect(modelMissing.end({ model: "gpt-x" })).rejects.toMatchObject({
      code: "TRACE_SPAN_FIELD_REQUIRED",
    });

    const tool = store.startSpan({
      orgId: "org-1",
      context: rootContext(),
      kind: "tool_call",
    });
    const toolObservation = await tool.end({
      toolName: "documents.update",
      toolVersion: "1.2.0",
      toolCallId: "call_123",
      capabilityId: "documents.update",
      grantId: "grant-1",
      approvalId: APPROVAL,
      idempotencyKey: "idem-1",
      args: { password: "secret", title: "Hi" },
      result: { ok: true },
      status: "ok",
    });
    expect(toolObservation).toMatchObject({
      toolName: "documents.update",
      toolVersion: "1.2.0",
      toolCallId: "call_123",
      capabilityId: "documents.update",
      grantId: "grant-1",
      approvalId: APPROVAL,
      idempotencyKey: "idem-1",
    });
    expect(JSON.parse(toolObservation.args.inlineJson)).toEqual({
      password: "[REDACTED]",
      title: "Hi",
    });
    expect(toolObservation.args.sha256).toMatch(/^[0-9a-f]{64}$/);

    const approval = store.startSpan({
      orgId: "org-1",
      context: rootContext(),
      kind: "approval",
      approvalId: APPROVAL,
      toolCallId: "call_123",
    });
    const approvalObservation = await approval.end({
      approvalDecision: "approved",
      status: "ok",
    });
    expect(approvalObservation.approvalDecision).toBe("approved");

    const approvalMissing = store.startSpan({
      orgId: "org-1",
      context: rootContext(),
      kind: "approval",
    });
    await expect(approvalMissing.end({ status: "ok" })).rejects.toMatchObject({
      code: "TRACE_SPAN_FIELD_REQUIRED",
    });

    const missingToolCall = store.startSpan({
      orgId: "org-1",
      context: rootContext(),
      kind: "approval",
      approvalId: APPROVAL,
    });
    await expect(missingToolCall.end({ status: "ok" })).rejects.toMatchObject({
      code: "TRACE_SPAN_FIELD_REQUIRED",
    });

    const wrongKind = store.startSpan({
      orgId: "org-1",
      context: rootContext(),
      kind: "step",
    });
    await expect(wrongKind.end({ approvalDecision: "approved" })).rejects.toMatchObject({
      code: "TRACE_INVALID_APPROVAL_DECISION",
    });
  });

  it("keeps a span open after a rejected close so the caller can fix it and retry", async () => {
    const clock = makeClock("2026-12-19T12:00:00.000Z");
    const { sink } = makeSink();
    const store = createTraceStore({
      sink,
      clock: clock.now,
      batchSize: 50,
      flushIntervalMs: 0,
    });
    const handle = store.startSpan({
      orgId: "org-1",
      context: rootContext(),
      kind: "model_attempt",
    });

    await expect(handle.end({ model: "gpt-x" })).rejects.toMatchObject({
      code: "TRACE_SPAN_FIELD_REQUIRED",
    });
    expect(store.pendingCount()).toBe(0);

    clock.set("2026-12-19T12:00:02.000Z");
    const observation = await handle.end({
      provider: "openai",
      model: "gpt-x",
      status: "ok",
    });
    expect(observation.provider).toBe("openai");
    expect(observation.durationMs).toBe(2000);
    expect(store.pendingCount()).toBe(1);
    await expect(handle.end()).rejects.toMatchObject({ code: "TRACE_SPAN_ALREADY_CLOSED" });
  });

  it("rejects opening the same span id twice in one store", async () => {
    const clock = makeClock("2026-12-19T12:00:00.000Z");
    const { sink } = makeSink();
    const store = createTraceStore({ sink, clock: clock.now, flushIntervalMs: 0 });
    const context = rootContext();
    const first = store.startSpan({ orgId: "org-1", context, kind: "step" });

    expect(() => store.startSpan({ orgId: "org-1", context, kind: "step" })).toThrowError(
      /already open/,
    );
    await first.end();
  });

  it("rejects double close, foreign handles and use after close", async () => {
    const clock = makeClock("2026-12-19T12:00:00.000Z");
    const { sink } = makeSink();
    const store = createTraceStore({
      sink,
      clock: clock.now,
      batchSize: 50,
      flushIntervalMs: 0,
    });
    const handle = store.startSpan({ orgId: "org-1", context: rootContext(), kind: "step" });
    await handle.end();
    await expect(handle.end()).rejects.toMatchObject({ code: "TRACE_SPAN_ALREADY_CLOSED" });

    const otherSink = makeSink();
    const otherStore = createTraceStore({
      sink: otherSink.sink,
      clock: clock.now,
      flushIntervalMs: 0,
    });
    await expect(otherStore.endSpan(handle)).rejects.toMatchObject({
      code: "TRACE_SPAN_UNKNOWN_HANDLE",
    });

    const pendingHandle = store.startSpan({
      orgId: "org-1",
      context: rootContext(),
      kind: "step",
    });
    await store.close();
    expect(() =>
      store.startSpan({ orgId: "org-1", context: rootContext(), kind: "step" }),
    ).toThrowError(/Trace store is closed/);
    await expect(pendingHandle.end()).rejects.toMatchObject({ code: "TRACE_STORE_CLOSED" });
    await expect(store.flush()).resolves.toBeUndefined();
    await store.close();
  });

  it("clamps a backwards wall clock so duration cannot be negative", async () => {
    const clock = makeClock("2026-12-19T12:00:00.500Z");
    const { sink } = makeSink();
    const store = createTraceStore({
      sink,
      clock: clock.now,
      flushIntervalMs: 0,
    });
    const handle = store.startSpan({ orgId: "org-1", context: rootContext(), kind: "step" });
    clock.set("2026-12-19T11:59:59.000Z");
    const observation = await handle.end();
    expect(observation.durationMs).toBe(0);
    expect(observation.endedAt).toEqual(observation.startedAt);
  });

  it("treats an empty error string as no error when choosing the status", async () => {
    const clock = makeClock("2026-12-19T12:00:00.000Z");
    const { sink } = makeSink();
    const store = createTraceStore({ sink, clock: clock.now, flushIntervalMs: 0 });
    const observation = await store
      .startSpan({ orgId: "org-1", context: rootContext(), kind: "step" })
      .end({ error: "" });
    expect(observation.status).toBe("ok");
    expect(observation.error).toBeNull();
  });

  it("resumes a persisted span ref in another store with its real start time and identity", async () => {
    const clockA = makeClock("2026-12-19T12:00:00.000Z");
    const sinkA = makeSink();
    const storeA = createTraceStore({
      sink: sinkA.sink,
      clock: clockA.now,
      flushIntervalMs: 0,
    });
    const context = rootContext();
    const handle = storeA.startSpan({
      orgId: "org-1",
      context,
      kind: "model_attempt",
      provider: "anthropic",
      model: "claude-x",
      promptHash: "abc",
      promptVersion: "v1",
      attempt: 2,
      maxAttempts: 3,
    });
    const persisted = JSON.parse(JSON.stringify(handle.ref()));

    const clockB = makeClock("2026-12-19T12:00:05.000Z");
    const sinkB = makeSink();
    const storeB = createTraceStore({
      sink: sinkB.sink,
      clock: clockB.now,
      flushIntervalMs: 0,
    });
    const resumed = storeB.resumeSpan(persisted);
    expect(storeB.resumeSpan(persisted)).toBe(resumed);
    expect(resumed.startedAt).toEqual(new Date("2026-12-19T12:00:00.000Z"));
    clockB.set("2026-12-19T12:00:07.000Z");
    const observation = await resumed.end({
      usage: { input: 10, output: 2 },
      finishReason: "tool-calls",
      status: "ok",
    });
    expect(observation).toMatchObject({
      provider: "anthropic",
      model: "claude-x",
      promptHash: "abc",
      promptVersion: "v1",
      attempt: 2,
      maxAttempts: 3,
      traceId: context.traceId,
      spanId: context.spanId,
    });
    expect(observation.startedAt).toEqual(new Date("2026-12-19T12:00:00.000Z"));
    expect(observation.endedAt).toEqual(new Date("2026-12-19T12:00:07.000Z"));
    expect(observation.durationMs).toBe(7000);
    await expect(resumed.end()).rejects.toMatchObject({ code: "TRACE_SPAN_ALREADY_CLOSED" });
  });

  it("applies the per-org policy to payload content", async () => {
    const clock = makeClock("2026-12-19T12:00:00.000Z");
    const { sink } = makeSink();
    const store = createTraceStore({
      sink,
      clock: clock.now,
      flushIntervalMs: 0,
      policy: (orgId) => (orgId === "org-raw" ? { mode: "full" } : { mode: "redacted" }),
    });
    const redacted = await store
      .startSpan({ orgId: "org-safe", context: rootContext(), kind: "tool_call", toolName: "x" })
      .end({ args: { password: "secret" } });
    const full = await store
      .startSpan({ orgId: "org-raw", context: rootContext(), kind: "tool_call", toolName: "x" })
      .end({ args: { password: "secret" } });

    expect(JSON.parse(redacted.args.inlineJson)).toEqual({ password: "[REDACTED]" });
    expect(JSON.parse(full.args.inlineJson)).toEqual({ password: "secret" });
    expect(redacted.redactionMode).toBe("redacted");
    expect(full.redactionMode).toBe("full");
  });

  it("resumes by ref after the original handle was dropped and writes exactly one row", async () => {
    const clock = makeClock("2026-12-19T12:00:00.000Z");
    const append = vi.fn(async (_observations: readonly TraceObservation[]) => {});
    const store = createTraceStore({
      sink: { append } satisfies TraceSink,
      clock: clock.now,
      batchSize: 50,
      flushIntervalMs: 0,
    });
    const ref = (() => {
      const handle = store.startSpan({
        orgId: "org-1",
        context: rootContext(),
        kind: "step",
        name: "parked",
      });
      return handle.ref();
    })();

    // The WeakRef may still be dereferenceable because GC has not run yet; resume must adopt the
    // open state rather than reject it.
    const resumed = store.resumeSpan(ref);
    expect(resumed.ref()).toEqual(ref);
    clock.set("2026-12-19T12:00:05.000Z");
    const observation = await resumed.end();
    expect(observation).toMatchObject({ name: "parked", durationMs: 5000, status: "ok" });
    await store.flush();

    expect(append).toHaveBeenCalledTimes(1);
    const batch = append.mock.calls[0] as [readonly TraceObservation[]] | undefined;
    expect(batch?.[0]).toEqual([observation]);
    expect(store.pendingCount()).toBe(0);
  });

  it("returns the same open handle for repeated resume while open", async () => {
    const clock = makeClock("2026-12-19T12:00:00.000Z");
    const { sink } = makeSink();
    const store = createTraceStore({ sink, clock: clock.now, flushIntervalMs: 0 });
    const handle = store.startSpan({
      orgId: "org-1",
      context: rootContext(),
      kind: "step",
      name: "parked",
    });
    const ref = handle.ref();

    const first = store.resumeSpan(ref);
    const second = store.resumeSpan(ref);
    expect(first).toBe(handle);
    expect(second).toBe(handle);
    await first.end();
    await expect(second.end()).rejects.toMatchObject({ code: "TRACE_SPAN_ALREADY_CLOSED" });
  });

  it("rejects a resume ref that does not match the open span", () => {
    const clock = makeClock("2026-12-19T12:00:00.000Z");
    const { sink } = makeSink();
    const store = createTraceStore({ sink, clock: clock.now, flushIntervalMs: 0 });
    const handle = store.startSpan({
      orgId: "org-1",
      context: rootContext(),
      kind: "step",
      name: "parked",
    });
    const ref = handle.ref();
    const mismatched = {
      ...ref,
      attributes: { ...ref.attributes, name: "other" },
    };

    expect(() => store.resumeSpan(mismatched)).toThrowError(/does not match the open span/);
  });

  it("validates attempts and unknown kinds at the boundary", () => {
    const clock = makeClock("2026-12-19T12:00:00.000Z");
    const { sink } = makeSink();
    const store = createTraceStore({ sink, clock: clock.now, flushIntervalMs: 0 });
    const context = rootContext();
    expect(() =>
      store.startSpan({
        orgId: "org-1",
        context,
        kind: "model_attempt",
        attempt: 3,
        maxAttempts: 2,
      }),
    ).toThrowError(/maxAttempts cannot be less than attempt/);
    expect(() => store.startSpan({ orgId: "org-1", context, kind: "nope" as never })).toThrowError(
      /Unknown trace span kind/,
    );
    expect(() => store.startSpan({ orgId: "  ", context, kind: "run" })).toThrowError(
      /orgId must be/,
    );
    expect(store.pendingCount()).toBe(0);
  });

  it("starts a trace with an explicit trace id and parent span for continuation", async () => {
    const clock = makeClock("2026-12-19T12:00:00.000Z");
    const { sink } = makeSink();
    const store = createTraceStore({ sink, clock: clock.now, flushIntervalMs: 0 });
    const context = createTraceContext({
      runId: RUN,
      rootRunId: RUN,
      traceId: ROOT_TRACE,
      parentSpanId: "2222222222222222",
    });
    const observation = await store.startSpan({ orgId: "org-1", context, kind: "step" }).end();
    expect(observation.traceId).toBe(ROOT_TRACE);
    expect(observation.parentSpanId).toBe("2222222222222222");
  });
});
