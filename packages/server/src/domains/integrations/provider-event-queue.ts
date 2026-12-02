import { getBullmqQueue } from "../../platform/bullmq-queue";
import { BULLMQ_QUEUES } from "../../platform/bullmq-queues";
import { PATIENT_RETRY_POLICY, toBullmqRetry } from "../../platform/retry-policy";
import type { ProviderForwardedEvent } from "./provider-events";

export interface ProviderEventJob {
  event: ProviderForwardedEvent;
}

export function getProviderEventQueue() {
  return getBullmqQueue<ProviderEventJob>(BULLMQ_QUEUES.PROVIDER_EVENTS, {
    defaultJobOptions: {
      ...toBullmqRetry(PATIENT_RETRY_POLICY),
      removeOnComplete: { count: 1000 },
      removeOnFail: { count: 500 },
    },
  });
}
