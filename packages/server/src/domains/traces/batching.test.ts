import { afterEach, describe, expect, it, vi } from "vitest";
import { createTraceContext } from "./context";
import { createTraceStore } from "./store";
import type { TraceObservation, TracePayloadRef, TraceSink } from "./types";

const RUN = "11111111-1111-4111-8111-111111111111";
const TRACE = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

function clockAt(iso: string) {
  return () => new Date(iso);
}

function context() {
  return createTraceContext({ runId: RUN, rootRunId: RUN, traceId: TRACE });
}

async function endStep(store: ReturnType<typeof createTraceStore>): Promise<TraceObservation> {
  const handle = store.startSpan({ orgId: "org-1", context: context(), kind: "step" });
  return handle.end();
}

afterEach(() => {
  vi.useRealTimers();
});

describe("trace store batching", () => {
  it("flushes one batched append per batch, not one per span", async () => {
    const append = vi.fn(async (_observations: readonly TraceObservation[]) => {});
    const store = createTraceStore({
      sink: { append } satisfies TraceSink,
      clock: clockAt("2026-12-19T12:00:00.000Z"),
      batchSize: 2,
      flushIntervalMs: 0,
    });

    await endStep(store);
    expect(store.pendingCount()).toBe(1);
    await endStep(store);

    await store.flush();
    expect(append).toHaveBeenCalledTimes(1);
    const firstBatch = append.mock.calls[0] as [readonly TraceObservation[]] | undefined;
    expect(firstBatch?.[0].length).toBe(2);
    expect(store.pendingCount()).toBe(0);

    await endStep(store);
    await store.flush();
    expect(append).toHaveBeenCalledTimes(2);
    const secondBatch = append.mock.calls[1] as [readonly TraceObservation[]] | undefined;
    expect(secondBatch?.[0].length).toBe(1);
  });

  it("does not write anything for an empty flush", async () => {
    const append = vi.fn(async (_observations: readonly TraceObservation[]) => {});
    const store = createTraceStore({
      sink: { append } satisfies TraceSink,
      clock: clockAt("2026-12-19T12:00:00.000Z"),
      flushIntervalMs: 0,
    });
    await store.flush();
    expect(append).not.toHaveBeenCalled();
  });

  it("keeps a failed batch buffered and retries it on the next flush", async () => {
    const append = vi
      .fn(async (_observations: readonly TraceObservation[]) => {})
      .mockRejectedValueOnce(new Error("clickhouse down"));
    const errors = vi.fn();
    const store = createTraceStore({
      sink: { append } satisfies TraceSink,
      clock: clockAt("2026-12-19T12:00:00.000Z"),
      batchSize: 100,
      flushIntervalMs: 0,
      onError: errors,
    });

    const observation = await endStep(store);
    await expect(store.flush()).rejects.toThrow("clickhouse down");
    expect(store.pendingCount()).toBe(1);

    await store.flush();
    expect(append).toHaveBeenCalledTimes(2);
    const retried = append.mock.calls[1]?.[0] as readonly TraceObservation[];
    expect(retried).toEqual([observation]);
    expect(store.pendingCount()).toBe(0);
    // Explicit flush propagates; the caller decides whether to report it.
    expect(errors).not.toHaveBeenCalled();
  });

  it("reports a background flush failure and retries it later", async () => {
    const append = vi
      .fn(async (_observations: readonly TraceObservation[]) => {})
      .mockRejectedValueOnce(new Error("clickhouse down"));
    const errors = vi.fn();
    const store = createTraceStore({
      sink: { append } satisfies TraceSink,
      clock: clockAt("2026-12-19T12:00:00.000Z"),
      batchSize: 1,
      flushIntervalMs: 0,
      onError: errors,
    });

    await endStep(store);
    await vi.waitFor(() => {
      expect(errors).toHaveBeenCalledTimes(1);
    });
    expect(errors.mock.calls[0]?.[0]).toMatchObject({ operation: "flush" });
    expect(store.pendingCount()).toBe(1);

    await store.flush();
    expect(append).toHaveBeenCalledTimes(2);
    expect(store.pendingCount()).toBe(0);
  });

  it("flushes the buffer on the interval timer", async () => {
    vi.useFakeTimers();
    const append = vi.fn(async (_observations: readonly TraceObservation[]) => {});
    const store = createTraceStore({
      sink: { append } satisfies TraceSink,
      clock: clockAt("2026-12-19T12:00:00.000Z"),
      batchSize: 100,
      flushIntervalMs: 50,
    });
    await endStep(store);
    expect(append).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60);
    expect(append).toHaveBeenCalledTimes(1);
    expect(store.pendingCount()).toBe(0);
    await store.close();
  });

  it("close waits for an in-flight write and then flushes a buffered span", async () => {
    let releaseFirst!: () => void;
    let releaseSecond!: () => void;
    const firstWrite = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const secondWrite = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });
    let calls = 0;
    const append = vi.fn(async (_observations: readonly TraceObservation[]) => {
      calls += 1;
      if (calls === 1) await firstWrite;
      if (calls === 2) await secondWrite;
    });
    const store = createTraceStore({
      sink: { append } satisfies TraceSink,
      clock: clockAt("2026-12-19T12:00:00.000Z"),
      batchSize: 1,
      flushIntervalMs: 0,
    });

    await endStep(store); // starts append1 and holds it
    await endStep(store); // buffered; its auto-flush waits for append1
    const closing = store.close();
    let settled = false;
    void closing.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    releaseFirst();
    // append2 must actually start while close is still pending, and stay held.
    await vi.waitFor(() => expect(append).toHaveBeenCalledTimes(2));
    await Promise.resolve();
    expect(settled).toBe(false);
    releaseSecond();
    await closing;

    expect(settled).toBe(true);
    expect(append).toHaveBeenCalledTimes(2);
    const secondBatch = append.mock.calls[1] as [readonly TraceObservation[]] | undefined;
    expect(secondBatch?.[0].length).toBe(1);
    expect(store.pendingCount()).toBe(0);
  });

  it("makes concurrent flush callers wait for every queued batch", async () => {
    let releaseFirst!: () => void;
    let releaseSecond!: () => void;
    const firstWrite = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const secondWrite = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });
    let calls = 0;
    const append = vi.fn(async (_observations: readonly TraceObservation[]) => {
      calls += 1;
      if (calls === 1) await firstWrite;
      if (calls === 2) await secondWrite;
    });
    const store = createTraceStore({
      sink: { append } satisfies TraceSink,
      clock: clockAt("2026-12-19T12:00:00.000Z"),
      // Batch size 1 makes endStep trigger background flushes as well as the explicit waiters.
      batchSize: 1,
      flushIntervalMs: 0,
    });

    const first = await endStep(store); // background append1 is in flight
    const second = await endStep(store); // auto-trigger waiter queues behind append1
    const explicitFlush = store.flush(); // explicit waiter also queues behind append1
    let explicitSettled = false;
    void explicitFlush.then(
      () => {
        explicitSettled = true;
      },
      () => {
        explicitSettled = true;
      },
    );
    releaseFirst();
    // append2 is started by one waiter and held; the other waiter (and the auto-trigger) must
    // still be waiting rather than resolving with the batch still in flight.
    await vi.waitFor(() => expect(append).toHaveBeenCalledTimes(2));
    await Promise.resolve();
    expect(explicitSettled).toBe(false);
    releaseSecond();
    await explicitFlush;

    expect(explicitSettled).toBe(true);
    expect(append).toHaveBeenCalledTimes(2);
    const firstBatch = append.mock.calls[0] as [readonly TraceObservation[]] | undefined;
    const secondBatch = append.mock.calls[1] as [readonly TraceObservation[]] | undefined;
    expect(firstBatch?.[0]).toEqual([first]);
    expect(secondBatch?.[0]).toEqual([second]);
    expect(store.pendingCount()).toBe(0);
  });

  it("retries a background flush failure while close waits and reports it once", async () => {
    let rejectFirst!: (cause: Error) => void;
    const firstWrite = new Promise<void>((_resolve, reject) => {
      rejectFirst = reject;
    });
    let calls = 0;
    const append = vi.fn(async (_observations: readonly TraceObservation[]) => {
      calls += 1;
      if (calls === 1) await firstWrite;
    });
    const errors = vi.fn();
    const store = createTraceStore({
      sink: { append } satisfies TraceSink,
      clock: clockAt("2026-12-19T12:00:00.000Z"),
      batchSize: 1,
      flushIntervalMs: 0,
      onError: errors,
    });

    const first = await endStep(store); // background append1 is in flight
    const second = await endStep(store); // buffered; its auto-flush waits
    const closing = store.close();
    rejectFirst(new Error("clickhouse down"));
    await closing;

    expect(errors).toHaveBeenCalledTimes(1);
    expect(errors.mock.calls[0]?.[0]).toMatchObject({ operation: "flush" });
    expect(append).toHaveBeenCalledTimes(2);
    const retriedBatch = append.mock.calls[1] as [readonly TraceObservation[]] | undefined;
    expect(retriedBatch?.[0]).toEqual([first, second]);
    expect(store.pendingCount()).toBe(0);
  });

  it("closes by flushing the remainder and is idempotent", async () => {
    const append = vi.fn(async (_observations: readonly TraceObservation[]) => {});
    const store = createTraceStore({
      sink: { append } satisfies TraceSink,
      clock: clockAt("2026-12-19T12:00:00.000Z"),
      batchSize: 100,
      flushIntervalMs: 0,
    });
    await endStep(store);
    await store.close();
    expect(append).toHaveBeenCalledTimes(1);
    await store.close();
    expect(append).toHaveBeenCalledTimes(1);
    expect(store.pendingCount()).toBe(0);
  });

  it("waits for an in-flight end with an async offload before the final flush", async () => {
    let releaseOffload!: (ref: TracePayloadRef) => void;
    const offloadGate = new Promise<TracePayloadRef>((resolve) => {
      releaseOffload = resolve;
    });
    const append = vi.fn(async (_observations: readonly TraceObservation[]) => {});
    const store = createTraceStore({
      sink: { append } satisfies TraceSink,
      clock: clockAt("2026-12-19T12:00:00.000Z"),
      flushIntervalMs: 0,
      policy: { mode: "reference" },
      offload: async () => offloadGate,
    });
    const handle = store.startSpan({
      orgId: "org-1",
      context: context(),
      kind: "tool_call",
      toolName: "x",
    });
    const ending = handle.end({ args: { a: 1 } });
    const closing = store.close();
    releaseOffload({ storageKey: "blob/1" });
    const [observation] = await Promise.all([ending, closing]);
    expect(observation.args.ref?.storageKey).toBe("blob/1");
    expect(append).toHaveBeenCalledTimes(1);
    const batch = append.mock.calls[0] as [readonly TraceObservation[]] | undefined;
    expect(batch?.[0].length).toBe(1);
    expect(store.pendingCount()).toBe(0);
  });

  it("reports and drops spans that arrive while the buffer is full", async () => {
    let releaseFirstWrite!: () => void;
    const firstWrite = new Promise<void>((resolve) => {
      releaseFirstWrite = resolve;
    });
    let calls = 0;
    const append = vi.fn(async (_observations: readonly TraceObservation[]) => {
      calls += 1;
      if (calls === 1) await firstWrite;
    });
    const errors = vi.fn();
    const store = createTraceStore({
      sink: { append } satisfies TraceSink,
      clock: clockAt("2026-12-19T12:00:00.000Z"),
      batchSize: 2,
      maxBufferedSpans: 2,
      flushIntervalMs: 0,
      onError: errors,
    });

    await endStep(store); // first write starts (held open)
    await endStep(store);
    await endStep(store); // buffered
    await endStep(store); // buffered, triggers a chained flush
    await endStep(store); // buffer is full: dropped and reported
    expect(errors).toHaveBeenCalledWith(
      expect.objectContaining({ operation: "buffer_overflow", spans: 1 }),
    );

    releaseFirstWrite();
    await store.flush();
    expect(append).toHaveBeenCalled();
    const firstBatch = append.mock.calls[0] as [readonly TraceObservation[]] | undefined;
    expect(firstBatch?.[0].length).toBe(2);
    expect(store.pendingCount()).toBe(0);
  });

  it("validates store options", () => {
    const append = vi.fn(async () => {});
    expect(() =>
      createTraceStore({ sink: { append } satisfies TraceSink, batchSize: 0 }),
    ).toThrowError(/batchSize must be a positive integer/);
    expect(() =>
      createTraceStore({ sink: { append } satisfies TraceSink, flushIntervalMs: -1 }),
    ).toThrowError(/flushIntervalMs must be a non-negative integer/);
  });
});
