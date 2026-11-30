export interface BatcherOptions {
  batchSize?: number;
  flushIntervalMs?: number;
  /** Hard ceiling on buffered items; the oldest are dropped when it is exceeded. */
  maxBufferSize?: number;
}

/** Requests get a deadline so a hung endpoint cannot hold a keepalive fetch open forever. */
export const SEND_TIMEOUT_MS = 10_000;

export class Batcher<T> {
  private buffer: T[] = [];
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private flushing = false;
  private dropped = 0;
  private onFlush: (batch: T[]) => Promise<void>;
  private batchSize: number;
  private flushIntervalMs: number;
  private maxBufferSize: number;

  constructor(onFlush: (batch: T[]) => Promise<void>, options: BatcherOptions = {}) {
    this.onFlush = onFlush;
    this.batchSize = options.batchSize ?? 50;
    this.flushIntervalMs = options.flushIntervalMs ?? 5000;
    // Independent of batchSize: a small ceiling is a valid configuration (the timer flush then applies).
    this.maxBufferSize = options.maxBufferSize ?? 1_000;
  }

  push(item: T): void {
    this.buffer.push(item);
    // A closed tab that keeps producing events must not grow the buffer without bound.
    while (this.buffer.length > this.maxBufferSize) {
      this.buffer.shift();
      this.dropped += 1;
    }

    if (this.buffer.length >= this.batchSize) {
      this.flush();
    } else {
      this.scheduleFlush();
    }
  }

  scheduleFlush(): void {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => this.flush(), this.flushIntervalMs);
  }

  async flush(): Promise<void> {
    if (this.flushing || this.buffer.length === 0) return;
    this.flushing = true;

    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }

    const batch = this.buffer;
    this.buffer = [];

    try {
      await this.onFlush(batch);
    } catch {
      // Drop on failure — analytics is best-effort — but account for it.
      this.dropped += batch.length;
    } finally {
      this.flushing = false;
    }
  }

  drainForBeacon(): T[] {
    const batch = this.buffer;
    this.buffer = [];
    return batch;
  }

  get size(): number {
    return this.buffer.length;
  }

  /** Items dropped because the buffer overflowed or a flush failed. */
  get droppedCount(): number {
    return this.dropped;
  }
}

export function sendWithRetry(
  url: string,
  body: string,
  maxRetries: number = 1,
  headers: Record<string, string> = {},
): Promise<void> {
  return attempt(url, body, 0, maxRetries, headers);
}

async function attempt(
  url: string,
  body: string,
  n: number,
  max: number,
  headers: Record<string, string>,
): Promise<void> {
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body,
      keepalive: true,
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
    if (!res.ok && n < max) {
      await attempt(url, body, n + 1, max, headers);
    }
  } catch {
    if (n < max) {
      await attempt(url, body, n + 1, max, headers);
    }
  }
}

export function sendBeacon(url: string, body: string): void {
  try {
    navigator.sendBeacon(url, body);
  } catch {
    // sendBeacon failed — acceptable loss for analytics
  }
}

/** sendBeacon for binary bodies (e.g. gzip replay chunks). Falls back to keepalive fetch. */
export function sendBeaconBytes(url: string, bytes: Uint8Array, mimeType: string): void {
  const body = Uint8Array.from(bytes);
  try {
    const blob = new Blob([body], { type: mimeType });
    if (navigator.sendBeacon(url, blob)) return;
  } catch {
    // try fetch below
  }
  try {
    void fetch(url, {
      method: "POST",
      headers: { "Content-Type": mimeType },
      body,
      keepalive: true,
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
  } catch {
    // acceptable loss for analytics
  }
}
