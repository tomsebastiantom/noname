import { DEFAULT_RETRY_POLICY, toBullmqRetry } from "@noname/retry";
import { type Queue, Worker } from "bullmq";
import { closeBullmqQueue, getBullmqQueue } from "../../../kernel/runtime/bullmq-queue";
import type { ErrorObservationSink } from "../../../kernel/errors/error-observation";
import { BULLMQ_QUEUES } from "../../../kernel/runtime/bullmq-queues";
import { injectTraceCarrier } from "../../../kernel/runtime/bullmq-trace";
import { createTracedWorker } from "../../../kernel/runtime/bullmq-workers";
import { getRedisConnection } from "../../../kernel/runtime/redis";
import { logRaw } from "../../../platform/logger";
import { noteSwallowed } from "../../../platform/swallowed";
import { workerConcurrency, workersEnabled } from "../../../platform/worker-runtime";
import type { NotificationTemplateRepairProgress } from "./notification-template-repair";

export type NotificationTemplateRepairJobData = { runId: string };

/** The job options a durable repair is added with; named so the test pins the retry contract. */
type NotificationTemplateRepairJobOptions = NonNullable<
  Parameters<Queue<NotificationTemplateRepairJobData>["add"]>[2]
>;

/** BullMQ 5 refuses ":" in a custom job id; one run has one job. */
export function notificationTemplateRepairJobId(runId: string): string {
  return `notification-template-repair-${runId}`;
}

const TERMINAL_JOB_STATES = new Set(["failed", "completed", "unknown", "stalled"]);

/** During processing BullMQ has not incremented `attemptsMade` for the current attempt yet. */
export function isFinalNotificationTemplateRepairAttempt(
  attemptsMade: number,
  attempts: number,
): boolean {
  return attemptsMade + 1 >= attempts;
}

/**
 * The Worker `failed` event fires on every failed attempt, including ones BullMQ will retry. A
 * terminal failure has `finishedOn` set; BullMQ also terminal-fails with an `UnrecoverableError`
 * (e.g. maxStalledCount exhaustion) where `attemptsMade` can still be below `attempts`, so attempt
 * equality is not a safe terminality signal.
 */
export function isTerminalNotificationTemplateRepairJobFailure(
  job: { finishedOn?: number; attemptsMade?: number; opts?: { attempts?: number } },
  error: unknown,
): boolean {
  if (job.finishedOn !== undefined) return true;
  return error instanceof Error && error.name === "UnrecoverableError";
}

/** The slice of BullMQ this module needs, so retry/coalesce rules are testable without Redis. */
export type NotificationTemplateRepairQueuePort = {
  getJob(
    jobId: string,
  ): Promise<{ getState(): Promise<string>; remove(): Promise<void> } | undefined | null>;
  add(
    name: string,
    data: NotificationTemplateRepairJobData,
    options: NotificationTemplateRepairJobOptions,
  ): Promise<unknown>;
};

/**
 * Enqueue the one job for a run, replacing a retained terminal/unknown job so a retry of the same
 * durable run (crash recovery) actually runs again from its committed cursor.
 */
export async function enqueueNotificationTemplateRepairOn(
  queue: NotificationTemplateRepairQueuePort,
  runId: string,
): Promise<"enqueued" | "already-running"> {
  const jobId = notificationTemplateRepairJobId(runId);
  const existing = await queue.getJob(jobId);
  if (existing) {
    const state = await existing.getState();
    if (!TERMINAL_JOB_STATES.has(state)) return "already-running";
    await existing.remove().catch((cause: unknown) => {
      noteSwallowed("notification-template-repair.remove_terminal_job", cause);
    });
  }
  await queue.add(
    "repair",
    { runId, ...injectTraceCarrier() },
    {
      jobId,
      ...toBullmqRetry(DEFAULT_RETRY_POLICY),
      backoff: { type: "exponential", delay: 5_000 },
      removeOnComplete: 100,
      removeOnFail: 200,
    },
  );
  return "enqueued";
}

export function getNotificationTemplateRepairQueue() {
  return getBullmqQueue<NotificationTemplateRepairJobData>(
    BULLMQ_QUEUES.NOTIFICATION_TEMPLATE_REPAIR,
  );
}

export async function enqueueNotificationTemplateRepair(runId: string): Promise<void> {
  await enqueueNotificationTemplateRepairOn(getNotificationTemplateRepairQueue(), runId);
}

export type NotificationTemplateRepairWorkerContext = {
  runId: string;
  isFinalAttempt: boolean;
  updateProgress: (progress: NotificationTemplateRepairProgress) => Promise<void>;
};

export type NotificationTemplateRepairWorkerDeps = {
  processRun: (context: NotificationTemplateRepairWorkerContext) => Promise<unknown>;
  /** Covers job failures BullMQ records without running the processor again (e.g. stalls). */
  markFailed: (input: { runId: string; error: string }) => Promise<unknown>;
  errorSink?: ErrorObservationSink | null;
};

export function startNotificationTemplateRepairWorker(
  deps: NotificationTemplateRepairWorkerDeps,
): Worker | null {
  if (!workersEnabled()) return null;

  const worker = createTracedWorker<NotificationTemplateRepairJobData>(
    BULLMQ_QUEUES.NOTIFICATION_TEMPLATE_REPAIR,
    async (job) => {
      const attempts = job.opts.attempts ?? 1;
      await deps.processRun({
        runId: job.data.runId,
        isFinalAttempt: isFinalNotificationTemplateRepairAttempt(job.attemptsMade, attempts),
        updateProgress: async (progress) => {
          await job.updateProgress(progress);
        },
      });
    },
    {
      connection: getRedisConnection(),
      concurrency: workerConcurrency("NOTIFICATION_TEMPLATE_REPAIR_CONCURRENCY", 1),
      // A worker crash stalls the job; allow BullMQ's stalled checker to retry it from the durable
      // cursor instead of failing the job on the first lost worker.
      maxStalledCount: 5,
    },
    deps.errorSink ?? null,
  );

  worker.on("failed", (job, error) => {
    if (!job) return;
    if (!isTerminalNotificationTemplateRepairJobFailure(job, error)) return;
    void deps
      .markFailed({
        runId: job.data.runId,
        error: error instanceof Error ? error.message : String(error),
      })
      .catch((cause: unknown) => {
        noteSwallowed("notification-template-repair.mark_failed", cause);
      });
  });
  worker.on("error", (error) => {
    logRaw("error", "[notification-template-repair] worker error", error);
  });

  return worker;
}

export async function closeNotificationTemplateRepairQueue(): Promise<void> {
  await closeBullmqQueue(BULLMQ_QUEUES.NOTIFICATION_TEMPLATE_REPAIR);
}
