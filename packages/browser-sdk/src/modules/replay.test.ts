import { gunzipSync, strFromU8 } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The recorder's chunking contract, with fake timers.
 *
 * Parent (`cbdb791a`) behaviour this test pins against: `lastFlushTime` was reset on **every** emitted event, so the
 * `> maxDurationMs` check never became true during an active session; the buffer was pruned to the last 60 s on every event;
 * and a flush only happened on tab hide/unload. Consequences measured in `SESSION-REPLAY-PLAYBACK-FINDINGS.md`: 128 of 582
 * stored chunks held ≤ 2 events, long sessions kept only their last minute, and the first events of a recording were gone.
 *
 * The mock reproduces rrweb 2.x's emission order exactly (verified in `rrweb/dist/rrweb.cjs`): `record()` emits `Meta` (type 4)
 * then `FullSnapshot` (type 2) synchronously, and `record.takeFullSnapshot(isCheckout)` emits that same pair. So a chunk that
 * starts playably here starts playably in a browser.
 */
const rrwebMock = vi.hoisted(() => {
  type Event = { type: number; timestamp: number; data?: unknown };
  const meta = (): Event => ({
    type: 4,
    timestamp: Date.now(),
    data: { href: "http://yoga.localhost/" },
  });
  const fullSnapshot = (): Event => ({ type: 2, timestamp: Date.now(), data: {} });

  let emit: ((event: Event) => void) | null = null;

  const record = (options: { emit?: (event: Event) => void }) => {
    emit = options.emit ?? null;
    // rrweb emits its starting pair from inside record(), synchronously.
    emit?.(meta());
    emit?.(fullSnapshot());
    return () => {
      // stop() must not produce more events.
      emit = null;
    };
  };
  record.takeFullSnapshot = () => {
    emit?.(meta());
    emit?.(fullSnapshot());
  };

  return {
    record,
    emit(event: Event) {
      if (!emit) throw new Error("rrweb is not recording");
      emit(event);
    },
    reset() {
      emit = null;
    },
  };
});

vi.mock("rrweb", () => ({ record: rrwebMock.record }));

import { createReplayModule } from "./replay";

type Payload = { sessionId: string; timestamp: number; events: Array<{ type: number }> };

let fetchMock: ReturnType<typeof vi.fn>;

function stubBrowser() {
  vi.stubGlobal("window", {
    location: { href: "http://yoga.localhost/", hostname: "yoga.localhost" },
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  vi.stubGlobal("document", {
    hidden: false,
    visibilityState: "visible",
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    querySelectorAll: () => [],
  });
  vi.stubGlobal("navigator", { sendBeacon: vi.fn(() => true) });
}

function postedPayloads(): Payload[] {
  return fetchMock.mock.calls.map((call) => {
    const init = call[1] as RequestInit;
    const body = init.body as Uint8Array;
    return JSON.parse(strFromU8(gunzipSync(body))) as Payload;
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  stubBrowser();
  rrwebMock.reset();
  fetchMock = vi.fn(async () => ({ ok: true }));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("replay recorder chunking", () => {
  it("flushes on a timer from the chunk start and starts every chunk with Meta + FullSnapshot (90 s -> 3 chunks)", async () => {
    const replay = await createReplayModule(
      "/api/analytics/replay",
      () => "session-1",
      1,
      true,
      30_000,
    );

    // 90 seconds of continuous activity at 1 event/second: the case the parent never flushed at all.
    for (let second = 0; second < 90; second += 1) {
      await vi.advanceTimersByTimeAsync(1_000);
      rrwebMock.emit({ type: 3, timestamp: Date.now(), data: { source: 0 } });
    }
    await vi.advanceTimersByTimeAsync(1_000);
    replay.stop();
    await vi.advanceTimersByTimeAsync(1_000);

    const payloads = postedPayloads();
    expect(payloads.length).toBeGreaterThanOrEqual(3);

    for (const payload of payloads) {
      // rrweb paints nothing before this pair; a chunk without it is the "blank player" the findings describe.
      expect(payload.events[0]?.type).toBe(4);
      expect(payload.events[1]?.type).toBe(2);
      // No chunk with only the pair: those are the 2-event fragments (128 of 582) the findings measured.
      expect(payload.events.length).toBeGreaterThan(2);
    }

    // Every incremental event is in exactly one chunk — nothing was pruned before it was sent.
    const incremental = payloads.reduce(
      (sum, payload) => sum + payload.events.filter((event) => event.type === 3).length,
      0,
    );
    expect(incremental).toBe(90);
    expect(payloads.every((payload) => payload.sessionId === "session-1")).toBe(true);

    // One fresh Meta per chunk: the boundary is a checkout, not a continuation.
    const metas = payloads.reduce(
      (sum, payload) => sum + payload.events.filter((event) => event.type === 4).length,
      0,
    );
    expect(metas).toBe(payloads.length);
    expect(replay.diagnostics().droppedEvents).toBe(0);
  });

  it("keeps a chunk buffered until the send is acknowledged, then retries it in order", async () => {
    let calls = 0;
    fetchMock = vi.fn(async () => {
      calls += 1;
      // The first two attempts are rejected: the chunk must survive them.
      return { ok: calls >= 3 };
    });
    vi.stubGlobal("fetch", fetchMock);

    const replay = await createReplayModule(
      "/api/analytics/replay",
      () => "session-2",
      1,
      true,
      30_000,
    );

    for (let second = 0; second < 31; second += 1) {
      await vi.advanceTimersByTimeAsync(1_000);
      rrwebMock.emit({ type: 3, timestamp: Date.now(), data: { source: 0 } });
    }
    // Let the retry backoff run its course (1 s, 2 s, 4 s…).
    for (let tick = 0; tick < 6 && calls < 3; tick += 1) {
      await vi.advanceTimersByTimeAsync(5_000);
    }

    expect(calls).toBeGreaterThanOrEqual(3);
    // Every attempt carried the *same* buffered chunk: a rejected send is retried, never replaced or re-chunked.
    const attempts = postedPayloads();
    expect(attempts).toHaveLength(calls);
    for (const payload of attempts) {
      expect(payload.events[0]?.type).toBe(4);
      expect(payload.events[1]?.type).toBe(2);
      // 29 incrementals + the pair: the boundary timer fired at t=30 s, before the 30th second's event.
      expect(payload.events.filter((event) => event.type === 3).length).toBe(29);
    }
    expect(replay.diagnostics().droppedEvents).toBe(0);
  });
});
