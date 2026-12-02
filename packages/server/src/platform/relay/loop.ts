import { noteSwallowed } from "../swallowed";
/**
 * The shared shape of a re-publication relay.
 *
 * A relay is: a periodic pass that reads rows nobody has delivered yet, delivers them one at a time, and marks each one only **after** delivery
 * succeeds. Everything else is plumbing that every relay needs and nobody should rewrite: one timer, no overlapping passes, a stop that waits for the
 * pass in flight, and configuration read from the environment with a safe fallback.
 *
 * Guarantees it provides, and the caller inherits:
 * - **At-least-once.** A delivery that throws leaves the row unmarked, so it is retried on the next pass; marking before delivery is not possible here.
 * - **No overlap.** A pass that is still running makes the tick a no-op, so a slow batch cannot stack passes.
 * - **Bounded settle.** Rows newer than `settleMs` are not offered, so the relay does not race an inline delivery that is merely in flight.
 */
export interface RelayLoopOptions<Row> {
  /** For logs and metric labels. */
  name: string;
  intervalMs: number;
  batchSize: number;
  /** Rows strictly older than this are offered to the relay. */
  settleMs: number;
  /** The due rows, oldest first. */
  fetchDue(olderThan: Date, limit: number): Promise<Row[]>;
  /** Deliver one row. Throwing leaves it unmarked and retryable. */
  deliver(row: Row): Promise<void>;
  /** Mark one row delivered; called only after `deliver` resolved. */
  markDelivered(row: Row): Promise<void>;
  /** Called with the count when a pass delivered anything. */
  onDelivered?(count: number): void;
  /** Called when a row cannot be routed and is being marked to avoid looping on it forever. */
  skip?(row: Row): boolean;
}

export interface RelayLoop {
  /** Run one pass and return how many rows were delivered. Exposed for tests and one-shot use. */
  runOnce(now?: Date): Promise<number>;
  start(): void;
  stop(): Promise<void>;
}

export function createRelayLoop<Row>(options: RelayLoopOptions<Row>): RelayLoop {
  let timer: ReturnType<typeof setInterval> | null = null;
  let inFlight: Promise<number> | null = null;

  async function runOnce(now = new Date()): Promise<number> {
    const olderThan = new Date(now.getTime() - options.settleMs);
    const due = await options.fetchDue(olderThan, options.batchSize);
    let delivered = 0;

    for (const row of due) {
      if (options.skip?.(row) === true) {
        await options.markDelivered(row);
        continue;
      }
      // Awaited on purpose: marking after a failed delivery would lose the event, which is the whole bug a relay exists to prevent.
      await options.deliver(row);
      await options.markDelivered(row);
      delivered += 1;
    }

    if (delivered > 0) options.onDelivered?.(delivered);
    return delivered;
  }

  return {
    runOnce,
    start() {
      if (timer !== null) return;
      timer = setInterval(() => {
        if (inFlight !== null) return;
        inFlight = runOnce()
          .catch((error: unknown) => {
            console.error(`[${options.name}] relay pass failed`, error);
            return 0;
          })
          .finally(() => {
            inFlight = null;
          });
      }, options.intervalMs);
      // Do not hold the process open for a background relay.
      timer.unref?.();
    },
    async stop() {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
      if (inFlight !== null)
        await inFlight.catch((cause) => noteSwallowed("relay.stop-inflight", cause));
    },
  };
}

/** Read a positive integer from the environment, falling back when unset or invalid. */
export function positiveEnvMs(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}
