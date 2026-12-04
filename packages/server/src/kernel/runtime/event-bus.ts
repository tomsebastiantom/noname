import { randomUUID } from "node:crypto";
import type { DomainEventName } from "../../domain-events";
import { logRaw } from "../../platform/logger";
import { noteSwallowed } from "../../platform/swallowed";
import { boundedEventLabel } from "./metric-labels";
import { eventBusSubscriberFailures } from "./metrics";
import { createRedisFanout, type RedisFanout } from "./redis-fanout";

const CHANNEL = "noname:event-bus";
const INSTANCE_ID = randomUUID();

type EventHandler = (payload: unknown) => Promise<void>;
type PublishedMessage = { event: string; payload: unknown; origin?: string };

const handlers = new Map<string, EventHandler[]>();
/** The fanout client and whether the one-time wiring ran — one mutable thing. */
const busState: { fanout: RedisFanout | null; initialized: boolean } = {
  fanout: null,
  initialized: false,
};

async function dispatchLocal(event: string, payload: unknown): Promise<void> {
  for (const h of handlers.get(event) || []) {
    try {
      await h(payload);
    } catch (error) {
      // This used to be `catch { /* fire-and-forget */ }` — a subscriber could fail on every
      // single event with no log, no counter, and no health signal anywhere. Failures are still
      // non-fatal (the remaining subscribers must run), but they are no longer invisible.
      eventBusSubscriberFailures.inc({ event: boundedEventLabel(event) });
      logRaw(
        "error",
        `[event-bus] subscriber for "${event}" threw; other subscribers were still notified`,
        error,
      );
    }
  }
}

/** Subscribe to Redis pub/sub so events reach every API replica. No-op without Redis. */
export function initEventBus(): void {
  if (busState.initialized) return;
  busState.initialized = true;

  busState.fanout = createRedisFanout({
    name: "event-bus",
    channel: CHANNEL,
    consequence: "events won't reach other API replicas",
    onMessage: (raw) => {
      let msg: PublishedMessage;
      try {
        msg = JSON.parse(raw) as PublishedMessage;
      } catch (cause) {
        noteSwallowed("platform.event-bus-message", cause);
        return; // not a message of ours; nothing to do
      }
      if (msg.origin === INSTANCE_ID) return;
      if (typeof msg.event === "string") {
        void dispatchLocal(msg.event, msg.payload);
      }
    },
  });
}

/**
 * The subscription seam a domain needs, and nothing else.
 *
 * Domains declare this in their dependency types so the composition root can pass `eventBus.subscribe` directly — no wrapper lambda, and no domain
 * reaching into the bus module for `publish` when it only ever subscribes.
 */
export type EventSubscriber = (event: string, handler: (payload: unknown) => Promise<void>) => void;

export const eventBus = {
  publish: async (event: DomainEventName | string, payload: unknown) => {
    // Always deliver locally first. Redis is cross-replica fan-out, not the local delivery path.
    await dispatchLocal(event, payload);
    await busState.fanout?.publish({ event, payload, origin: INSTANCE_ID });
  },

  subscribe: (event: DomainEventName | string, handler: EventHandler) => {
    const existing = handlers.get(event) || [];
    existing.push(handler);
    handlers.set(event, existing);
  },
};
