import { onUnload } from "../core/lifecycle";
import { gzipReplayPayload } from "../core/replay-compress";
import { sendBeacon } from "../core/transport";
import type { ReplayModule } from "../types";

/**
 * rrweb's chunking rules, and why they are what they are.
 *
 * A chunk is the unit the server stores and the player opens, so a chunk must be independently playable: rrweb paints nothing
 * until it has seen a `Meta` (type 4) and a `FullSnapshot` (type 2), which is why rrweb's own docs say a split recording needs a
 * full snapshot at the start of every part. This recorder therefore seals on a timer measured **from the chunk's start** (the
 * previous code reset the clock on every event, so a busy session never flushed), opens the next chunk with a checkout
 * (`rrweb.record.takeFullSnapshot(true)` emits Meta + FullSnapshot — verified in rrweb 2.x's `takeFullSnapshot`), and keeps a
 * sealed chunk in an outbox until the send is acknowledged. That is the same shape Sentry's replay segmenter and PostHog's
 * chunker use: bounded segments, an explicit snapshot per segment, and a client-side queue with retry.
 */

/** Events with no timestamp are impossible from rrweb; the guard only keeps the sort stable if a plugin emits one. */
const META_EVENT_TYPE = 4;
const FULL_SNAPSHOT_EVENT_TYPE = 2;

/** Byte/time thresholds for an *intra-chunk* checkout, on top of the per-chunk boundary. */
const FULL_SNAPSHOT_BYTES = 10_000_000;
const FULL_SNAPSHOT_MS = 4 * 60 * 1000;

/** A hard boundary, not a drop: a busy page seals early instead of building one enormous blob. */
const MAX_CHUNK_EVENTS = 5_000;

/** Bounded memory when the endpoint is down: at most this many sealed chunks wait for the send, oldest dropped first. */
const MAX_OUTBOX_CHUNKS = 20;
const MAX_SEND_ATTEMPTS = 4;
const SEND_TIMEOUT_MS = 10_000;
const RETRY_BASE_MS = 1_000;

type RrwebEvent = { type?: number; timestamp?: number; [key: string]: unknown };

interface SealedChunk {
  events: RrwebEvent[];
  attempts: number;
}

function isPlayableStart(events: RrwebEvent[]): boolean {
  return (
    events.length >= 2 &&
    events[0]?.type === META_EVENT_TYPE &&
    events[1]?.type === FULL_SNAPSHOT_EVENT_TYPE
  );
}

/** What the recorder can say about itself without exposing its buffers: used by tests, never by production callers. */
export interface ReplayRecorderDiagnostics {
  droppedEvents: number;
  pendingChunks: number;
  bufferedEvents: number;
}

export async function createReplayModule(
  endpoint: string,
  getSessionId: () => string,
  sampleRate: number,
  maskAllInputs: boolean,
  maxDurationMs: number,
): Promise<ReplayModule & { dispose: () => void; diagnostics: () => ReplayRecorderDiagnostics }> {
  if (typeof window === "undefined") {
    return noopModule();
  }

  if (Math.random() >= sampleRate) {
    return noopModule();
  }

  const rrweb = await import("rrweb");
  const maskSelectors = new Set<string>();

  let recording = false;
  let stopFn: (() => void) | null = null;

  /** Events of the chunk in progress. It is never pruned: every event recorded since the chunk opened belongs to it. */
  let buffer: RrwebEvent[] = [];
  let chunkStartedAt = 0;
  let bytesSinceFullSnapshot = 0;
  let timeSinceFullSnapshot = 0;
  let chunkTimer: ReturnType<typeof setTimeout> | null = null;

  /** Sealed chunks, oldest first, until their send is acknowledged. */
  const outbox: SealedChunk[] = [];
  let sending = false;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  /** Diagnostics only: chunks/events the bounded outbox or the attempt ceiling had to abandon. */
  let droppedEvents = 0;

  function clearChunkTimer() {
    if (chunkTimer) {
      clearTimeout(chunkTimer);
      chunkTimer = null;
    }
  }

  function scheduleChunkTimer() {
    clearChunkTimer();
    if (!recording) return;
    // Measured from the chunk's start, not from the last event: a session that emits constantly must still flush.
    const delay = Math.max(250, maxDurationMs - (Date.now() - chunkStartedAt));
    chunkTimer = setTimeout(() => {
      chunkTimer = null;
      if (recording) sealChunk();
    }, delay);
  }

  function takeFullSnapshot(isCheckout: boolean) {
    try {
      rrweb.record.takeFullSnapshot?.(isCheckout);
    } catch {
      // rrweb throws if a checkout races teardown; the next chunk boundary tries again.
    }
  }

  function enforceOutboxCap() {
    while (outbox.length > MAX_OUTBOX_CHUNKS) {
      const abandoned = outbox.shift();
      droppedEvents += abandoned?.events.length ?? 0;
    }
  }

  async function sendChunk(events: RrwebEvent[]): Promise<boolean> {
    const payload = { sessionId: getSessionId(), timestamp: Date.now(), events };
    try {
      const bytes = await gzipReplayPayload(payload);
      if (typeof fetch !== "function") {
        sendBeacon(endpoint, JSON.stringify(payload));
        return true;
      }
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/gzip" },
        // A `Uint8Array` is a valid `BodyInit` at runtime; the DOM lib's narrowed union does not say so.
        body: bytes as unknown as BodyInit,
        keepalive: true,
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      });
      // Anything but a 2xx means the events are still ours: keep them and retry rather than pretend they were stored.
      return response.ok;
    } catch {
      return false;
    }
  }

  function scheduleRetry(attempts: number) {
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = setTimeout(
      () => {
        retryTimer = null;
        void pump();
      },
      RETRY_BASE_MS * 2 ** Math.min(attempts, 5),
    );
  }

  /** Sequential, so the endpoint sees the chunks in recording order and one slow send cannot reorder the timeline. */
  async function pump(): Promise<void> {
    if (sending) return;
    sending = true;
    try {
      while (outbox.length > 0) {
        const head = outbox[0]!;
        const accepted = await sendChunk(head.events);
        if (accepted) {
          outbox.shift();
          continue;
        }
        head.attempts += 1;
        if (head.attempts >= MAX_SEND_ATTEMPTS) {
          const abandoned = outbox.shift();
          droppedEvents += abandoned?.events.length ?? 0;
          continue;
        }
        scheduleRetry(head.attempts);
        return;
      }
    } finally {
      sending = false;
    }
  }

  /**
   * Close the current chunk and open the next one.
   *
   * Ordering is the whole point: the sealed events are moved out, then `takeFullSnapshot(true)` emits Meta + FullSnapshot into
   * the fresh buffer, so every chunk after the first begins with the pair. A chunk that somehow begins mid-stream is never sent
   * — it is appended to the previous unsent chunk, which already starts playably.
   */
  function sealChunk(): void {
    clearChunkTimer();
    const sealed = buffer;
    buffer = [];

    if (sealed.length > 0) {
      if (!isPlayableStart(sealed)) {
        const tail = outbox[outbox.length - 1];
        if (tail && tail.attempts === 0) tail.events.push(...sealed);
        else droppedEvents += sealed.length;
      } else if (sealed.length > 2) {
        outbox.push({ events: sealed, attempts: 0 });
        enforceOutboxCap();
      }
      // else: a snapshot-only chunk — nothing happened in it. Sending it would recreate exactly the 2-event fragments the
      // playback findings measured (128 of 582 chunks had ≤ 2 events), so it is discarded by rule, not by accident.
    }

    if (recording) {
      chunkStartedAt = Date.now();
      bytesSinceFullSnapshot = 0;
      timeSinceFullSnapshot = chunkStartedAt;
      takeFullSnapshot(true);
      scheduleChunkTimer();
    }

    void pump();
  }

  function startRecording(): void {
    if (stopFn || recording) return;

    // Open the chunk *before* record(): rrweb emits its starting Meta + FullSnapshot synchronously from inside record(), and
    // those events must land in the new buffer. `recording` is therefore set first — the emit guard would otherwise drop the
    // very pair that makes the first chunk playable.
    buffer = [];
    chunkStartedAt = Date.now();
    bytesSinceFullSnapshot = 0;
    timeSinceFullSnapshot = chunkStartedAt;
    recording = true;

    let handler: (() => void) | undefined;
    try {
      handler = rrweb.record({
        emit(event) {
          if (!recording) return;
          const entry = event as unknown as RrwebEvent;
          buffer.push(entry);

          let size = 0;
          try {
            size = JSON.stringify(entry).length;
          } catch {
            // A non-serialisable custom event is still a valid rrweb event; it just does not count toward the size budget.
          }
          bytesSinceFullSnapshot += size;

          const now = Date.now();
          // Two boundaries: the caller's chunk duration (measured from the chunk start) and a hard event-count ceiling. The
          // ceiling is a boundary, never a prune — dropping the oldest events is what made long recordings unplayable.
          if (buffer.length >= MAX_CHUNK_EVENTS || now - chunkStartedAt >= maxDurationMs) {
            sealChunk();
            return;
          }

          if (
            bytesSinceFullSnapshot > FULL_SNAPSHOT_BYTES ||
            now - timeSinceFullSnapshot > FULL_SNAPSHOT_MS
          ) {
            takeFullSnapshot(false);
            bytesSinceFullSnapshot = 0;
            timeSinceFullSnapshot = now;
          }
        },

        maskAllInputs,
        maskInputOptions: maskAllInputs ? { password: true } : undefined,
        blockClass: "noname-block",
        ignoreClass: "noname-ignore",
        maskTextClass: "noname-mask",
      });
    } catch (cause) {
      recording = false;
      throw cause;
    }

    stopFn = handler ?? null;
    scheduleChunkTimer();
  }

  function flushForUnload(): void {
    const hadBuffer = buffer.length > 0;
    if (hadBuffer) {
      // No new chunk is opened here: the page is going away, and a fresh Meta + FullSnapshot would never be filled.
      const sealed = buffer;
      buffer = [];
      if (isPlayableStart(sealed) && sealed.length > 2)
        outbox.push({ events: sealed, attempts: 0 });
    }
    // A beacon is the only transport an unloading page is allowed to rely on. Its boolean answer means "queued", so the
    // outbox is cleared here rather than retried: a retry would race the document teardown.
    for (const chunk of outbox) {
      sendBeacon(
        endpoint,
        JSON.stringify({ sessionId: getSessionId(), timestamp: Date.now(), events: chunk.events }),
      );
    }
    outbox.length = 0;
  }

  const unregisterUnload = onUnload(() => flushForUnload());

  const mod: ReplayModule = {
    start() {
      startRecording();
    },

    stop() {
      if (stopFn) {
        stopFn();
        stopFn = null;
      }
      // Seal after clearing the flag: `stop()` must not open a chunk nobody will fill.
      recording = false;
      sealChunk();
      clearChunkTimer();
    },

    mask(selector) {
      maskSelectors.add(selector);
      if (typeof document !== "undefined") {
        for (const el of document.querySelectorAll(selector)) {
          el.classList.add("noname-mask");
        }
      }
    },

    unmask(selector) {
      maskSelectors.delete(selector);
    },

    getSessionId,
  };

  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        mod.stop();
      } else if (sampleRate === 1 || Math.random() < sampleRate) {
        mod.start();
      }
    });
  }

  startRecording();
  return {
    ...mod,
    dispose() {
      unregisterUnload();
      mod.stop();
      clearChunkTimer();
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
    },
    diagnostics() {
      return { droppedEvents, pendingChunks: outbox.length, bufferedEvents: buffer.length };
    },
  };
}

function noopModule(): ReplayModule & {
  dispose: () => void;
  diagnostics: () => ReplayRecorderDiagnostics;
} {
  return {
    dispose() {},
    diagnostics() {
      return { droppedEvents: 0, pendingChunks: 0, bufferedEvents: 0 };
    },
    start() {},
    stop() {},
    mask() {},
    unmask() {},
    getSessionId() {
      return "";
    },
  };
}
