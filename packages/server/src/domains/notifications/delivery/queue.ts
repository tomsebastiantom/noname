import { closeBullmqQueue, getBullmqQueue } from "../../../kernel/runtime/bullmq-queue";
import { BULLMQ_QUEUES } from "../../../kernel/runtime/bullmq-queues";

/**
 * RFC-COMMS-001 §5.1 — two lanes, two worker pools.
 *
 * A receipt and a 50k broadcast must never share a queue: with one queue, the broadcast is ahead of
 * the receipt. The lane is chosen from the purpose, not from a priority number, so there is nothing
 * to tune and no starvation to reason about.
 */
export type CommsLane = "tx" | "bulk";

/**
 * The job carries an **id, not a body** (§5.3). The delivery row already stores subject/body, and
 * the worker already loads it — carrying a copy in Redis only made the payload grow with the HTML.
 */
export interface CommsJobData {
  deliveryId: string;
  orgId: string;
}

export function laneForPurpose(purpose?: string | null): CommsLane {
  return purpose === "marketing" ? "bulk" : "tx";
}

export function queueNameFor(lane: CommsLane): string {
  return lane === "tx" ? BULLMQ_QUEUES.COMMS_TX : BULLMQ_QUEUES.COMMS_BULK;
}

/**
 * The worker's lock must be **longer** than a provider call's deadline (15 s), or BullMQ declares the job stalled and
 * re-runs it while the first request may still complete — a duplicate send with nothing provider-side to absorb it
 * (SRV-CM-06). 60 s gives four times the deadline.
 */
export const COMMS_LOCK_DURATION_MS = 60_000;

const JOB_OPTIONS = {
  attempts: 5,
  backoff: { type: "exponential" as const, delay: 5000 },
  removeOnComplete: { count: 500 },
  removeOnFail: { count: 200 },
};

export function getCommsQueue(lane: CommsLane) {
  return getBullmqQueue<CommsJobData>(queueNameFor(lane), {
    defaultJobOptions: JOB_OPTIONS,
  });
}

export async function closeCommsQueues(): Promise<void> {
  await Promise.all([
    closeBullmqQueue(BULLMQ_QUEUES.COMMS_TX),
    closeBullmqQueue(BULLMQ_QUEUES.COMMS_BULK),
  ]);
}
