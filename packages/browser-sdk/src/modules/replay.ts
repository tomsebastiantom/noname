import { gzipSync } from "fflate";
import { onUnload } from "../core/lifecycle";
import {
  REPLAY_BLOCK_CLASS,
  REPLAY_IGNORE_CLASS,
  REPLAY_MASK_TEXT_CLASS,
  resolveReplayMaskInputOptions,
} from "../core/replay-policy";
import { gzipReplayPayload } from "../core/replay-compress";
import type { ReplayModule } from "../types";

/**
 * rrweb's chunking rules, and why they are what they are.
 *
 * A chunk is the unit the server stores and the player opens, so a chunk must be independently playable: rrweb paints nothing
 * until it has seen a `Meta` (type 4) and a `FullSnapshot` (type 2), which is why rrweb's own docs say a split recording needs a
 * full snapshot at the start of every part. This recorder therefore seals on a timer measured **from the chunk's start** (the
 * previous code reset the clock on every event, so a busy session never flushed), opens the next chunk with a checkout
 * (`rrweb.record.takeFullSnapshot(true)` emits Meta + FullSnapshot — verified in rrweb 2.x's `takeFullSnapshot`), and keeps a
 * sealed chunk until the send is acknowledged. That is the same shape Sentry's replay segmenter and PostHog's chunker use:
 * bounded segments, an explicit snapshot per segment, and a client-side queue with retry.
 *
 * Delivery has two transports and only one of them may use `keepalive`:
 *
 * - **Acknowledged send** (normal): `fetch` without `keepalive`, because the Fetch spec caps a keepalive body at 64 KiB and a
 *   gzipped full snapshot routinely exceeds that — a keepalive'd chunk would fail with a network error and be dropped after the
 *   retries, which is the *normal* case failing, not the edge.
 * - **Unload**: `navigator.sendBeacon` with the gzipped bytes (a beacon is designed for the unload path). If it refuses
 *   (`false`) the chunk is written to `sessionStorage` and retried by the next page load, never silently discarded.
 */

/** Events with no timestamp are impossible from rrweb; the guard only keeps the sort stable if a plugin emits one. */
const META_EVENT_TYPE = 4;
const FULL_SNAPSHOT_EVENT_TYPE = 2;

/** Byte/time thresholds for an *intra-chunk* checkout, on top of the per-chunk boundary. */
const FULL_SNAPSHOT_BYTES = 10_000_000;
const FULL_SNAPSHOT_MS = 4 * 60 * 1000;

/** A hard boundary, not a drop: a busy page seals early instead of building one enormous blob. */
const MAX_CHUNK_EVENTS = 5_000;

/** Bounded memory when the endpoint is down: at most this many sealed chunks wait in memory for the send. */
const MAX_OUTBOX_CHUNKS = 20;
const MAX_SEND_ATTEMPTS = 4;
const SEND_TIMEOUT_MS = 10_000;
const RETRY_BASE_MS = 1_000;

/** Unsent chunks survive a reload in the tab's own session storage; the cap keeps the write small and synchronous. */
const OUTBOX_STORAGE_KEY = "noname.replay.outbox.v1";
const OUTBOX_STORAGE_MAX_BYTES = 2_000_000;

type RrwebEvent = { type?: number; timestamp?: number; [key: string]: unknown };

interface SealedChunk {
  events: RrwebEvent[];
  attempts: number;
  /** The session that recorded it — a chunk drained from storage may belong to an earlier page. */
  sessionId: string;
  timestamp: number;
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
  /** Chunks written to sessionStorage for the next page load (a beacon that refused, or an overflowing outbox). */
  persistedChunks: number;
  /** Snapshot-only chunks discarded by rule — no user activity, so nothing is lost. */
  discardedFragments: number;
  /** `takeFullSnapshot` threw (called while teardown raced); the next boundary retries. */
  snapshotFailures: number;
}

export async function createReplayModule(
  endpoint: string,
  getSessionId: () => string,
  sampleRate: number,
  maskAllInputs: boolean,
  maxDurationMs: number,
  getHeaders: () => Record<string, string> = () => ({}),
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

  let droppedEvents = 0;
  let persistedChunks = 0;
  let discardedFragments = 0;
  let snapshotFailures = 0;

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
      snapshotFailures += 1;
    }
  }

  function storage(): Storage | null {
    try {
      return typeof sessionStorage === "undefined" ? null : sessionStorage;
    } catch {
      // A blocked storage (private mode, sandboxed frame) is not an error: the chunk just is not persisted.
      return null;
    }
  }

  /** Write one chunk for the next page load. Bounded by size, keeping the newest — and the head of the recording matters. */
  function persistChunk(chunk: SealedChunk): boolean {
    const store = storage();
    if (!store) return false;
    try {
      const raw = store.getItem(OUTBOX_STORAGE_KEY);
      const existing = raw ? (JSON.parse(raw) as SealedChunk[]) : [];
      const next = [...existing, { ...chunk, attempts: 0 }].filter(
        (entry) => Array.isArray(entry.events) && entry.events.length > 0,
      );

      while (next.length > 0 && JSON.stringify(next).length > OUTBOX_STORAGE_MAX_BYTES) {
        const abandoned = next.shift();
        droppedEvents += abandoned?.events.length ?? 0;
      }
      store.setItem(OUTBOX_STORAGE_KEY, JSON.stringify(next));
      persistedChunks += 1;
      return true;
    } catch {
      return false;
    }
  }

  /** Adopt chunks a previous page could not send. They go first: the timeline must start where it started. */
  function hydratePersisted(): void {
    const store = storage();
    if (!store) return;
    try {
      const raw = store.getItem(OUTBOX_STORAGE_KEY);
      if (!raw) return;
      store.removeItem(OUTBOX_STORAGE_KEY);
      const persisted = JSON.parse(raw) as SealedChunk[];
      const adopted = persisted
        .filter((chunk) => Array.isArray(chunk.events) && isPlayableStart(chunk.events))
        .map((chunk) => ({
          events: chunk.events,
          attempts: 0,
          sessionId: typeof chunk.sessionId === "string" ? chunk.sessionId : getSessionId(),
          timestamp: typeof chunk.timestamp === "number" ? chunk.timestamp : Date.now(),
        }));
      outbox.unshift(...adopted);
    } catch {
      // A corrupt entry is discarded; it cannot be played anyway.
      try {
        store.removeItem(OUTBOX_STORAGE_KEY);
      } catch {
        // ignore
      }
    }
  }

  function enforceOutboxCap() {
    // Never drop the recording's head silently: the oldest sealed chunk is persisted for the next page load when the outbox is
    // full, and only dropped (with a counter) when there is nowhere to put it.
    while (outbox.length > MAX_OUTBOX_CHUNKS) {
      const oldest = outbox.shift();
      if (!oldest) break;
      if (!persistChunk(oldest)) droppedEvents += oldest.events.length;
    }
  }

  async function sendChunk(chunk: SealedChunk): Promise<boolean> {
    const payload = {
      sessionId: chunk.sessionId,
      timestamp: chunk.timestamp,
      events: chunk.events,
    };
    try {
      const bytes = await gzipReplayPayload(payload);
      if (typeof fetch !== "function") return false;
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/gzip", ...getHeaders() },
        // No `keepalive`: the Fetch spec caps a keepalive body at 64 KiB and a gzipped full snapshot usually exceeds it.
        body: bytes as unknown as BodyInit,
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
        const accepted = await sendChunk(head);
        if (accepted) {
          outbox.shift();
          continue;
        }
        head.attempts += 1;
        if (head.attempts >= MAX_SEND_ATTEMPTS) {
          const abandoned = outbox.shift();
          if (abandoned && !persistChunk(abandoned)) {
            droppedEvents += abandoned.events.length;
          }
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
        outbox.push({
          events: sealed,
          attempts: 0,
          sessionId: getSessionId(),
          timestamp: Date.now(),
        });
        enforceOutboxCap();
      } else {
        // A snapshot-only chunk: nothing happened in it. Sending it would recreate exactly the 2-event fragments the playback
        // findings measured (128 of 582 chunks had ≤ 2 events), so it is discarded by rule, not by accident.
        discardedFragments += 1;
      }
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
    hydratePersisted();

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

        // rrweb's maskAllInputs:true ignores maskInputOptions; pass the explicit map so
        // hidden/file values are masked with the rest of the list.
        maskAllInputs: false,
        maskInputOptions: resolveReplayMaskInputOptions(maskAllInputs),
        blockClass: REPLAY_BLOCK_CLASS,
        ignoreClass: REPLAY_IGNORE_CLASS,
        maskTextClass: REPLAY_MASK_TEXT_CLASS,
      });
    } catch (cause) {
      recording = false;
      throw cause;
    }

    stopFn = handler ?? null;
    scheduleChunkTimer();
    void pump();
  }

  function flushForUnload(): void {
    if (buffer.length > 0) {
      // No new chunk is opened here: the page is going away, and a fresh Meta + FullSnapshot would never be filled.
      const sealed = buffer;
      buffer = [];
      if (isPlayableStart(sealed) && sealed.length > 2) {
        outbox.push({
          events: sealed,
          attempts: 0,
          sessionId: getSessionId(),
          timestamp: Date.now(),
        });
      } else if (sealed.length > 2) {
        // Unplayable head: nothing can be added after it now, so count it rather than lose it silently.
        droppedEvents += sealed.length;
      }
    }

    // A beacon is the transport an unloading page has; it carries the **gzipped** bytes (a JSON body over ~64 KiB is refused)
    // and its boolean answer is honoured: only a queued chunk leaves the outbox.
    for (const chunk of outbox) {
      let queued: boolean;
      try {
        const json = JSON.stringify({
          sessionId: chunk.sessionId,
          timestamp: chunk.timestamp,
          events: chunk.events,
        });
        const blob = new Blob([gzipSync(new TextEncoder().encode(json))], {
          type: "application/gzip",
        });
        queued =
          typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function"
            ? navigator.sendBeacon(endpoint, blob)
            : false;
      } catch {
        queued = false;
      }
      if (!queued && !persistChunk(chunk)) droppedEvents += chunk.events.length;
    }
    outbox.length = 0;
  }

  const unregisterUnload = onUnload(() => flushForUnload());

  const onVisibilityChange = () => {
    if (document.hidden) {
      mod.stop();
    } else if (sampleRate === 1 || Math.random() < sampleRate) {
      mod.start();
    }
  };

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
    document.addEventListener("visibilitychange", onVisibilityChange);
  }

  startRecording();
  return {
    ...mod,
    dispose() {
      unregisterUnload();
      if (typeof document !== "undefined") {
        // A disposed recorder must not restart itself when the tab becomes visible again.
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
      mod.stop();
      clearChunkTimer();
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
    },
    diagnostics() {
      return {
        droppedEvents,
        pendingChunks: outbox.length,
        bufferedEvents: buffer.length,
        persistedChunks,
        discardedFragments,
        snapshotFailures,
      };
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
      return {
        droppedEvents: 0,
        pendingChunks: 0,
        bufferedEvents: 0,
        persistedChunks: 0,
        discardedFragments: 0,
        snapshotFailures: 0,
      };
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
