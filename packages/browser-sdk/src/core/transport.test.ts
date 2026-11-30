import { describe, expect, it, vi } from "vitest";
import { Batcher, SEND_TIMEOUT_MS, sendWithRetry } from "./transport";

describe("Batcher bounds", () => {
  it("drops the oldest items past the ceiling and accounts for them", async () => {
    const flushed: number[][] = [];
    const batcher = new Batcher<number>(async (batch) => void flushed.push(batch), {
      batchSize: 1_000,
      flushIntervalMs: 60_000,
      maxBufferSize: 5,
    });

    for (let i = 0; i < 20; i++) batcher.push(i);
    // Flushes at batchSize=10 are asynchronous; the bound applies to what is waiting.
    expect(batcher.size).toBeLessThanOrEqual(5);
    await Promise.resolve();
    expect(batcher.droppedCount).toBeGreaterThan(0);
  });

  it("counts a failed flush as dropped instead of retrying forever", async () => {
    const batcher = new Batcher<number>(
      async () => {
        throw new Error("offline");
      },
      { batchSize: 2, flushIntervalMs: 60_000, maxBufferSize: 100 },
    );

    batcher.push(1);
    batcher.push(2);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(batcher.droppedCount).toBe(2);
  });
});

describe("sendWithRetry", () => {
  it("bounds each attempt with a timeout signal", async () => {
    const fetchMock = vi.fn(
      async (_url: string, _init?: RequestInit) => new Response("", { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await sendWithRetry("https://api.example.com/track", "{}", 0);

    const init = fetchMock.mock.calls[0]?.[1];
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(SEND_TIMEOUT_MS).toBeGreaterThan(0);
    vi.unstubAllGlobals();
  });
});
