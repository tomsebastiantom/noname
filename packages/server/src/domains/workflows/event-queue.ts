import { PATIENT_RETRY_POLICY, toBullmqRetry } from "@noname/retry";
import { getBullmqQueue } from "../../kernel/runtime/bullmq-queue";
import { BULLMQ_QUEUES } from "../../kernel/runtime/bullmq-queues";
import { injectTraceCarrier } from "../../kernel/runtime/bullmq-trace";

/** One event delivery. The route validates and answers 202; this is what the worker resolves waiting runs from. */
export interface WorkflowAdvanceJob extends Record<string, unknown> {
  kind?: "event";
  orgId: string;
  event: string;
  payload: unknown;
  correlationKey: string | null;
  /**
   * The single workflow this delivery may advance, or null for a tenant-wide delivery.
   *
   * A **scoped token** delivery sets it (A3): the credential is for one workflow, so the wait list the worker reads
   * must be narrowed by it. It is carried in the job rather than re-derived in the worker because the worker has no
   * request and therefore no credential; the route is the last place the scope is known.
   */
  workflowId: string | null;
}

/** AR-D1: a durable wake intent for a workflow parent whose agent child is terminal. */
export interface WorkflowAgentWakeJob extends Record<string, unknown> {
  kind: "agent-wake";
  orgId: string;
  childRunId: string;
  terminalAt: string | null;
}

export type WorkflowQueueJob = WorkflowAdvanceJob | WorkflowAgentWakeJob;

/** The job payload: the event plus the trace carrier, so the worker's span continues the caller's trace (SRV-C-09). */
export function workflowAdvanceJobData(job: WorkflowAdvanceJob): WorkflowAdvanceJob {
  return { ...job, ...injectTraceCarrier() };
}

/**
 * Enqueues one event delivery. The producer lives here, beside the queue it writes to, because the trace carrier belongs in the same file as the `add` — a rule the
 * trace-coverage guard enforces (SRV-C-09: eleven of thirteen producers had once forgotten it).
 */
export async function enqueueWorkflowAdvance(job: WorkflowAdvanceJob): Promise<void> {
  await getWorkflowAdvanceQueue().add("advance", workflowAdvanceJobData(job), {
    jobId: workflowAdvanceJobId(job),
  });
}

/**
 * AR-D1: enqueue a deduped wake job on the existing workflow queue. The agent worker's terminal
 * hook uses this as the durable wake intent; the workflow worker consumes it and calls
 * `wakeAgentChild` (idempotent via the parent's `claimRun` CAS). The recovery sweep is the safety
 * net when the queue or process is lost.
 */
export async function enqueueWorkflowAgentWake(job: {
  orgId: string;
  childRunId: string;
  terminalAt?: Date;
}): Promise<void> {
  const data: WorkflowAgentWakeJob = {
    kind: "agent-wake",
    orgId: job.orgId,
    childRunId: job.childRunId,
    terminalAt: job.terminalAt?.toISOString() ?? null,
    ...injectTraceCarrier(),
  };
  await getWorkflowAdvanceQueue().add("agent-wake", data, {
    jobId: workflowAgentWakeJobId(job),
  });
}

export function workflowAgentWakeJobId(job: { orgId: string; childRunId: string }): string {
  return `wf_agent_wake_${job.orgId}_${job.childRunId}`.replaceAll(":", "_");
}

export function getWorkflowAdvanceQueue() {
  return getBullmqQueue<WorkflowQueueJob>(BULLMQ_QUEUES.WORKFLOWS, {
    defaultJobOptions: {
      // Delivery is retried: a half-failed fan-out must not stay half-failed because the request already returned 202.
      ...toBullmqRetry(PATIENT_RETRY_POLICY),
      removeOnComplete: { count: 1000 },
      removeOnFail: { count: 500 },
    },
  });
}

/**
 * Job id derived from the event identity, so a caller that retries the POST does not deliver the same event twice.
 *
 * The **workflow scope is part of the identity**: two deliveries of the same event in the same tenant — one
 * tenant-wide from a session, one scoped to a workflow by a token — are different jobs, and BullMQ's `jobId`
 * deduplication would otherwise drop the second as a duplicate of the first (a delivery silently lost).
 */
export function workflowAdvanceJobId(job: WorkflowAdvanceJob): string {
  return `wf_advance_${job.orgId}_${job.workflowId ?? "_all"}_${job.event}_${job.correlationKey ?? "_unkeyed"}_${hashPayload(job.payload)}`.replaceAll(
    ":",
    "_",
  );
}

function hashPayload(payload: unknown): string {
  const encoded = JSON.stringify(payload ?? null);
  let hash = 0;
  for (let index = 0; index < encoded.length; index += 1) {
    hash = (hash * 31 + encoded.charCodeAt(index)) | 0;
  }
  return Math.abs(hash).toString(36);
}
