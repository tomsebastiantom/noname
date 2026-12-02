import { PATIENT_RETRY_POLICY, toBullmqRetry } from "@noname/retry";
import { getBullmqQueue } from "../../platform/bullmq-queue";
import { BULLMQ_QUEUES } from "../../platform/bullmq-queues";

/** One event delivery. The route validates and answers 202; this is what the worker resolves waiting runs from. */
export interface WorkflowAdvanceJob {
  orgId: string;
  event: string;
  payload: unknown;
  correlationKey: string | null;
}

export function getWorkflowAdvanceQueue() {
  return getBullmqQueue<WorkflowAdvanceJob>(BULLMQ_QUEUES.WORKFLOWS, {
    defaultJobOptions: {
      // Delivery is retried: a half-failed fan-out must not stay half-failed because the request already returned 202.
      ...toBullmqRetry(PATIENT_RETRY_POLICY),
      removeOnComplete: { count: 1000 },
      removeOnFail: { count: 500 },
    },
  });
}

/** Job id derived from the event identity, so a caller that retries the POST does not deliver the same event twice. */
export function workflowAdvanceJobId(job: WorkflowAdvanceJob): string {
  return `wf_advance_${job.orgId}_${job.event}_${job.correlationKey ?? "_unkeyed"}_${hashPayload(job.payload)}`.replaceAll(
    ":",
    "_",
  );
}

function hashPayload(payload: unknown): string {
  const encoded = JSON.stringify(payload ?? null);
  let hash = 0;
  for (let index = 0; index < encoded.length; index += 1) {
    hash = (hash * 31 + encoded.charCodeAt(index)) | 0;
  }
  return Math.abs(hash).toString(36);
}
