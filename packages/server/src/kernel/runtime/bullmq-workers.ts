import {
  context,
  ROOT_CONTEXT,
  SpanKind,
  SpanStatusCode,
  trace,
  type Attributes,
  type Tracer,
} from "@opentelemetry/api";
import { DelayedError, UnrecoverableError, type Job, Worker, type WorkerOptions } from "bullmq";
import { noteSwallowed } from "../../platform/swallowed";
import type { ErrorObservationSink } from "../errors/error-observation";
import { ERROR_SERVICE_WORKER } from "../errors/error-identity";
import { logRaw } from "../../platform/logger";
import { extractTraceCarrier } from "./bullmq-trace";

const SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/**
 * Registry of the in-process BullMQ workers, so shutdown can drain them.
 *
 * Every domain starts its own worker as a side effect of construction (see each
 * `domains/*\/index.ts`), which is why `RUN_WORKERS=true` — the default — makes an API process host
 * several workers alongside HTTP. Shutdown closed the *queue* objects and nothing else, so the
 * workers' in-flight jobs were abandoned mid-execution on every deploy: a webhook delivery, an email
 * send, a catalog build or an agent run could be killed after it had already started side effects.
 *
 * `worker.close()` is what drains: it stops pulling new jobs and resolves once the job currently in
 * progress has finished. `force` is deliberately not passed — forcing would reproduce the behaviour
 * this exists to fix. If a job never finishes, the entrypoints' existing forced-exit timer still
 * bounds shutdown.
 *
 * Registration happens inside each `start*Worker` rather than at the wiring sites, because the
 * domain objects expose those workers under inconsistent names (`worker`, `outboundWorker`,
 * `deliveryWorker`, …). A registry that a constructor joins cannot be forgotten by wiring.
 */

/**
 * What the registry needs from a worker. Deliberately structural rather than `Worker<T>`: BullMQ's
 * `Worker` is invariant in its job-data type, so `Worker<EmailOutboundJobData>` is *not* assignable
 * to `Worker<unknown>` and a registry typed that way would reject every real worker. Draining only
 * needs `close()`, so that is all this asks for.
 */
export type ClosableWorker = { close(): Promise<void> };

const workers = new Set<ClosableWorker>();

/**
 * The process's worker-failure sink. The composition root registers it before any domain starts
 * its workers, so every `createTracedWorker` gets the same final-failure boundary without each
 * domain remembering to wire it. Like `tracingState` in `tracing.ts`, this is one process-wide
 * late-bound holder deliberately kept in a const object rather than a module-scope `let`.
 */
const workerObservation: { errorSink: ErrorObservationSink | null } = { errorSink: null };

export function registerWorkerErrorObservationSink(sink: ErrorObservationSink | null): void {
  workerObservation.errorSink = sink;
}

export function registerBullmqWorker(worker: ClosableWorker): void {
  workers.add(worker);
}

function errorType(error: unknown): string {
  if (error && typeof error === "object" && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && code.length > 0) return code;
  }
  return error instanceof Error ? error.name : "Error";
}

/** Tenant is safe to attach because every tenant-bearing job contract carries orgId top-level. */
export function jobOrgId(data: unknown): string | undefined {
  if (!data || typeof data !== "object") return undefined;
  const record = data as Record<string, unknown>;
  return typeof record.orgId === "string" && record.orgId.length > 0 ? record.orgId : undefined;
}

type DeferrableJob<T> = Pick<Job<T>, "id" | "name" | "attemptsMade" | "data"> & {
  delay?: number;
  opts?: { delay?: number; repeat?: unknown; attempts?: number };
  discard?: () => void;
};

function isFinalAttempt<T>(job: DeferrableJob<T>): boolean {
  const attempts = job.opts?.attempts ?? 1;
  return attempts <= 1 || job.attemptsMade + 1 >= attempts;
}

/**
 * BullMQ's three terminal-failure routes: exhausting attempts, a discarded job, or an
 * UnrecoverableError (which fails immediately regardless of remaining attempts).
 */
function isTerminalFailure<T>(job: DeferrableJob<T>, error: unknown): boolean {
  // BullMQ keeps `discarded` protected on Job; read the runtime flag without widening the port.
  if ((job as unknown as { discarded?: boolean }).discarded === true) return true;
  if (error instanceof UnrecoverableError) return true;
  if (error instanceof Error && error.name === "UnrecoverableError") return true;
  return isFinalAttempt(job);
}

function workerFailureInput<T>(queueName: string, job: DeferrableJob<T>, error: unknown) {
  const orgId = jobOrgId(job.data) ?? "";
  const record =
    job.data && typeof job.data === "object" ? (job.data as Record<string, unknown>) : {};
  const userId = typeof record.userId === "string" ? record.userId : "";
  const rawSessionId = typeof record.sessionId === "string" ? record.sessionId : "";
  const sessionId = SESSION_ID_RE.test(rawSessionId) ? rawSessionId : "";
  const spanContext = trace.getActiveSpan()?.spanContext();
  const code =
    error && typeof error === "object" && "code" in error
      ? (error as { code?: unknown }).code
      : undefined;
  return {
    source: "worker" as const,
    orgId,
    userId,
    sessionId,
    traceId: spanContext?.traceId ?? "",
    spanId: spanContext?.spanId ?? "",
    requestId: job.id == null ? "" : String(job.id),
    service: ERROR_SERVICE_WORKER,
    route: `job:${queueName}/${job.name}`,
    type: typeof code === "string" && code ? code : error instanceof Error ? error.name : "Error",
    message: error instanceof Error ? error.message : String(error),
    stack: error instanceof Error ? (error.stack ?? "") : "",
    tags: {
      queue: queueName,
      job: job.name,
      attempt: job.attemptsMade + 1,
    },
    count: 1,
  };
}

function recordWorkerFailure<T>(
  queueName: string,
  job: DeferrableJob<T>,
  error: unknown,
  sink: ErrorObservationSink | null = workerObservation.errorSink,
): void {
  if (!sink) return;
  // Empty-org failures would be invisible in every tenant's Errors view; don't create platform noise.
  if (!jobOrgId(job.data)) return;
  try {
    sink.recordInBackground(workerFailureInput(queueName, job, error));
  } catch (cause) {
    // A bug in an observability sink must not turn a failed job into a different failure. It is
    // counted/logged through the swallowed-failure record, never silently discarded.
    noteSwallowed("observability.worker-boundary", cause);
  }
}

/**
 * A retry or delayed/scheduled execution is a new attempt, not a continuation of the original
 * request. It becomes a root linked to the producer context instead of a child that stretches the
 * request's trace across queue time.
 */
function isDeferredJob<T>(job: DeferrableJob<T>): boolean {
  return (
    job.attemptsMade > 0 ||
    (job.delay ?? 0) > 0 ||
    (job.opts?.delay ?? 0) > 0 ||
    job.opts?.repeat != null
  );
}

/**
 * One traced job execution: extract the producer's W3C carrier, start an active CONSUMER span, and
 * run the processor inside it so every domain span below is a child instead of a detached root.
 */
export async function runTracedJob<T>(
  queueName: string,
  job: DeferrableJob<T>,
  processor: () => unknown | Promise<unknown>,
  tracer: Tracer = trace.getTracer("noname-server.bullmq-worker"),
  onFinalFailure: ((queueName: string, job: DeferrableJob<T>, error: unknown) => void) | null = (
    queueName,
    failedJob,
    error,
  ) => recordWorkerFailure(queueName, failedJob, error),
): Promise<unknown> {
  const attributes: Attributes = {
    "messaging.system": "bullmq",
    "messaging.destination.name": queueName,
    "bullmq.queue": queueName,
    "bullmq.job.name": job.name,
    "bullmq.job.id": String(job.id ?? ""),
    "bullmq.attempt": job.attemptsMade + 1,
  };
  const orgId = jobOrgId(job.data);
  if (orgId) attributes["org.id"] = orgId;
  const jobRecord =
    job.data && typeof job.data === "object" ? (job.data as Record<string, unknown>) : {};
  if (typeof jobRecord.userId === "string" && jobRecord.userId.length > 0) {
    attributes["user.id"] = jobRecord.userId;
  }
  const jobSessionId = typeof jobRecord.sessionId === "string" ? jobRecord.sessionId : "";
  if (SESSION_ID_RE.test(jobSessionId)) attributes["session.id"] = jobSessionId;

  const producerContext = extractTraceCarrier(job.data);
  const deferred = isDeferredJob(job);
  const producerSpanContext = producerContext
    ? trace.getSpan(producerContext)?.spanContext()
    : undefined;
  const parentContext = deferred ? ROOT_CONTEXT : (producerContext ?? ROOT_CONTEXT);
  const links =
    deferred && producerSpanContext && trace.isSpanContextValid(producerSpanContext)
      ? [{ context: producerSpanContext }]
      : undefined;
  return context.with(parentContext, () =>
    tracer.startActiveSpan(
      `bullmq.process ${queueName}`,
      { kind: SpanKind.CONSUMER, attributes, ...(links ? { links } : {}) },
      async (span) => {
        try {
          return await processor();
        } catch (error) {
          // DelayedError is BullMQ's normal "reschedule this job" control flow (e.g. agent rate
          // limits), not a failed execution.
          if (!(error instanceof DelayedError)) {
            span.setAttribute("error.type", errorType(error));
            span.recordException(error instanceof Error ? error : new Error(String(error)));
            span.setStatus({ code: SpanStatusCode.ERROR });
            // Only a terminal failure is an occurrence: attempts exhausted, job.discard(), or
            // UnrecoverableError. Intermediate failures that later succeed and DelayedError are not.
            if (isTerminalFailure(job, error)) {
              onFinalFailure?.(queueName, job, error);
            }
          }
          throw error;
        } finally {
          span.end();
        }
      },
    ),
  );
}

/**
 * Every BullMQ worker is created here: registering for shutdown and applying the carrier/span wrapper
 * cannot be forgotten at one of the domain call sites. Delayed/cron jobs without a carrier stay roots.
 */
export function createTracedWorker<T>(
  queueName: string,
  processor: (job: Job<T>, token?: string) => unknown | Promise<unknown>,
  options: WorkerOptions,
): Worker<T> {
  const worker = new Worker<T>(
    queueName,
    (job, token) => runTracedJob(queueName, job, () => processor(job, token)),
    options,
  );
  registerBullmqWorker(worker);
  return worker;
}

/** Number of registered workers. Test-only introspection. */
export function registeredBullmqWorkerCount(): number {
  return workers.size;
}

/**
 * Stop every registered worker and wait for in-flight jobs. Never throws: a failure to close one
 * worker must not strand the others, and shutdown has to reach `process.exit` either way.
 */
export async function closeAllBullmqWorkers(): Promise<void> {
  const closing = [...workers];
  workers.clear();
  if (closing.length === 0) return;

  const results = await Promise.allSettled(closing.map((worker) => worker.close()));
  const failed = results.filter((result) => result.status === "rejected").length;
  if (failed > 0) {
    logRaw("warn", `[shutdown] ${failed}/${closing.length} worker(s) failed to close cleanly`);
  }
}

/** Test-only: drop registrations between test files. */
export function resetBullmqWorkersForTests(): void {
  workers.clear();
}
