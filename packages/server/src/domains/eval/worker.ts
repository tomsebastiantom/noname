import { Worker } from "bullmq";
import { BULLMQ_QUEUES } from "../../platform/bullmq-queues";
import { registerBullmqWorker } from "../../platform/bullmq-workers";
import { getRedisConnection } from "../../platform/redis";
import { workerConcurrency, workersEnabled } from "../../platform/worker-runtime";
import type { EvidenceService } from "../evidence/ports";
import { type EvalJobData, executeEvalJob } from "./job";
import type { EvalResultStore } from "./ports";

/** Everything the eval worker needs, owned by the composition root. */
export type EvalWorkerDeps = {
  evidence: EvidenceService;
  results: EvalResultStore;
};

/**
 * Eval worker — drains `{eval-runs}` in its own process slice.
 *
 * The long `lockDuration` is deliberate: a sweep renders many routes and can outlive a default lock.
 * Concurrency stays low because each job may hold a browser context.
 */
export function startEvalWorker(deps: EvalWorkerDeps): Worker<EvalJobData> | null {
  if (!workersEnabled()) return null;

  const worker = new Worker<EvalJobData>(
    BULLMQ_QUEUES.EVAL,
    async (job) => executeEvalJob(job.data, deps),
    {
      connection: getRedisConnection(),
      concurrency: workerConcurrency("EVAL_WORKER_CONCURRENCY", 1),
      lockDuration: 120_000,
    },
  );

  registerBullmqWorker(worker);
  return worker;
}
