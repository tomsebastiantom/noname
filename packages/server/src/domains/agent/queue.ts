import { DEFAULT_RETRY_POLICY, SINGLE_ATTEMPT_POLICY, toBullmqRetry } from "@noname/retry";
import { context as otelContext, trace as otelTrace } from "@opentelemetry/api";
import { closeBullmqQueue, getBullmqQueue } from "../../kernel/runtime/bullmq-queue";
import { BULLMQ_QUEUES } from "../../kernel/runtime/bullmq-queues";
import { injectTraceCarrier } from "../../kernel/runtime/bullmq-trace";

export interface AgentJobData {
  taskId: string;
  orgId: string;
  type: string;
  prompt: string;
  input: Record<string, unknown>;
  traceparent?: string;
  tracestate?: string;
}

export function getAgentQueue() {
  return getBullmqQueue<AgentJobData>(BULLMQ_QUEUES.AGENT);
}

/** The fields a task row must have to become a job. */
export interface EnqueueableAgentTask {
  id: string;
  orgId: string;
  type: string;
  prompt: string;
  input: Record<string, unknown>;
  /**
   * Deduplication key for a replayable enqueue (approval resume). BullMQ treats an add with the
   * same jobId as the existing job, so a retried decision/enqueue cannot run the resume twice.
   */
  jobId?: string;
}

/**
 * The one place an agent job is created (F1 review round).
 *
 * Creation used to be the only producer; the resume path reset a parked run to `pending` and nothing ever enqueued
 * it, so park → approve → draft could not happen. Resume uses this helper; the reclaim sweeper does **not** yet
 * (recorded defect: `routes/schedules.ts` flips abandoned runs to `pending` without enqueuing them — integrator
 * 2-line fix, see docs/progress/L8.md).
 */
export async function enqueueAgentTask(task: EnqueueableAgentTask): Promise<void> {
  const queue = getAgentQueue();
  const add = () =>
    queue.add(
      task.type,
      {
        taskId: task.id,
        orgId: task.orgId,
        type: task.type,
        prompt: task.prompt,
        input: task.input,
        ...injectTraceCarrier(),
      },
      {
        // An orchestrate call already has an answer; retrying it risks a duplicate generation, so it is single-attempt.
        ...toBullmqRetry(
          task.type === "orchestrate" ? SINGLE_ATTEMPT_POLICY : DEFAULT_RETRY_POLICY,
        ),
        ...(task.jobId ? { jobId: task.jobId } : {}),
      },
    );
  // A re-enqueue (approval resume, pending-child replay) must resume the child's stored trace,
  // not the current request's trace. The reserved marker is written only by internal callers.
  const stored = traceFromTaskInput(task.input);
  await (stored
    ? otelContext.with(
        otelTrace.setSpanContext(otelContext.active(), {
          traceId: stored.traceId,
          spanId: stored.spanId,
          traceFlags: 1,
          isRemote: false,
        }),
        add,
      )
    : add());
}

/** The workflow-child trace stored on the task input, when present and well-formed. */
export function traceFromTaskInput(
  input: Record<string, unknown>,
): { traceId: string; spanId: string } | null {
  const value = input.__workflowTrace;
  if (typeof value !== "object" || value === null) return null;
  const trace = value as Record<string, unknown>;
  return typeof trace.traceId === "string" && typeof trace.spanId === "string"
    ? { traceId: trace.traceId, spanId: trace.spanId }
    : null;
}

export async function closeQueue(): Promise<void> {
  await closeBullmqQueue(BULLMQ_QUEUES.AGENT);
}
