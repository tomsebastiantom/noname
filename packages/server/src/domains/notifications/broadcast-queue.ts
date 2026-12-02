import { closeBullmqQueue, getBullmqQueue } from "../../platform/bullmq-queue";
import { BULLMQ_QUEUES } from "../../platform/bullmq-queues";
import { DEFAULT_RETRY_POLICY, toBullmqRetry } from "../../platform/retry-policy";

/** RFC-COMMS-004 §3 — one job per queued broadcast; the worker drains it in batches. */
export interface BroadcastJobData {
  broadcastId: string;
}

export function getCommsBroadcastQueue() {
  return getBullmqQueue<BroadcastJobData>(BULLMQ_QUEUES.COMMS_BROADCAST, {
    defaultJobOptions: {
      // A broadcast is resumable by cursor, so retrying the job is safe.
      ...toBullmqRetry(DEFAULT_RETRY_POLICY),
      backoff: { type: "exponential", delay: 10_000 },
      removeOnComplete: { count: 100 },
      removeOnFail: { count: 100 },
    },
  });
}

export async function closeCommsBroadcastQueue(): Promise<void> {
  await closeBullmqQueue(BULLMQ_QUEUES.COMMS_BROADCAST);
}
