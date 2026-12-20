import { noteSwallowed } from "../../platform/swallowed";
import {
  createChildSpanContext,
  DEFAULT_TRACE_ATTRIBUTES,
  resolveTraceAttributes,
  type TraceContext,
  type TraceSpanRef,
  type TraceStore,
} from "../traces";
import type { ToolApprovalDTO } from "./ports";

/**
 * AR-T1 — persist the model tool calls a parked agent run is waiting to use.
 *
 * There is no second approval model: the record lives under a reserved key in the task's existing
 * `output` JSON (the same convention `__agentOutcome` already uses), written by the same
 * `running → awaiting_approval` CAS as the parked status. Each call carries its real provider
 * `toolCallId` when it came from a model response; the pre-model guarded-tool park has no provider
 * call yet and records an explicit synthetic marker instead of inventing one.
 *
 * The approval span's start is the park instant. We persist a built `TraceSpanRef` (kind
 * `approval`, `startedAt = parkedAt`) rather than opening a live handle at park time: E1 rejects
 * closing an approval span without an `approvalId`, and a cancelled or timed-out park has no
 * decision row, so an open handle would have no valid close path. At the human decision the route
 * resumes the persisted ref and closes it with the real approval row id and decision.
 */
export const APPROVAL_PARK_OUTPUT_KEY = "__approvalPark";
export const SYNTHETIC_PRE_MODEL_TOOL_CALL_PREFIX = "synthetic:pre-model:";

export interface ParkedApprovalToolCall {
  toolName: string;
  toolCallId: string;
  /** True only for the explicit pre-model marker; never a provider call id. */
  synthetic?: boolean;
  /** Built at park time (startedAt = parkedAt); resumed and closed at the decision. */
  spanRef?: TraceSpanRef;
}

export interface ApprovalParkRecord {
  /** ISO-8601 instant the run parked; the approval span's real start. */
  parkedAt: string;
  /** The run's trace context at park time (the approval span's parent context). */
  trace?: TraceContext;
  toolCalls: ParkedApprovalToolCall[];
}

/** Explicit, non-provider id for the pre-model park. Never silently passed off as a provider id. */
export function syntheticPreModelToolCallId(toolName: string): string {
  return `${SYNTHETIC_PRE_MODEL_TOOL_CALL_PREFIX}${toolName}`;
}

function isTraceContext(value: unknown): value is TraceContext {
  if (typeof value !== "object" || value === null) return false;
  const context = value as Record<string, unknown>;
  return (
    typeof context.traceId === "string" &&
    typeof context.spanId === "string" &&
    typeof context.runId === "string" &&
    typeof context.rootRunId === "string"
  );
}

function isTraceSpanRef(value: unknown): value is TraceSpanRef {
  if (typeof value !== "object" || value === null) return false;
  const ref = value as Record<string, unknown>;
  return (
    typeof ref.orgId === "string" &&
    ref.kind === "approval" &&
    typeof ref.startedAt === "string" &&
    !Number.isNaN(Date.parse(ref.startedAt)) &&
    isTraceContext(ref.context) &&
    typeof ref.attributes === "object" &&
    ref.attributes !== null
  );
}

/** Build the persisted park record for a set of parked tool calls. Never throws. */
export function createApprovalParkRecord(input: {
  orgId: string;
  /** The task's run trace context, or null when it could not be resolved. */
  trace: TraceContext | null;
  toolCalls: ReadonlyArray<{ toolName: string; toolCallId: string; synthetic?: boolean }>;
  now?: Date;
}): ApprovalParkRecord {
  const parkedAt = (input.now ?? new Date()).toISOString();
  const toolCalls = input.toolCalls.map((call): ParkedApprovalToolCall => {
    const base: ParkedApprovalToolCall = {
      toolName: call.toolName,
      toolCallId: call.toolCallId,
      ...(call.synthetic ? { synthetic: true } : {}),
    };
    if (!input.trace) return base;
    try {
      return {
        ...base,
        spanRef: {
          orgId: input.orgId,
          context: createChildSpanContext(input.trace),
          kind: "approval",
          startedAt: parkedAt,
          attributes: resolveTraceAttributes(
            { name: "approval", toolName: call.toolName, toolCallId: call.toolCallId },
            DEFAULT_TRACE_ATTRIBUTES,
          ),
        },
      };
    } catch (cause) {
      noteSwallowed("agent.approval-park.span-ref", cause);
      return base;
    }
  });
  return {
    parkedAt,
    ...(input.trace ? { trace: input.trace } : {}),
    toolCalls,
  };
}

/** Read the reserved park record from a task output; an unreadable record is treated as absent. */
export function readApprovalPark(
  output: Record<string, unknown> | null | undefined,
): ApprovalParkRecord | null {
  if (!output || typeof output !== "object") return null;
  const raw = output[APPROVAL_PARK_OUTPUT_KEY];
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.parkedAt !== "string" || Number.isNaN(Date.parse(record.parkedAt))) return null;
  if (record.trace !== undefined && !isTraceContext(record.trace)) return null;
  if (!Array.isArray(record.toolCalls)) return null;
  const toolCalls: ParkedApprovalToolCall[] = [];
  for (const entry of record.toolCalls) {
    if (typeof entry !== "object" || entry === null) return null;
    const call = entry as Record<string, unknown>;
    if (
      typeof call.toolName !== "string" ||
      call.toolName === "" ||
      typeof call.toolCallId !== "string" ||
      call.toolCallId === "" ||
      (call.synthetic !== undefined && typeof call.synthetic !== "boolean") ||
      (call.spanRef !== undefined && !isTraceSpanRef(call.spanRef))
    ) {
      return null;
    }
    toolCalls.push({
      toolName: call.toolName,
      toolCallId: call.toolCallId,
      ...(call.synthetic ? { synthetic: true } : {}),
      ...(call.spanRef ? { spanRef: call.spanRef } : {}),
    });
  }
  return {
    parkedAt: record.parkedAt,
    ...(record.trace ? { trace: record.trace } : {}),
    toolCalls,
  };
}

/** Merge the park record into the task output without discarding existing output keys. */
export function withApprovalPark(
  output: Record<string, unknown> | null | undefined,
  record: ApprovalParkRecord,
): Record<string, unknown> {
  return { ...(output ?? {}), [APPROVAL_PARK_OUTPUT_KEY]: record };
}

/**
 * Emit one E1 `approval` span per parked call of the decided tool, with the actual approval row
 * id, the parked call's real toolCallId, the decision, and the real park → decision duration.
 *
 * Observational only: every failure is swallowed and the caller's decision/resume path is never
 * affected. No persisted park record (or no trace store) means no span — never a fabricated id.
 */
export async function emitApprovalDecisionSpans(input: {
  traces?: TraceStore;
  orgId: string;
  task: { output: Record<string, unknown> | null };
  tool: string;
  decision: "approved" | "rejected";
  approval: Pick<ToolApprovalDTO, "id" | "reason" | "actorId">;
}): Promise<void> {
  if (!input.traces) return;
  const park = readApprovalPark(input.task.output);
  if (!park) return;
  const calls = park.toolCalls.filter((call) => call.toolName === input.tool);
  if (calls.length === 0) return;
  for (const call of calls) {
    try {
      const ref = call.spanRef ?? buildApprovalSpanRef(input.orgId, park, call);
      if (!ref) continue;
      await input.traces.resumeSpan(ref).end({
        status: "ok",
        approvalId: input.approval.id,
        approvalDecision: input.decision,
        toolName: call.toolName,
        toolCallId: call.toolCallId,
        result: {
          tool: call.toolName,
          decision: input.decision,
          ...(input.approval.reason ? { reason: input.approval.reason } : {}),
          ...(call.synthetic ? { syntheticToolCallId: true } : {}),
        },
        metadata: {
          actorId: input.approval.actorId,
          ...(call.synthetic ? { toolCallIdKind: "synthetic_pre_model" } : {}),
        },
      });
    } catch (cause) {
      noteSwallowed("agent.approval.trace-decision", cause);
    }
  }
}

function buildApprovalSpanRef(
  orgId: string,
  park: ApprovalParkRecord,
  call: ParkedApprovalToolCall,
): TraceSpanRef | null {
  if (!park.trace) return null;
  try {
    return {
      orgId,
      context: createChildSpanContext(park.trace),
      kind: "approval",
      startedAt: park.parkedAt,
      attributes: resolveTraceAttributes(
        { name: "approval", toolName: call.toolName, toolCallId: call.toolCallId },
        DEFAULT_TRACE_ATTRIBUTES,
      ),
    };
  } catch (cause) {
    noteSwallowed("agent.approval-park.span-ref", cause);
    return null;
  }
}
