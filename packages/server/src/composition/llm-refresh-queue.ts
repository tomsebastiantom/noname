import type { LlmModelRefreshAttempt } from "@noname/contracts";
import { DEFAULT_RETRY_POLICY, toBullmqRetry } from "@noname/retry";
import { type Queue, Worker } from "bullmq";
import {
  acceptedAttempt,
  attemptFromJobSnapshot,
  LLM_REFRESH_JOB_NAME,
  type LlmModelRefreshJobInput,
  type LlmModelRefreshQueuePort,
  type LlmRefreshAuditSink,
  type LlmRefreshJobSnapshot,
  llmRefreshJobId,
  processLlmRefreshJob,
} from "../domains/llm/refresh-attempt";
import type { LlmService } from "../domains/llm/service";
import { closeBullmqQueue, getBullmqQueue } from "../kernel/runtime/bullmq-queue";
import { BULLMQ_QUEUES } from "../kernel/runtime/bullmq-queues";
import { injectTraceCarrier } from "../kernel/runtime/bullmq-trace";
import { registerBullmqWorker } from "../kernel/runtime/bullmq-workers";
import { getRedisConnection } from "../kernel/runtime/redis";
import { noteSwallowed } from "../platform/swallowed";
import { workerConcurrency, workersEnabled } from "../platform/worker-runtime";

/**
 * Durable LLM model-refresh queue (D-044), following the tenant-provisioning queue precedent:
 *
 * - job id is the provider id, so two clicks (or two credentials on the same provider) coalesce to
 *   one fetch/import; a terminal (failed/completed) retained job is replaced so an explicit retry
 *   runs again;
 * - the job carries the actor + audit org so the worker writes the completion/failure audit, not
 *   the request handler;
 * - BullMQ retries with the shared policy; exhausted/failed/unknown jobs read back as retryable
 *   failed attempts, never as a spinner;
 * - the job is retained so the GET attempt read survives an API process restart.
 *
 * It lives in `composition/` (not `domains/llm/`) because the LLM domain is a leaf whose import
 * allowlist forbids `bullmq`/`@noname/retry`/`platform/worker-runtime`; the domain owns the attempt
 * mapping and worker body, this file owns only the transport.
 */

type JobLike = LlmRefreshJobSnapshot & {
  data: LlmModelRefreshJobInput;
  getState(): Promise<string>;
  remove(): Promise<void>;
};

/** The slice of BullMQ this module needs (testable without Redis, like the provisioning port). */
export type LlmRefreshQueuePort = {
  getJob(jobId: string): Promise<JobLike | undefined | null>;
  add(
    name: string,
    data: LlmModelRefreshJobInput & Record<string, unknown>,
    options: NonNullable<Parameters<Queue<LlmModelRefreshJobInput>["add"]>[2]>,
  ): Promise<unknown>;
};

const TERMINAL_JOB_STATES = new Set(["failed", "completed"]);

async function snapshotOf(job: JobLike, state: string): Promise<LlmRefreshJobSnapshot> {
  return {
    state,
    data: job.data,
    ...(job.returnvalue !== undefined ? { returnvalue: job.returnvalue } : {}),
    ...(job.failedReason !== undefined ? { failedReason: job.failedReason } : {}),
    ...(typeof job.timestamp === "number" ? { timestamp: job.timestamp } : {}),
    ...(typeof job.processedOn === "number" ? { processedOn: job.processedOn } : {}),
    ...(typeof job.finishedOn === "number" ? { finishedOn: job.finishedOn } : {}),
  };
}

/**
 * Enqueue one provider refresh, coalescing with a live job and replacing a terminal one.
 * Returns `enqueued:false` for a coalesced click, which the POST surfaces as the existing attempt.
 */
export async function enqueueLlmRefreshOn(
  queue: LlmRefreshQueuePort,
  input: LlmModelRefreshJobInput,
): Promise<{ enqueued: boolean; attempt: LlmModelRefreshAttempt }> {
  const jobId = llmRefreshJobId(input.providerId);
  const existing = await queue.getJob(jobId);
  if (existing) {
    const state = await existing.getState();
    if (!TERMINAL_JOB_STATES.has(state)) {
      return {
        enqueued: false,
        attempt: attemptFromJobSnapshot(input.providerId, await snapshotOf(existing, state)),
      };
    }
    await existing.remove().catch((cause: unknown) => {
      noteSwallowed("llm.refresh.remove_terminal_job", cause);
    });
  }
  await queue.add(
    LLM_REFRESH_JOB_NAME,
    { ...input, ...injectTraceCarrier() },
    {
      jobId,
      ...toBullmqRetry(DEFAULT_RETRY_POLICY),
      backoff: { type: "exponential", delay: 2_000 },
      removeOnComplete: 100,
      removeOnFail: 200,
    },
  );
  return {
    enqueued: true,
    attempt: acceptedAttempt(input, new Date().toISOString()),
  };
}

/** Read the retained provider job as a wire attempt; absent means no attempt exists yet. */
export async function readLlmRefreshAttemptOn(
  queue: LlmRefreshQueuePort,
  providerId: string,
): Promise<LlmModelRefreshAttempt | null> {
  const job = await queue.getJob(llmRefreshJobId(providerId));
  if (!job) return null;
  const state = await job.getState();
  return attemptFromJobSnapshot(providerId, await snapshotOf(job, state));
}

export function getLlmRefreshQueue() {
  return getBullmqQueue<LlmModelRefreshJobInput>(BULLMQ_QUEUES.LLM_REFRESH);
}

/** Wire the real BullMQ queue into the service's narrow queue port. */
export function createBullmqLlmRefreshQueue(): LlmModelRefreshQueuePort {
  const queue = getLlmRefreshQueue();
  const port: LlmRefreshQueuePort = {
    getJob: (jobId) => queue.getJob(jobId) as unknown as Promise<JobLike | undefined>,
    add: (name, data, options) => queue.add(name, data as LlmModelRefreshJobInput, options),
  };
  return {
    enqueue: (input) => enqueueLlmRefreshOn(port, input),
    read: (providerId) => readLlmRefreshAttemptOn(port, providerId),
  };
}

export function startLlmRefreshWorker(
  service: Pick<LlmService, "refreshModels">,
  audit?: LlmRefreshAuditSink,
): Worker | null {
  if (!workersEnabled()) return null;

  const worker = new Worker<LlmModelRefreshJobInput>(
    BULLMQ_QUEUES.LLM_REFRESH,
    async (job) => processLlmRefreshJob(service, audit, job.data),
    {
      connection: getRedisConnection(),
      concurrency: workerConcurrency("LLM_REFRESH_CONCURRENCY", 2),
    },
  );

  registerBullmqWorker(worker);
  return worker;
}

export async function closeLlmRefreshQueue(): Promise<void> {
  await closeBullmqQueue(BULLMQ_QUEUES.LLM_REFRESH);
}
