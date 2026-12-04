import type { Queue } from "bullmq";
import { createRelayLoop, positiveEnvMs } from "../../platform/relay/loop";
import type { SecretsService } from "../secrets/ports";
import type { NotificationsStorage, UnqueuedDelivery } from "./adapters/postgres";
import type { Admission } from "./admission";
import type { CommsJobData, CommsLane } from "./delivery/queue";
import { laneForPurpose } from "./delivery/queue";
import { enqueueSend } from "./outbound";

const DEFAULT_INTERVAL_MS = 15_000;
const DEFAULT_SETTLE_MS = 30_000;
const DEFAULT_BATCH = 100;

/**
 * Re-enqueues deliveries whose queue add was never confirmed (SRV-CM-03).
 *
 * The row and the job were two unreconciled steps: a crash between `insertDelivery` and the BullMQ add left a delivery that says "queued" and a queue that has
 * never heard of it. Step 1 recorded a `queued_at` marker when the add succeeds; this loop reads the rows without it and re-runs the add through the same
 * `enqueueSend`, which writes the marker itself. A row whose add actually succeeded but whose marker write was lost is re-enqueued harmlessly: jobs are keyed
 * by delivery id.
 *
 * It is a second configuration of the shared `createRelayLoop`, so it inherits at-least-once delivery, no overlapping passes and the settle window that keeps it
 * from racing an inline add that is merely in flight.
 */
export function createCommsDeliveryRelay(deps: {
  storage: NotificationsStorage;
  secrets: Pick<SecretsService, "resolveCommsCredentials">;
  queue: (lane: CommsLane) => Queue<CommsJobData>;
  admit?: Admission;
  intervalMs?: number;
  settleMs?: number;
  batchSize?: number;
}) {
  const positive = (name: string, fallback: number) => positiveEnvMs(name, fallback);

  return createRelayLoop<UnqueuedDelivery>({
    name: "comms-deliveries",
    intervalMs:
      deps.intervalMs ?? positive("COMMS_DELIVERY_RELAY_INTERVAL_MS", DEFAULT_INTERVAL_MS),
    settleMs: deps.settleMs ?? positive("COMMS_DELIVERY_RELAY_SETTLE_MS", DEFAULT_SETTLE_MS),
    batchSize: deps.batchSize ?? positive("COMMS_DELIVERY_RELAY_BATCH", DEFAULT_BATCH),
    fetchDue: (olderThan, limit) => deps.storage.listUnqueuedDeliveries(olderThan, limit),

    async deliver(row) {
      // Awaited: the marker is written inside enqueueSend only after the add succeeds, so a failed add stays retryable.
      await enqueueSend(deps, row.orgId, laneForPurpose(row.purpose), row.id);
    },

    // enqueueSend already wrote the marker on success; this keeps the loop's contract (mark only after a successful deliver) without a second meaning.
    async markDelivered(row) {
      await deps.storage.markDeliveryQueued(row.id);
    },

    onDelivered(count) {
      console.info(`[comms-delivery-relay] re-enqueued ${count} delivery(ies)`);
    },
  });
}
