import { noteSwallowed } from "../../platform/swallowed";
import { createTraceContext, type TraceSpanRef, type TraceStore } from "../traces";
import { RUN_TRACE_FACT, readRunTrace, type WorkflowRunTrace, withRunTrace } from "./agent-step";
import type { WorkflowRunRow } from "./ports";

/**
 * AR-T1 — the workflow run's own E1 root `run` span.
 *
 * One span per workflow run, started on the run's first tick and persisted as a `TraceSpanRef` in
 * the reserved `__trace` fact so it survives parking, waking and a move to another process. The
 * span is closed exactly once on the terminal transition. The trace store is observational: every
 * operation here is caught and reported through `noteSwallowed`, never changing the run outcome.
 */

/**
 * Start the run root span on the first tick when a trace store is wired and the run has no
 * persisted trace yet. Without a store (or with a run that already has a trace) this returns the
 * existing trace/become a no-op, so no duplicate root is ever created on park/resume.
 */
export function beginWorkflowRunTrace(input: {
  traces?: TraceStore;
  orgId: string;
  runId: string;
  existing: WorkflowRunTrace | null;
}): WorkflowRunTrace | null {
  if (!input.traces) return null;
  if (input.existing) return input.existing;
  try {
    const context = createTraceContext({ runId: input.runId, rootRunId: input.runId });
    const handle = input.traces.startSpan({
      orgId: input.orgId,
      context,
      kind: "run",
      name: "workflow",
    });
    return { context, spanRef: handle.ref() };
  } catch (cause) {
    noteSwallowed("workflows.run-trace.start", cause);
    return null;
  }
}

/**
 * Remove the open root span ref from the run facts while keeping the trace context.
 *
 * Terminal rows are immutable (`saveRun` ignores a terminal row), so the stripped facts in the
 * terminal save are the durable "this root span was closed" marker: a duplicate resume or a late
 * terminal re-entry can no longer find a ref and therefore cannot close the span twice.
 */
export function detachWorkflowRunSpan(facts: Record<string, unknown>): {
  facts: Record<string, unknown>;
  spanRef?: TraceSpanRef;
} {
  const trace = readRunTrace(facts);
  if (!trace?.spanRef) return { facts };
  return {
    facts: withRunTrace(facts, { context: trace.context }),
    spanRef: trace.spanRef,
  };
}

/**
 * Validate a raw stored root-span ref returned by a store's terminal UPDATE (CTE
 * `old.__trace->spanRef`). Undefined for a missing/invalid value — never a fabricated ref.
 */
export function parseStoredRunSpanRef(raw: unknown): TraceSpanRef | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const ref = raw as Record<string, unknown>;
  if (typeof ref.context !== "object" || ref.context === null) return undefined;
  const trace = readRunTrace({ [RUN_TRACE_FACT]: { context: ref.context, spanRef: raw } });
  return trace?.spanRef?.kind === "run" ? trace.spanRef : undefined;
}

/** Close the run root span with the terminal row's real status and attributes. Never throws. */
export async function endWorkflowRunTrace(input: {
  traces?: TraceStore;
  run: WorkflowRunRow;
  spanRef?: TraceSpanRef;
}): Promise<void> {
  if (!input.traces || !input.spanRef) return;
  const { run } = input;
  const status = run.status === "done" ? "ok" : run.status === "cancelled" ? "cancelled" : "error";
  try {
    await input.traces.resumeSpan(input.spanRef).end({
      status,
      ...(run.error ? { error: run.error } : {}),
      result: {
        status: run.status,
        stepCount: run.stepCount,
        workflowId: run.workflowId,
        workflowVersion: run.version,
        driver: run.driver,
      },
      metadata: {
        workflowId: run.workflowId,
        workflowName: run.name,
        workflowVersion: run.version,
        driver: run.driver,
        ...(run.finishedAt ? { finishedAt: run.finishedAt.toISOString() } : {}),
      },
    });
  } catch (cause) {
    noteSwallowed("workflows.run-trace.end", cause);
  }
}
