import { randomUUID } from "node:crypto";
import type { LlmModelRefreshAttempt } from "@noname/contracts";
import { DEFAULT_RETRY_POLICY, toBullmqRetry } from "@noname/retry";
import { type Queue, Worker } from "bullmq";
import { llmError } from "../domains/llm/errors";
import type { ErrorObservationSink } from "../kernel/errors/error-observation";
import {
  acceptedAttempt,
  attemptFromJobSnapshot,
  LLM_REFRESH_ATTEMPT_MAX_AGE_MS,
  LLM_REFRESH_JOB_NAME,
  type LlmModelRefreshJobInput,
  type LlmModelRefreshQueuePort,
  type LlmRefreshAuditSink,
  type LlmRefreshJobSnapshot,
  llmRefreshJobId,
} from "../domains/llm/refresh-attempt";
import { processLlmRefreshJob } from "../domains/llm/refresh-job";
import type { LlmService } from "../domains/llm/service";
import { getBullmqQueue } from "../kernel/runtime/bullmq-queue";
import { BULLMQ_QUEUES } from "../kernel/runtime/bullmq-queues";
import { injectTraceCarrier } from "../kernel/runtime/bullmq-trace";
import { createTracedWorker } from "../kernel/runtime/bullmq-workers";
import { getRedisConnection } from "../kernel/runtime/redis";
import {
  createRedisMutex,
  createRedisMutexClient,
  type RedisMutex,
} from "../kernel/runtime/redis-mutex";
import { logRaw } from "../platform/logger";
import { noteSwallowed } from "../platform/swallowed";
import { workerConcurrency, workersEnabled } from "../platform/worker-runtime";

/**
 * Durable LLM model-refresh queue (D-044), following the tenant-provisioning queue precedent:
 *
 * - job id is the provider id, so two clicks (or two credentials on the same provider) coalesce to
 *   one fetch/import; a terminal (failed/completed), unknown or stalled retained job is replaced
 *   so an explicit retry runs again;
 * - a bounded per-provider Redis mutex serializes the terminal check/remove/add across replicas, so
 *   a stale remove cannot delete a concurrently added fresh job; an `attemptId` is written into
 *   the job data and checked against the job `add` returns: a retired/racing job can never be
 *   reported as a fresh acceptance, and a failed remove is propagated rather than swallowed;
 * - the job carries the actor + audit org so the worker writes the completion/failure audit, not
 *   the request handler;
 * - BullMQ retries with the shared policy; exhausted/failed/unknown jobs read back as retryable
 *   failed attempts, never as a spinner;
 * - the job is retained so the GET attempt read survives an API process restart.
 *
 * It lives in `composition/` (not `domains/llm/`) because the LLM domain is a leaf whose import
 * allowlist forbids `bullmq`/`@noname/retry`/`platform/worker-runtime`; the domain owns the attempt
 * mapping and worker body (`domains/llm/refresh-job.ts`), this file owns only the transport and
 * the Redis lock client.
 */

type JobLike = Omit<LlmRefreshJobSnapshot, "state" | "data"> & {
  data: LlmModelRefreshJobInput & { attemptId?: string };
  getState(): Promise<string>;
  remove(): Promise<void>;
};

/** The slice of BullMQ this module needs (testable without Redis, like the provisioning port). */
export type LlmRefreshQueuePort = {
  getJob(jobId: string): Promise<JobLike | undefined | null>;
  add(
    name: string,
    data: LlmModelRefreshJobInput & { attemptId?: string } & Record<string, unknown>,
    options: NonNullable<Parameters<Queue<LlmModelRefreshJobInput>["add"]>[2]>,
  ): Promise<JobLike | undefined | null>;
};

/**
 * States a new explicit POST may replace. `unknown`/`stalled` are included: BullMQ reports a
 * stalled/lost job as `unknown`, and treating it as live made retry coalesce forever.
 */
const REPLACEABLE_JOB_STATES = new Set(["failed", "completed", "unknown", "stalled"]);
const LIVE_JOB_STATES = new Set([
  "active",
  "waiting",
  "delayed",
  "prioritized",
  "waiting-children",
  "paused",
]);

function isStaleNonTerminal(job: JobLike, state: string, nowMs: number = Date.now()): boolean {
  // Active/delayed jobs may have waited in the queue before being picked up or backing off; use
  // the last processing activity (`processedOn`) so a long wait followed by a start is not
  // misreported stalled. Waiting jobs have no activity and use their enqueue timestamp.
  const anchor =
    state === "active" || state === "delayed" ? (job.processedOn ?? job.timestamp) : job.timestamp;
  return (
    LIVE_JOB_STATES.has(state) &&
    typeof anchor === "number" &&
    nowMs - anchor > LLM_REFRESH_ATTEMPT_MAX_AGE_MS
  );
}

function conflict(input: LlmModelRefreshJobInput): Error {
  return llmError(
    "LLM_MODEL_REFRESH_CONFLICT",
    "Another credential's model refresh is already queued or running for this provider; retry once it finishes",
    { providerId: input.providerId, credentialId: input.credentialId },
  );
}

function refreshBusy(input: LlmModelRefreshJobInput): Error {
  return llmError(
    "LLM_MODEL_REFRESH_UNAVAILABLE",
    "The model refresh queue is unavailable or busy for this provider; retry the refresh",
    { providerId: input.providerId, credentialId: input.credentialId },
  );
}

/** The per-provider critical-section lock port (the production implementation is Redis). */
export interface LlmRefreshEnqueueLease {
  release(): Promise<void>;
}

export interface LlmRefreshEnqueueLock {
  /** Acquire the provider lock within a bounded wait; `null` means held or unavailable. */
  acquire(providerId: string): Promise<LlmRefreshEnqueueLease | null>;
}

export const LLM_REFRESH_ENQUEUE_LOCK_PREFIX = "noname:llm:refresh:enqueue";
export const LLM_REFRESH_ENQUEUE_LOCK_TTL_MS = 5_000;
export const LLM_REFRESH_ENQUEUE_LOCK_WAIT_MS = 1_000;
export const LLM_REFRESH_ENQUEUE_LOCK_RETRY_MS = 25;

/**
 * Build a provider lock over one bounded queue-Redis client. The mutex is lazy and owned by
 * this lock instance: the composition root creates the queue port once on the first refresh
 * request, so there is one client per process and no Redis connection at boot.
 */
function createLlmRefreshEnqueueLock(): LlmRefreshEnqueueLock {
  let mutex: RedisMutex | null = null;
  function refreshEnqueueMutex(): RedisMutex {
    mutex ??= createRedisMutex({
      client: createRedisMutexClient(),
      keyPrefix: LLM_REFRESH_ENQUEUE_LOCK_PREFIX,
      ttlMs: LLM_REFRESH_ENQUEUE_LOCK_TTL_MS,
      waitMs: LLM_REFRESH_ENQUEUE_LOCK_WAIT_MS,
      retryDelayMs: LLM_REFRESH_ENQUEUE_LOCK_RETRY_MS,
    });
    return mutex;
  }
  return {
    async acquire(providerId) {
      const lease = await refreshEnqueueMutex().acquire(providerId);
      return lease
        ? {
            release: async () => {
              await lease.release();
            },
          }
        : null;
    },
  };
}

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
  lock: LlmRefreshEnqueueLock,
): Promise<{ enqueued: boolean; attempt: LlmModelRefreshAttempt }> {
  let lease: LlmRefreshEnqueueLease | null;
  try {
    lease = await lock.acquire(input.providerId);
  } catch (cause) {
    noteSwallowed("llm-refresh.enqueue-lock", cause);
    throw refreshBusy(input);
  }
  if (!lease) throw refreshBusy(input);
  try {
    const jobId = llmRefreshJobId(input.providerId);
    // Everything from the terminal check through remove + add runs under the provider lock:
    // another replica cannot add a fresh job between our read and our stale remove.
    const existing = await queue.getJob(jobId);
    if (existing) {
      const state = await existing.getState();
      const replaceable = REPLACEABLE_JOB_STATES.has(state) || isStaleNonTerminal(existing, state);
      if (!replaceable) {
        // Coalesce only double-clicks of THIS credential. Another credential's live job uses that
        // key, so silently attaching this request to it would be wrong provenance/cross-key.
        if (existing.data?.credentialId !== input.credentialId) throw conflict(input);
        return {
          enqueued: false,
          attempt: attemptFromJobSnapshot(input.providerId, await snapshotOf(existing, state)),
        };
      }
      // A failed remove is NOT swallowed: adding with the same jobId would return the retained old
      // job while the caller reported a fresh attempt. Propagate so the request fails retryably.
      await existing.remove();
    }
    const attemptId = randomUUID();
    const added = await queue.add(
      LLM_REFRESH_JOB_NAME,
      { ...input, attemptId, ...injectTraceCarrier() },
      {
        jobId,
        ...toBullmqRetry(DEFAULT_RETRY_POLICY),
        backoff: { type: "exponential", delay: 2_000 },
        removeOnComplete: 100,
        removeOnFail: 200,
      },
    );
    if (!added) {
      throw llmError(
        "LLM_MODEL_REFRESH_UNAVAILABLE",
        "The model refresh queue did not return the accepted job",
      );
    }
    if (added.data?.attemptId !== attemptId) {
      // Defensive: the lock bounds the critical section, but if it expired mid-operation another
      // replica's job may still be returned by `add`. Report the coalesced attempt truthfully.
      const state = await added.getState();
      if (added.data?.credentialId !== input.credentialId) throw conflict(input);
      return {
        enqueued: false,
        attempt: attemptFromJobSnapshot(input.providerId, await snapshotOf(added, state)),
      };
    }
    return {
      enqueued: true,
      attempt: acceptedAttempt(input, new Date().toISOString()),
    };
  } finally {
    try {
      await lease.release();
    } catch (cause) {
      // The lock TTL is the backstop; a failed release must not turn an accepted/coalesced enqueue
      // into a retryable failure. The outcome is already decided and returned by this point.
      noteSwallowed("llm-refresh.enqueue-lock-release", cause);
    }
  }
}

/**
 * Read the retained provider job as a wire attempt for THIS credential only. A job started by
 * another credential on the same provider returns null, so credential A's GET can never reveal
 * credential B's attempt id/outcome.
 */
export async function readLlmRefreshAttemptOn(
  queue: LlmRefreshQueuePort,
  providerId: string,
  credentialId: string,
): Promise<LlmModelRefreshAttempt | null> {
  const job = await queue.getJob(llmRefreshJobId(providerId));
  if (!job) return null;
  if (job.data?.credentialId !== credentialId) return null;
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
    getJob: (jobId) => queue.getJob(jobId),
    add: (name, data, options) => queue.add(name, { ...data, ...injectTraceCarrier() }, options),
  };
  const lock = createLlmRefreshEnqueueLock();
  return {
    enqueue: (input) => enqueueLlmRefreshOn(port, input, lock),
    read: (providerId, credentialId) => readLlmRefreshAttemptOn(port, providerId, credentialId),
  };
}

export function startLlmRefreshWorker(
  service: Pick<LlmService, "refreshModels">,
  audit: LlmRefreshAuditSink,
  errorSink: ErrorObservationSink | null = null,
): Worker | null {
  if (!workersEnabled()) return null;

  const worker = createTracedWorker<LlmModelRefreshJobInput>(
    BULLMQ_QUEUES.LLM_REFRESH,
    async (job) => processLlmRefreshJob(service, audit, job.data, logRaw),
    {
      connection: getRedisConnection(),
      concurrency: workerConcurrency("LLM_REFRESH_CONCURRENCY", 2),
    },
    errorSink,
  );

  return worker;
}
