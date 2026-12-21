import { noteSwallowed } from "../../platform/swallowed";
import {
  createChildSpanContext,
  DEFAULT_TRACE_ATTRIBUTES,
  resolveTraceAttributes,
  type TraceContext,
  type TraceSpanRef,
  type TraceStore,
} from "../traces";
import type { AgentApprovalItemDTO, AgentApprovalRequestDTO } from "./ports";

/**
 * AR-AA1: approval trace emission (RFC I8).
 *
 * One E1 `approval` span per **decided item**, emitted at decision time with the item's real
 * UUID as `approvalId`, the parked call's real provider `toolCallId`, the decision and the real
 * park → decision duration (the span starts at the request's `createdAt`). There is no pre-model
 * park any more, so no synthetic tool-call marker exists or is emitted.
 *
 * Trace is observational only: every failure is swallowed and the decision/resume/enqueue path
 * is never affected. A request without a trace carrier (storage was unavailable at park) or a
 * timeout/cancel (no decision row) produces no span — never a fabricated one.
 */
export function approvalTraceContext(
  request: Pick<
    AgentApprovalRequestDTO,
    "traceId" | "spanId" | "runId" | "traceRootRunId" | "traceParentRunId"
  >,
): TraceContext | null {
  if (!request.traceId || !request.spanId) return null;
  return {
    traceId: request.traceId,
    spanId: request.spanId,
    runId: request.runId,
    rootRunId: request.traceRootRunId ?? request.runId,
    ...(request.traceParentRunId ? { parentRunId: request.traceParentRunId } : {}),
  };
}

function approvalSpanRef(
  orgId: string,
  request: AgentApprovalRequestDTO,
  item: AgentApprovalItemDTO,
  startedAt: string,
): TraceSpanRef | null {
  const parent = approvalTraceContext(request);
  if (!parent) return null;
  try {
    return {
      orgId,
      context: createChildSpanContext(parent),
      kind: "approval",
      startedAt,
      attributes: resolveTraceAttributes(
        {
          name: "approval",
          toolName: item.tool,
          toolCallId: item.toolCallId,
          approvalId: item.id,
        },
        DEFAULT_TRACE_ATTRIBUTES,
      ),
    };
  } catch (cause) {
    noteSwallowed("agent.approval.trace-span-ref", cause);
    return null;
  }
}

export async function emitApprovalDecisionSpans(input: {
  traces?: TraceStore;
  orgId: string;
  /** The request after the decision transaction. */
  request: AgentApprovalRequestDTO;
  /** The item ids newly decided by this call (duplicates/late replays emit nothing). */
  decidedItemIds: readonly string[];
}): Promise<void> {
  if (!input.traces) return;
  if (input.decidedItemIds.length === 0) return;
  const decided = new Set(input.decidedItemIds);
  const parkedAt = input.request.createdAt.toISOString();
  for (const item of input.request.items) {
    if (!decided.has(item.id)) continue;
    if (item.decision !== "approved" && item.decision !== "rejected") continue;
    try {
      const ref = approvalSpanRef(input.orgId, input.request, item, parkedAt);
      if (!ref) continue;
      await input.traces.resumeSpan(ref).end({
        status: "ok",
        approvalId: item.id,
        approvalDecision: item.decision,
        toolName: item.tool,
        toolCallId: item.toolCallId,
        result: {
          tool: item.tool,
          decision: item.decision,
          argsHash: item.argsHash,
          ...(item.reason ? { reason: item.reason } : {}),
        },
        metadata: {
          approvalRequestId: input.request.id,
          approvalItemId: item.id,
          actorId: item.decidedBy,
          argsHash: item.argsHash,
          decidedAt: item.decidedAt?.toISOString() ?? null,
          waitMs: item.decidedAt
            ? Math.max(0, item.decidedAt.getTime() - input.request.createdAt.getTime())
            : null,
        },
      });
    } catch (cause) {
      noteSwallowed("agent.approval.trace-decision", cause);
    }
  }
}
