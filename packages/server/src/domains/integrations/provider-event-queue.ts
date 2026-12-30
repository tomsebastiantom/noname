import { PATIENT_RETRY_POLICY, toBullmqRetry } from "@noname/retry";
import { getBullmqQueue } from "../../kernel/runtime/bullmq-queue";
import { BULLMQ_QUEUES } from "../../kernel/runtime/bullmq-queues";
import type { ProviderForwardedEvent } from "./provider-events";

export interface ProviderEventJob {
  orgId: string;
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
