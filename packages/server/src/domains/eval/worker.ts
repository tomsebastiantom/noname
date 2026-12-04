import { Worker } from "bullmq";
import { BULLMQ_QUEUES } from "../../kernel/runtime/bullmq-queues";
import { registerBullmqWorker } from "../../kernel/runtime/bullmq-workers";
import { evalJobFailures } from "../../kernel/runtime/metrics";
import { getRedisConnection } from "../../kernel/runtime/redis";
import { workerConcurrency, workersEnabled } from "../../platform/worker-runtime";
import type { EvidenceService } from "../evidence/ports";
import { type EvalJobData, type EvalJobDeps, executeEvalJob } from "./job";
import type { EvalResultStore } from "./ports";

/** Everything the eval worker needs, owned by the composition root. */
export type EvalWorkerDeps = {
  evidence: EvidenceService;
  results: EvalResultStore;
  /** The vertical's machine definitions, from the composition root's manifest (VER-04). Required so a missing wiring fails to compile. */
  machineDefinitions: NonNullable<EvalJobDeps["machineDefinitions"]>;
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
    async (job) =>
      executeEvalJob(job.data, {
        evidence: deps.evidence,
        results: deps.results,
        machineDefinitions: deps.machineDefinitions,
      }),
    {
      connection: getRedisConnection(),
      concurrency: workerConcurrency("EVAL_WORKER_CONCURRENCY", 1),
      lockDuration: 120_000,
    },
  );

  // A failed job used to be visible only in Redis; the counter makes "did the sweep run, and did it fail?" answerable
  // (EVAL-02).
  worker.on("failed", () => {
    evalJobFailures.inc({ queue: BULLMQ_QUEUES.EVAL });
  });

  registerBullmqWorker(worker);
  return worker;
}
