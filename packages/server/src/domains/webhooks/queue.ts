import { closeBullmqQueue, getBullmqQueue } from "../../platform/bullmq-queue";
import { BULLMQ_QUEUES } from "../../platform/bullmq-queues";
import { PATIENT_RETRY_POLICY, toBullmqRetry } from "../../platform/retry-policy";
import type { WebhookOutboundJobData } from "./ports";

export function getWebhookOutboundQueue() {
  return getBullmqQueue<WebhookOutboundJobData>(BULLMQ_QUEUES.WEBHOOK_OUTBOUND, {
    defaultJobOptions: {
      ...toBullmqRetry(PATIENT_RETRY_POLICY),
      removeOnComplete: { count: 500 },
      removeOnFail: { count: 200 },
    },
  });
}

export async function closeWebhookOutboundQueue(): Promise<void> {
  await closeBullmqQueue(BULLMQ_QUEUES.WEBHOOK_OUTBOUND);
}
