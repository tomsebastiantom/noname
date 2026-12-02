import { eventBus } from "../../platform/event-bus";
import { createRelayLoop, type RelayLoop } from "../../platform/relay/loop";
import type { OutboxRow, OutboxStore } from "./ports";

/**
 * The relay half of the outbox (SRV-C-03): publishes what the writers committed, then marks it.
 *
 * `createRelayLoop` supplies the guarantees this needs and nobody should rewrite — at-least-once, no overlapping passes, a settle window so it does not race an event its
 * own request is still announcing — so this module is only the two domain-specific steps plus the wiring.
 */
export function createOutboxRelay(store: OutboxStore): RelayLoop {
  return createRelayLoop<OutboxRow>({
    name: "outbox-events",
    intervalMs: Number(process.env.OUTBOX_RELAY_INTERVAL_MS) || 5_000,
    batchSize: Number(process.env.OUTBOX_RELAY_BATCH) || 100,
    // Events younger than this are left alone: the request that wrote one is almost certainly announcing it inline, and the relay is for what was missed.
    settleMs: Number(process.env.OUTBOX_RELAY_SETTLE_MS) || 10_000,
    fetchDue: (olderThan, limit) => store.claimDue(olderThan, limit),
    deliver: async (row) => {
      await eventBus.publish(row.topic, row.payload);
    },
    markDelivered: async (row) => {
      const marked = await store.markPublished(row.id);
      if (!marked) {
        // Another replica published it first. Log-worthy but not an error: the event went out exactly once.
        console.warn("[outbox-relay] row already published", { id: row.id, topic: row.topic });
      }
    },
  });
}
