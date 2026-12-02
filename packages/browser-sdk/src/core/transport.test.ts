import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Batcher, SEND_TIMEOUT_MS, sendWithRetry } from "./transport";

describe("Batcher", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("flushes when the buffer reaches the batch size", async () => {
    const sent: string[][] = [];
    const batcher = new Batcher<string>(
      async (batch) => {
        sent.push(batch);
      },
      { batchSize: 2, flushIntervalMs: 1_000 },
    );

    batcher.push("a");
    expect(sent).toHaveLength(0);
    batcher.push("b");
    await vi.advanceTimersByTimeAsync(0);

    expect(sent).toEqual([["a", "b"]]);
    expect(batcher.size).toBe(0);
  });

  it("flushes a partial batch on the timer", async () => {
    const sent: string[][] = [];
    const batcher = new Batcher<string>(
      async (batch) => {
        sent.push(batch);
      },
      { batchSize: 10, flushIntervalMs: 500 },
    );

    batcher.push("only");
    await vi.advanceTimersByTimeAsync(500);

    expect(sent).toEqual([["only"]]);
  });

  it("drops the oldest items past the buffer ceiling and counts them", () => {
    const batcher = new Batcher<number>(async () => undefined, {
      batchSize: 100,
      maxBufferSize: 3,
      flushIntervalMs: 10_000,
    });

    for (const n of [1, 2, 3, 4, 5]) batcher.push(n);

    expect(batcher.size).toBe(3);
    expect(batcher.droppedCount).toBe(2);
  });

  it("counts a failed flush as dropped rather than retrying forever", async () => {
    const batcher = new Batcher<string>(
      async () => {
        throw new Error("endpoint down");
      },
      { batchSize: 1, flushIntervalMs: 1_000 },
    );

    batcher.push("a");
    await vi.advanceTimersByTimeAsync(0);

    expect(batcher.droppedCount).toBe(1);
    expect(batcher.size).toBe(0);
  });

  it("does nothing when flushed empty", async () => {
    const onFlush = vi.fn(async () => undefined);
    const batcher = new Batcher<string>(onFlush, {});

    await batcher.flush();

    expect(onFlush).not.toHaveBeenCalled();
  });
});

describe("sendWithRetry", () => {
  it("makes maxRetries + 1 attempts and never throws", async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error("network down");
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(sendWithRetry("http://x/api", "{}", 2)).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("stops after the first success", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    await sendWithRetry("http://x/api", "{}", 3);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("retries a non-ok response up to the budget", async () => {
    const fetchMock = vi.fn(async () => new Response("nope", { status: 503 }));
    vi.stubGlobal("fetch", fetchMock);

    await sendWithRetry("http://x/api", "{}", 1);

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("keeps a bounded request timeout", () => {
    expect(SEND_TIMEOUT_MS).toBeGreaterThan(0);
    expect(SEND_TIMEOUT_MS).toBeLessThanOrEqual(30_000);
  });
});
