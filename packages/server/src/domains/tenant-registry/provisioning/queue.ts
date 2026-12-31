import { DEFAULT_RETRY_POLICY, toBullmqRetry } from "@noname/retry";
import { type Queue, Worker } from "bullmq";
import { closeBullmqQueue, getBullmqQueue } from "../../../kernel/runtime/bullmq-queue";
import type { ErrorObservationSink } from "../../../kernel/errors/error-observation";
import { BULLMQ_QUEUES } from "../../../kernel/runtime/bullmq-queues";
import { injectTraceCarrier } from "../../../kernel/runtime/bullmq-trace";
import { createTracedWorker } from "../../../kernel/runtime/bullmq-workers";
import { getRedisConnection } from "../../../kernel/runtime/redis";
import { noteSwallowed } from "../../../platform/swallowed";
import { workerConcurrency, workersEnabled } from "../../../platform/worker-runtime";
import type { ProvisioningService } from "./ports";

export type ProvisioningJobData = { orgId: string };

/** The options a provisioning job is added with; named so the test asserts the retry contract, not a copy. */
type ProvisioningJobOptions = NonNullable<Parameters<Queue<ProvisioningJobData>["add"]>[2]>;

/**
 * The job id is the tenant, so two requests for the same tenant cannot run two provisionings at once.
 *
 * It is also what makes a re-enqueue **not** a new run unless the old one is gone: BullMQ 5's duplicate
 * handling returns the existing job instead of pushing a second one. That is the right default (one run per
 * tenant) and the wrong behaviour for a retry, which is why `enqueueProvisioningOn` looks at the state first.
 */
export function provisioningJobId(orgId: string): string {
  return `provisioning-${orgId}`;
}

/** States in which a job will never run again by itself. A re-enqueue has to replace these. */
const TERMINAL_JOB_STATES = new Set(["failed", "completed"]);

/**
 * The slice of BullMQ this module needs.
 *
 * Narrowed so the re-enqueue rule is testable without Redis: the bug it fixes was invisible precisely because
 * the only thing that could observe it was a real queue.
 */
export type ProvisioningQueuePort = {
  getJob(
    jobId: string,
  ): Promise<{ getState(): Promise<string>; remove(): Promise<void> } | undefined | null>;
  add(name: string, data: ProvisioningJobData, options: ProvisioningJobOptions): Promise<unknown>;
};

/**
 * Enqueue a provisioning run for a tenant, replacing a terminal job if there is one.
 *
 * `retry` on the signup surface exists for the tenant whose run **failed**. Adding with the same `jobId` while
 * that failed job is still retained (`removeOnFail: 200`) returns the retained job without pushing anything, so
 * the retry reported an attempt while no run happened — the second P1 of the delta review. Reading the state and
 * removing a terminal job first is what makes "retry" mean "run again"; a waiting/active/delayed job is left
 * alone, which keeps the one-run-per-tenant invariant.
 *
 * Returns `"enqueued"` when a job was pushed, `"already-running"` when a live job already covers this tenant.
 */
export async function enqueueProvisioningOn(
  queue: ProvisioningQueuePort,
  orgId: string,
): Promise<"enqueued" | "already-running"> {
  const jobId = provisioningJobId(orgId);
  const existing = await queue.getJob(jobId);
  if (existing) {
    const state = await existing.getState();
    if (!TERMINAL_JOB_STATES.has(state)) return "already-running";
    // Best effort by design: if another replica removed it in the meantime, the `add` below is idempotent by
    // `jobId` anyway — the only bad outcome would be two jobs, and the id makes that impossible. The failure is
    // still **counted** (SRV-C-05): a sweep/cleanup that silently stops working must be visible in the metric, and
    // the guard in `platform/error-taxonomy.test.ts` rejects a bare `.catch(() => …)` here for that reason.
    await existing.remove().catch((cause: unknown) => {
      noteSwallowed("provisioning.remove_terminal_job", cause);
    });
  }

  await queue.add(
    "provision",
    { orgId, ...injectTraceCarrier() },
    {
      // BullMQ 5 refuses ":" in a custom job id — it is reserved for its own key layout.
      jobId,
      ...toBullmqRetry(DEFAULT_RETRY_POLICY),
      backoff: { type: "exponential", delay: 2_000 },
      removeOnComplete: 100,
      removeOnFail: 200,
    },
  );
  return "enqueued";
}

export function getProvisioningQueue() {
  return getBullmqQueue<ProvisioningJobData>(BULLMQ_QUEUES.PROVISIONING);
}

export async function enqueueProvisioning(orgId: string): Promise<void> {
  await enqueueProvisioningOn(getProvisioningQueue(), orgId);
}

export function startProvisioningWorker(
  service: ProvisioningService,
  errorSink: ErrorObservationSink | null = null,
): Worker | null {
  if (!workersEnabled()) return null;

  const worker = createTracedWorker<ProvisioningJobData>(
    BULLMQ_QUEUES.PROVISIONING,
    async (job) => {
      await service.run(job.data.orgId);
    },
    {
      connection: getRedisConnection(),
      concurrency: workerConcurrency("PROVISIONING_CONCURRENCY", 2),
    },
    errorSink,
  );

  return worker;
}

export async function closeProvisioningQueue(): Promise<void> {
  await closeBullmqQueue(BULLMQ_QUEUES.PROVISIONING);
}
