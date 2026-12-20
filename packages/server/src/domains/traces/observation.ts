import { normalizeTraceContext } from "./context";
import type {
  NormalizedTokenUsage,
  ResolvedTraceAttributes,
  TraceApprovalDecision,
  TraceContext,
  TraceObservation,
  TracePayload,
  TracePolicy,
  TraceSpanAttributes,
  TraceSpanEndInput,
  TraceSpanError,
  TraceSpanErrorInput,
  TraceSpanKind,
  TraceSpanStatus,
} from "./types";
import { normalizeTokenUsage } from "./usage";
import {
  normalizeOrgId,
  normalizeSpanId,
  normalizeUuid,
  optionalText,
  traceError,
} from "./validation";

export const DEFAULT_TRACE_ATTRIBUTES: ResolvedTraceAttributes = Object.freeze({
  name: null,
  agentType: null,
  registeredAgentId: null,
  provider: null,
  model: null,
  promptHash: null,
  promptVersion: null,
  toolName: null,
  toolVersion: null,
  toolCallId: null,
  capabilityId: null,
  grantId: null,
  approvalId: null,
  idempotencyKey: null,
  attempt: 1,
  maxAttempts: null,
  retryOfSpanId: null,
});

function stringAttribute(
  value: string | null | undefined,
  field: string,
  maxLength: number,
  previous: string | null,
): string | null {
  if (value === undefined) return previous;
  return optionalText(value, field, maxLength);
}

function uuidAttribute(
  value: string | null | undefined,
  field: string,
  previous: string | null,
): string | null {
  if (value === undefined) return previous;
  if (value === null) return null;
  if (typeof value !== "string") {
    throw traceError("TRACE_INVALID_ATTRIBUTE", `${field} must be a UUID string`, { field });
  }
  if (value.trim() === "") return null;
  return normalizeUuid(value, field);
}

function attemptNumber(value: number | null | undefined, previous: number): number {
  if (value === undefined || value === null) return previous;
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    throw traceError("TRACE_INVALID_ATTRIBUTE", "attempt must be an integer in 1..65535", {
      field: "attempt",
    });
  }
  return value;
}

/**
 * Merge a start/patch attribute input over the values already resolved for the span. A key
 * absent from the patch keeps the previous value; null clears it.
 */
export function resolveTraceAttributes(
  input: TraceSpanAttributes,
  previous: ResolvedTraceAttributes = DEFAULT_TRACE_ATTRIBUTES,
): ResolvedTraceAttributes {
  const attempt = attemptNumber(input.attempt, previous.attempt);
  const maxAttempts =
    input.maxAttempts === undefined
      ? previous.maxAttempts
      : input.maxAttempts === null
        ? null
        : input.maxAttempts;
  if (
    maxAttempts !== null &&
    (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 65535)
  ) {
    throw traceError("TRACE_INVALID_ATTRIBUTE", "maxAttempts must be an integer in 1..65535", {
      field: "maxAttempts",
    });
  }
  if (maxAttempts !== null && maxAttempts < attempt) {
    throw traceError("TRACE_INVALID_ATTRIBUTE", "maxAttempts cannot be less than attempt", {
      field: "maxAttempts",
    });
  }
  let retryOfSpanId: string | null;
  const retryInput = input.retryOfSpanId;
  if (retryInput === undefined) {
    retryOfSpanId = previous.retryOfSpanId;
  } else if (retryInput === null) {
    retryOfSpanId = null;
  } else if (typeof retryInput !== "string") {
    throw traceError("TRACE_INVALID_ATTRIBUTE", "retryOfSpanId must be a span id string", {
      field: "retryOfSpanId",
    });
  } else if (retryInput.trim() === "") {
    retryOfSpanId = null;
  } else {
    retryOfSpanId = normalizeSpanId(retryInput, "retryOfSpanId");
  }
  return {
    name: stringAttribute(input.name, "name", 256, previous.name),
    agentType: stringAttribute(input.agentType, "agentType", 128, previous.agentType),
    registeredAgentId: uuidAttribute(
      input.registeredAgentId,
      "registeredAgentId",
      previous.registeredAgentId,
    ),
    provider: stringAttribute(input.provider, "provider", 128, previous.provider),
    model: stringAttribute(input.model, "model", 256, previous.model),
    promptHash: stringAttribute(input.promptHash, "promptHash", 256, previous.promptHash),
    promptVersion: stringAttribute(
      input.promptVersion,
      "promptVersion",
      128,
      previous.promptVersion,
    ),
    toolName: stringAttribute(input.toolName, "toolName", 256, previous.toolName),
    toolVersion: stringAttribute(input.toolVersion, "toolVersion", 128, previous.toolVersion),
    toolCallId: stringAttribute(input.toolCallId, "toolCallId", 256, previous.toolCallId),
    capabilityId: stringAttribute(input.capabilityId, "capabilityId", 256, previous.capabilityId),
    grantId: stringAttribute(input.grantId, "grantId", 256, previous.grantId),
    approvalId: uuidAttribute(input.approvalId, "approvalId", previous.approvalId),
    idempotencyKey: stringAttribute(
      input.idempotencyKey,
      "idempotencyKey",
      512,
      previous.idempotencyKey,
    ),
    attempt,
    maxAttempts,
    retryOfSpanId,
  };
}

function truncateText(value: string, maxLength: number): string {
  return value.length <= maxLength ? value : `${value.slice(0, maxLength - 1)}…`;
}

/** Normalise an error without letting an exotic thrown value break the trace write. */
export function normalizeSpanError(input: TraceSpanErrorInput | undefined): TraceSpanError | null {
  if (input === null || input === undefined) return null;
  if (input instanceof Error) {
    return {
      type: truncateText(input.name || "Error", 128),
      message: input.message ? truncateText(input.message, 4000) : null,
    };
  }
  if (typeof input === "string") {
    if (!input.trim()) return null;
    return { type: null, message: truncateText(input, 4000) };
  }
  if (typeof input === "object") {
    const type =
      typeof input.type === "string" && input.type.trim()
        ? truncateText(input.type.trim(), 128)
        : null;
    const message =
      typeof input.message === "string" && input.message.trim()
        ? truncateText(input.message, 4000)
        : null;
    return type === null && message === null ? null : { type, message };
  }
  return null;
}

/** Kind-specific identity that must be present before a row can be written. */
export function assertTraceKindFields(
  kind: TraceSpanKind,
  attributes: ResolvedTraceAttributes,
  spanId: string,
): void {
  if (attributes.retryOfSpanId && attributes.retryOfSpanId === spanId) {
    throw traceError("TRACE_INVALID_ATTRIBUTE", "retryOfSpanId cannot be this span", {
      field: "retryOfSpanId",
    });
  }
  if (kind === "model_attempt") {
    if (!attributes.provider) {
      throw traceError("TRACE_SPAN_FIELD_REQUIRED", "provider is required for model_attempt", {
        field: "provider",
        kind,
      });
    }
    if (!attributes.model) {
      throw traceError("TRACE_SPAN_FIELD_REQUIRED", "model is required for model_attempt", {
        field: "model",
        kind,
      });
    }
  }
  if (kind === "tool_call" && !attributes.toolName) {
    throw traceError("TRACE_SPAN_FIELD_REQUIRED", "toolName is required for tool_call", {
      field: "toolName",
      kind,
    });
  }
  if (kind === "approval" && !attributes.approvalId) {
    throw traceError("TRACE_SPAN_FIELD_REQUIRED", "approvalId is required for approval", {
      field: "approvalId",
      kind,
    });
  }
  if (kind === "approval" && !attributes.toolCallId) {
    throw traceError("TRACE_SPAN_FIELD_REQUIRED", "toolCallId is required for approval", {
      field: "toolCallId",
      kind,
    });
  }
}

export interface BuildTraceObservationInput {
  orgId: string;
  context: TraceContext;
  kind: TraceSpanKind;
  startedAt: Date;
  endedAt: Date;
  attributes: ResolvedTraceAttributes;
  status: TraceSpanStatus;
  usage?: NormalizedTokenUsage;
  finishReason?: string | null;
  stopReason?: string | null;
  args: TracePayload;
  result: TracePayload;
  error?: TraceSpanError | null;
  approvalDecision?: TraceApprovalDecision | null;
  metadataJson?: string;
  policy: TracePolicy;
}

function validDate(value: Date, field: string): Date {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
    throw traceError("TRACE_INVALID_TIMING", `${field} must be a valid Date`, { field });
  }
  return value;
}

/** Pure row construction from already-prepared payloads and normalised usage. */
export function buildTraceObservation(input: BuildTraceObservationInput): TraceObservation {
  const orgId = normalizeOrgId(input.orgId);
  const context = normalizeTraceContext(input.context);
  const startedAt = validDate(input.startedAt, "startedAt");
  const endedAt = validDate(input.endedAt, "endedAt");
  if (endedAt.getTime() < startedAt.getTime()) {
    throw traceError("TRACE_INVALID_TIMING", "endedAt cannot be before startedAt");
  }
  if (!["ok", "error", "cancelled"].includes(input.status)) {
    throw traceError("TRACE_INVALID_STATUS", `Unknown trace span status: ${input.status}`);
  }
  assertTraceKindFields(input.kind, input.attributes, context.spanId);
  if (input.approvalDecision && input.kind !== "approval") {
    throw traceError(
      "TRACE_INVALID_APPROVAL_DECISION",
      "approvalDecision is only valid on an approval span",
      { kind: input.kind },
    );
  }
  if (
    input.approvalDecision &&
    !["approved", "rejected", "expired"].includes(input.approvalDecision)
  ) {
    throw traceError("TRACE_INVALID_APPROVAL_DECISION", "Unknown approvalDecision", {
      approvalDecision: input.approvalDecision,
    });
  }
  const durationMs = endedAt.getTime() - startedAt.getTime();
  const expiresAt = new Date(endedAt.getTime() + input.policy.retentionDays * 86_400_000);
  return {
    schemaVersion: 1,
    orgId,
    traceId: context.traceId,
    spanId: context.spanId,
    parentSpanId: context.parentSpanId ?? null,
    runId: context.runId,
    rootRunId: context.rootRunId,
    parentRunId: context.parentRunId ?? null,
    kind: input.kind,
    name: input.attributes.name,
    status: input.status,
    agentType: input.attributes.agentType,
    registeredAgentId: input.attributes.registeredAgentId,
    startedAt: new Date(startedAt.getTime()),
    endedAt: new Date(endedAt.getTime()),
    durationMs,
    provider: input.attributes.provider,
    model: input.attributes.model,
    promptHash: input.attributes.promptHash,
    promptVersion: input.attributes.promptVersion,
    usage: input.usage ?? normalizeTokenUsage(null),
    finishReason: input.finishReason ?? null,
    stopReason: input.stopReason ?? null,
    toolName: input.attributes.toolName,
    toolVersion: input.attributes.toolVersion,
    toolCallId: input.attributes.toolCallId,
    args: input.args,
    result: input.result,
    error: input.error ?? null,
    capabilityId: input.attributes.capabilityId,
    grantId: input.attributes.grantId,
    approvalId: input.attributes.approvalId,
    approvalDecision: input.approvalDecision ?? null,
    idempotencyKey: input.attributes.idempotencyKey,
    attempt: input.attributes.attempt,
    maxAttempts: input.attributes.maxAttempts,
    retryOfSpanId: input.attributes.retryOfSpanId,
    redactionMode: input.policy.mode,
    retentionPolicy: input.policy.retentionPolicy,
    retentionDays: input.policy.retentionDays,
    expiresAt,
    metadataJson: input.metadataJson ?? "{}",
  };
}

/** Fields that an end patch carries beyond span attributes. */
export function outcomeFields(
  input: TraceSpanEndInput,
  errorPresent: boolean,
): {
  status: TraceSpanStatus;
  finishReason: string | null;
  stopReason: string | null;
  approvalDecision: TraceApprovalDecision | null;
} {
  const status = input.status ?? (errorPresent ? "error" : "ok");
  return {
    status,
    finishReason: optionalText(input.finishReason, "finishReason", 128),
    stopReason: optionalText(input.stopReason, "stopReason", 128),
    approvalDecision: input.approvalDecision ?? null,
  };
}
