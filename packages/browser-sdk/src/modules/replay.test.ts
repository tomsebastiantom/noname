import { gunzipSync, strFromU8 } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The recorder's chunking and delivery contract, with fake timers.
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
  let lastOptions: Record<string, unknown> | null = null;

  const record = (options: { emit?: (event: Event) => void } & Record<string, unknown>) => {
    lastOptions = options;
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
    lastOptions() {
      return lastOptions;
    },
    reset() {
      emit = null;
      lastOptions = null;
    },
  };
});

vi.mock("rrweb", () => ({ record: rrwebMock.record }));

import { createReplayModule } from "./replay";

type Payload = { sessionId: string; timestamp: number; events: Array<{ type: number }> };

let fetchMock: ReturnType<typeof vi.fn>;
const storage = new Map<string, string>();
const windowListeners = new Map<string, () => void>();

function stubBrowser() {
  vi.stubGlobal("window", {
    location: { href: "http://yoga.localhost/", hostname: "yoga.localhost" },
    addEventListener: vi.fn((type: string, handler: () => void) => {
      if (type === "beforeunload") windowListeners.set("beforeunload", handler);
    }),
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
  // Bun defines a browser-style global Worker; Vitest's Node environment did not. These tests
  // pin the fake-timer contract and assume the synchronous gzip fallback.
  vi.stubGlobal("Worker", undefined);
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => {
      storage.set(key, value);
    },
    removeItem: (key: string) => {
      storage.delete(key);
    },
  });
}

function postedPayloads(): Payload[] {
  return fetchMock.mock.calls.map((call) => {
    const init = call[1] as RequestInit;
    const body = init.body as Uint8Array;
    return JSON.parse(strFromU8(gunzipSync(body))) as Payload;
  });
}

function unload() {
  windowListeners.get("beforeunload")?.();
}

beforeEach(() => {
  vi.useFakeTimers();
  storage.clear();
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
    replay.dispose();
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
    replay.dispose();
  });

  it("sends a >64 KiB chunk with a single acknowledged request and no keepalive", async () => {
    // The Fetch spec caps a keepalive body at 64 KiB; a gzipped full snapshot routinely exceeds that. A keepalive'd send would
    // fail with a network error and the chunk would be dropped after the retries — the *normal* case failing.
    const replay = await createReplayModule(
      "/api/analytics/replay",
      () => "session-big",
      1,
      true,
      30_000,
      () => ({ Authorization: "Bearer test-token" }),
    );

    // Incompressible-ish payload: random hex, so gzip stays well above 64 KiB.
    const noisy = Array.from({ length: 200_000 }, () =>
      Math.floor(Math.random() * 16).toString(16),
    ).join("");
    rrwebMock.emit({ type: 3, timestamp: Date.now(), data: { source: 0, noisy } });

    await vi.advanceTimersByTimeAsync(31_000);
    await vi.advanceTimersByTimeAsync(1_000);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(init.keepalive).toBeUndefined();
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer test-token");
    const rawBody = init.body as Uint8Array;
    expect(rawBody.byteLength).toBeGreaterThan(64 * 1024);
    expect(postedPayloads()[0]?.events.some((event) => event.type === 3)).toBe(true);
    expect(replay.diagnostics().droppedEvents).toBe(0);
    replay.dispose();
  });
});

describe("replay recorder unload delivery", () => {
  it("beacons gzipped bytes on unload and keeps a chunk the beacon refused for the next page load", async () => {
    const beacon = vi.fn((_url: string, _blob: Blob) => false);
    vi.stubGlobal("navigator", { sendBeacon: beacon });

    // The endpoint never answers the live send, so the chunk is still in the outbox at unload and no retry races the assertions.
    fetchMock = vi.fn(() => new Promise(() => {}));
    vi.stubGlobal("fetch", fetchMock);

    const first = await createReplayModule(
      "/api/analytics/replay",
      () => "session-unload",
      1,
      true,
      30_000,
    );
    for (let second = 0; second < 31; second += 1) {
      await vi.advanceTimersByTimeAsync(1_000);
      rrwebMock.emit({ type: 3, timestamp: Date.now(), data: { source: 0 } });
    }
    await vi.advanceTimersByTimeAsync(2_000);

    unload();

    // The beacon carried gzipped bytes (a JSON body over 64 KiB is refused), and its `false` answer was honoured.
    expect(beacon).toHaveBeenCalled();
    const beaconBody = beacon.mock.calls[0]?.[1] as Blob;
    expect(beaconBody.type).toBe("application/gzip");
    expect(first.diagnostics().persistedChunks).toBeGreaterThanOrEqual(1);
    first.dispose();

    // The next page load adopts the refused chunk(s) — the sealed one plus whatever was buffered at unload — and delivers them
    // with the acknowledged transport, in order, without duplicating anything.
    rrwebMock.reset();
    fetchMock = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    const second = await createReplayModule(
      "/api/analytics/replay",
      () => "session-unload",
      1,
      true,
      30_000,
    );
    await vi.advanceTimersByTimeAsync(1_000);

    const delivered = postedPayloads();
    expect(delivered.length).toBeGreaterThanOrEqual(1);
    for (const payload of delivered) {
      expect(payload.sessionId).toBe("session-unload");
      expect(payload.events[0]?.type).toBe(4);
      expect(payload.events[1]?.type).toBe(2);
    }
    // The recording's incremental events survived the page: 31 of them were emitted, none vanished.
    const incremental = delivered.reduce(
      (sum, payload) => sum + payload.events.filter((event) => event.type === 3).length,
      0,
    );
    expect(incremental).toBe(31);
    expect(second.diagnostics().persistedChunks).toBe(0);
    expect(storage.size).toBe(0);
  });
});

describe("replay recorder masking", () => {
  it("passes explicit mask options, including hidden/file, instead of rrweb's maskAllInputs list", async () => {
    const replay = await createReplayModule(
      "/api/analytics/replay",
      () => "session-mask",
      1,
      true,
      30_000,
    );

    expect(rrwebMock.lastOptions()).toMatchObject({
      maskAllInputs: false,
      maskInputOptions: expect.objectContaining({
        text: true,
        password: true,
        hidden: true,
        file: true,
      }),
    });
    replay.dispose();
    rrwebMock.reset();

    const passwordOnly = await createReplayModule(
      "/api/analytics/replay",
      () => "session-mask",
      1,
      false,
      30_000,
    );
    expect(rrwebMock.lastOptions()).toMatchObject({
      maskAllInputs: false,
      maskInputOptions: { password: true },
    });
    passwordOnly.dispose();
  });
});

describe("replay recorder teardown", () => {
  it("removes its visibility listener on dispose so a destroyed recorder cannot restart", async () => {
    const replay = await createReplayModule(
      "/api/analytics/replay",
      () => "session-3",
      1,
      true,
      30_000,
    );
    replay.dispose();

    expect(document.removeEventListener).toHaveBeenCalledWith(
      "visibilitychange",
      expect.any(Function),
    );
  });
});
