import { eventBus } from "../../kernel/runtime/event-bus";
import { transitionRelayRepublished } from "../../kernel/runtime/metrics";
import { createRelayLoop, positiveEnvMs } from "../../platform/relay/loop";
import { RuntimeEvents } from "./events";
import type { PendingTransition, StateMachineStorage } from "./ports";

/**
 * Re-publishes committed transitions whose event never went out.
 *
 * This is the "relay" half of the transactional outbox, but without an outbox table: `commitTransition`
 * has always written the transition row **inside the same transaction** as the state change, so the
 * durable record of "this happened" already exists and already commits atomically. What was missing was
 * any way to tell which rows had been delivered — so an event lost between `COMMIT` and
 * `eventBus.publish` was lost forever.
 *
 * The design mirrors Spring Modulith's event publication registry: an entry persisted with the business
 * transaction, marked when dispatch succeeds, and resent when it did not. Here the entry is the
 * transition row itself and the marker is `published_at`, which is cheaper than a parallel table and
 * cannot drift from the state it describes.
 *
 * Guarantees, stated precisely:
 * - **At-least-once.** A crash between publish and `markTransitionPublished` re-publishes; it never
 *   drops. Consumers must therefore be idempotent — the webhook path already is, keyed by
 *   `(subscription_id, event_id)` with an occurrence-unique `event_id`.
 * - **Duplicate dispatch across processes is possible.** Every worker-enabled replica runs a relay and
 *   the read is not exclusive, so two processes can publish the same row. Harmless for idempotent
 *   consumers and wasteful otherwise; making it exclusive needs an advisory lock on a pinned session or
 *   a claim-and-staleness protocol. Neither is warranted while duplicates are harmless.
 * - **Ordering is best-effort.** Rows are published oldest-first within a pass, but the live publish
 *   path runs concurrently, so an event can overtake one still waiting for the relay.
 * - **Bounded latency either way.** The normal path publishes inline; the relay only picks up rows
 *   older than `settleMs`, so it does not race a publish that is merely in flight.
 */

const DEFAULT_INTERVAL_MS = 15_000;
const DEFAULT_SETTLE_MS = 30_000;
const DEFAULT_BATCH = 100;

function positiveEnv(name: string, fallback: number): number {
  return positiveEnvMs(name, fallback);
}

/** How often the relay looks for undelivered transitions. `RUNTIME_TRANSITION_RELAY_INTERVAL_MS`. */
export function transitionRelayIntervalMs(): number {
  return positiveEnv("RUNTIME_TRANSITION_RELAY_INTERVAL_MS", DEFAULT_INTERVAL_MS);
}

/**
 * How long a transition must have been committed before the relay will touch it.
 * `RUNTIME_TRANSITION_RELAY_SETTLE_MS`. This is the guard against racing the inline publish: without
 * it the relay would regularly re-publish events that were published microseconds earlier.
 */
export function transitionRelaySettleMs(): number {
  return positiveEnv("RUNTIME_TRANSITION_RELAY_SETTLE_MS", DEFAULT_SETTLE_MS);
}

export function transitionRelayBatchSize(): number {
  return positiveEnv("RUNTIME_TRANSITION_RELAY_BATCH", DEFAULT_BATCH);
}

export type TransitionRelay = {
  /** Run one pass. Returns how many transitions were republished. Exposed for tests and for one-shot use. */
  runOnce(now?: Date): Promise<number>;
  start(): void;
  stop(): Promise<void>;
};

export function createTransitionRelay(
  storage: StateMachineStorage,
  options: { intervalMs?: number; settleMs?: number; batchSize?: number } = {},
): TransitionRelay {
  return createRelayLoop<PendingTransition>({
    name: "runtime",
    intervalMs: options.intervalMs ?? transitionRelayIntervalMs(),
    settleMs: options.settleMs ?? transitionRelaySettleMs(),
    batchSize: options.batchSize ?? transitionRelayBatchSize(),
    fetchDue: (olderThan, limit) => storage.listUnpublishedTransitions(limit, olderThan),

    // A row with no orgId cannot be routed: it predates the column. Publishing it would deliver an event no subscriber can attribute to a tenant, so it is
    // marked and skipped rather than retried forever.
    skip: (transition) => !transition.orgId,

    async deliver(transition) {
      // Awaited on purpose: this loop exists for durability, so it must observe whether the publish succeeded. Marking after a failed publish would
      // silently lose the event — the exact bug the relay is here to prevent.
      await eventBus.publish(RuntimeEvents.TRANSITION, {
        orgId: transition.orgId as string,
        instanceId: transition.instanceId,
        event: transition.event,
        fromState: transition.fromState,
        toState: transition.toState,
        params: transition.params,
        revision: transition.revision ?? undefined,
      });
    },

    async markDelivered(transition) {
      if (transition.revision !== null) {
        await storage.markTransitionPublished(transition.instanceId, transition.revision);
      }
    },

    onDelivered(count) {
      transitionRelayRepublished.inc(count);
      console.info(`[runtime] relay republished ${count} undelivered transition(s)`);
    },
  });
}
