/**
 * One cart store for the host (EXT-07).
 *
 * The cart used to fan out through a window event dispatched from five places and consumed by two listeners, each of
 * which called `getCart()`: a page with a summary and a drawer issued two reads per click, uncoalesced. A mutation now
 * notifies subscribers, and the store coalesces every concurrent read into one request.
 */
import type { StateMachineInstance } from "./cart";

type Listener = (cart: StateMachineInstance | null) => void;
type Read = () => Promise<StateMachineInstance>;

const listeners = new Set<Listener>();
let snapshot: StateMachineInstance | null = null;
let inFlight: Promise<StateMachineInstance | null> | null = null;
let lastRead: Read | null = null;
let pendingRefresh = false;

/** The last cart the store delivered, or null before the first read. */
export function cartSnapshot(): StateMachineInstance | null {
  return snapshot;
}

/**
 * Coalesced read: concurrent callers share one request.
 *
 * A *notification* that arrives while a read is in flight schedules exactly one follow-up; a second subscriber asking
 * to read does not, because it is asking about the same state.
 */
export function refreshCart(read: Read): Promise<StateMachineInstance | null> {
  lastRead = read;
  if (inFlight) return inFlight;

  inFlight = read()
    .then((cart) => {
      snapshot = cart;
      return cart;
    })
    .catch(() => snapshot)
    .finally(() => {
      inFlight = null;
      if (pendingRefresh && lastRead) {
        pendingRefresh = false;
        void refreshCart(lastRead);
      }
    });

  return inFlight;
}

/** Notify every subscriber of a committed change. */
export function notifyCartChanged(cart: StateMachineInstance | null): void {
  if (cart) snapshot = cart;
  if (inFlight) {
    pendingRefresh = true;
  }
  for (const listener of listeners) listener(snapshot);
}

export function subscribeCart(listener: Listener): () => void {
  listeners.add(listener);
  listener(snapshot);
  return () => {
    listeners.delete(listener);
  };
}

/** Test seam: forget the snapshot and any listeners (never used by production code). */
export function resetCartStore(): void {
  listeners.clear();
  snapshot = null;
  inFlight = null;
  lastRead = null;
  pendingRefresh = false;
}
