import { Worker } from "bullmq";
import type { ErrorObservationSink } from "../../kernel/errors/error-observation";
import { BULLMQ_QUEUES } from "../../kernel/runtime/bullmq-queues";
import { createTracedWorker } from "../../kernel/runtime/bullmq-workers";
import { getRedisConnection } from "../../kernel/runtime/redis";
import { workersEnabled } from "../../platform/worker-runtime";
import type { BroadcastJobData } from "./broadcast-queue";
import type { NotificationsService } from "./ports";

const BATCH_SIZE = 200;
const MAX_BATCHES_PER_JOB = 100;

/**
 * Drains a queued broadcast in bounded batches. Bounded on purpose: one enormous broadcast must not
 * monopolise the worker for an hour — it finishes across jobs, and the cursor makes that safe.
 */
export function startCommsBroadcastWorker(deps: {
  runBatch: NotificationsService["runBroadcastBatch"];
  errorSink?: ErrorObservationSink | null;
}): Worker<BroadcastJobData> | null {
  if (!workersEnabled()) return null;

  const worker = createTracedWorker<BroadcastJobData>(
    BULLMQ_QUEUES.COMMS_BROADCAST,
    async (job) => {
      for (let batch = 0; batch < MAX_BATCHES_PER_JOB; batch += 1) {
        const progress = await deps.runBatch(job.data.broadcastId, BATCH_SIZE);
        if (!progress || progress.done) return progress;
      }
      // More work remains; the job completes and a later tick continues from the cursor.
      return { done: false };
    },
    {
      connection: getRedisConnection(),
      concurrency: 2,
      removeOnComplete: { count: 50 },
      removeOnFail: { count: 50 },
    },
    deps.errorSink ?? null,
  );

  return worker;
}
