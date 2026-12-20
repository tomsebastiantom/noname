import { getBullmqQueue } from "../kernel/runtime/bullmq-queue";
import { BULLMQ_QUEUES } from "../kernel/runtime/bullmq-queues";
import { setQueueDepthCollector, setQueueOldestAgeCollector } from "../kernel/runtime/metrics";
import { noteSwallowed } from "../platform/swallowed";
import { workersEnabled } from "../platform/worker-runtime";

/**
 * Starts the background pieces that feed metrics and the transition relay. Extracted from `bootstrap.ts` (SRV-C-01): both blocks are parameter-only, and neither
 * has anything to do with composing domains.
 */
export function startAggregateTransitionDefinitionRelay(options: {
  relay: { start(): void; stop(): Promise<void> };
  registerShutdownTask: (name: string, task: () => Promise<void>) => void;
}): void {
  // Republish transitions whose event was committed but never delivered. Started where background work
  // runs, and stopped on shutdown so a half-marked batch is not abandoned mid-flight.
  if (!workersEnabled()) return;
  options.relay.start();
  options.registerShutdownTask("aggregate-transition-relay", () => options.relay.stop());
}

export function registerQueueDepthCollector(): void {
  // Queue depth for every BullMQ queue. Supplied as a collector so `shared/metrics.ts` stays free of a
  // dependency on the queue layer; the gauge awaits it on each scrape.
  setQueueDepthCollector(async () => {
    const depths: Record<string, Record<string, number>> = {};
    for (const queueName of new Set(Object.values(BULLMQ_QUEUES))) {
      try {
        depths[queueName] = await getBullmqQueue(queueName).getJobCounts();
      } catch (cause) {
        // A queue whose Redis connection is down must not break the whole scrape.
        noteSwallowed("bootstrap.queue-depth", cause);
        depths[queueName] = { unavailable: 1 };
      }
    }
    return depths;
  });
  setQueueOldestAgeCollector(async () => {
    const ages: Record<string, number | null> = {};
    const now = Date.now();
    for (const queueName of new Set(Object.values(BULLMQ_QUEUES))) {
      try {
        // Ascending by job timestamp: the first bounded page contains the oldest waiting/delayed
        // jobs. `delayed` jobs are included, and their `timestamp` is creation time, so the gauge
        // measures how long the oldest queued/delayed job has waited, not how long until it is due.
        const jobs = await getBullmqQueue(queueName).getJobs(["waiting", "delayed"], 0, 49, true);
        const oldest = jobs.reduce<number>(
          (min, job) => Math.min(min, typeof job.timestamp === "number" ? job.timestamp : now),
          now,
        );
        ages[queueName] = jobs.length > 0 ? Math.max(0, (now - oldest) / 1000) : null;
      } catch (cause) {
        noteSwallowed("bootstrap.queue-oldest-age", cause);
        ages[queueName] = null;
      }
    }
    return ages;
  });
}
