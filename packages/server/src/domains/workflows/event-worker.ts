import { Worker } from "bullmq";
import type { ErrorObservationSink } from "../../kernel/errors/error-observation";
import { ConflictError } from "../../kernel/errors/domain-error";
import { BULLMQ_QUEUES } from "../../kernel/runtime/bullmq-queues";
import { createTracedWorker } from "../../kernel/runtime/bullmq-workers";
import { getRedisConnection } from "../../kernel/runtime/redis";
import { workerConcurrency, workersEnabled } from "../../platform/worker-runtime";
import type { WorkflowQueueJob } from "./event-queue";
import type { WorkflowService } from "./service";

/**
 * Delivers workflow events off the request path (SRV-EX-12).
 *
 * The route validates and answers 202; this worker resolves the waiting runs and retries on failure. `deliverEvent` is idempotent per (event, correlation key) —
 * it settles each waiting run once — so a BullMQ retry cannot advance the same run twice.
 */
export function startWorkflowEventWorker(
  service: WorkflowService,
  errorSink: ErrorObservationSink | null = null,
): Worker<WorkflowQueueJob> | null {
  if (!workersEnabled()) return null;
  const worker = createTracedWorker<WorkflowQueueJob>(
    BULLMQ_QUEUES.WORKFLOWS,
    async (job) => {
      if (job.data.kind === "agent-wake") {
        const wake = await service.wakeAgentChild(
          job.data.orgId,
          job.data.childRunId,
          job.data.terminalAt ? new Date(job.data.terminalAt) : undefined,
        );
        if (wake.retry) {
          // The parent was still running its own advance; retry this durable wake later instead
          // of losing it. The recovery sweep remains the final safety net.
          throw new ConflictError("Workflow parent is still running; retry agent-child wake");
        }
        return;
      }
      await service.deliverEvent(
        job.data.orgId,
        job.data.event,
        job.data.payload,
        job.data.correlationKey,
        // No `limit`: the service's default applies. The workflow scope **is** passed: a job enqueued by a scoped
        // token may only advance that workflow's waits (A3).
        undefined,
        job.data.workflowId ?? null,
      );
    },
    {
      connection: getRedisConnection(),
      concurrency: workerConcurrency("WORKFLOW_EVENT_WORKER_CONCURRENCY", 4),
      removeOnComplete: { count: 1000 },
      removeOnFail: { count: 500 },
    },
    errorSink,
  );
  return worker;
}
