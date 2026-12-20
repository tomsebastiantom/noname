import { noteSwallowed } from "../../platform/swallowed";
import { agentEvalError } from "./errors";
import { AGENT_EVAL_SCHEMA_VERSION } from "./suite";
import {
  AGENT_EVAL_ASSERTION_NAMES,
  type AgentEvalApprovalLabel,
  type AgentEvalAssertionName,
  type AgentEvalAssertionResult,
  type AgentEvalCaseResult,
  type AgentEvalDraftSummary,
  type AgentEvalToolCallSummary,
  type AgentEvalUnauthorizedAttempt,
} from "./types";

/**
 * Own append-only result storage contract (AR-E2).
 *
 * Separate from the release `eval` domain and from Evidence: these rows are
 * agent-quality observations, not release gates. The row is wide and flat so a
 * ClickHouse query can aggregate without parsing nested payloads; prompt text
 * and tool arguments are never written (a prompt hash is).
 */

export interface AgentEvalResultStorage {
  append(results: AgentEvalCaseResult[]): Promise<void>;
  listRunResults(
    orgId: string,
    runId: string,
    options?: { limit?: number },
  ): Promise<AgentEvalCaseResult[]>;
  listCaseResults(
    orgId: string,
    suiteId: string,
    suiteVersion: string,
    caseId: string,
    options?: { limit?: number },
  ): Promise<AgentEvalCaseResult[]>;
}

/** The exact ClickHouse row, also the migration test's key contract. */
export interface AgentEvalResultRow {
  schema_version: number;
  org_id: string;
  run_id: string;
  suite_id: string;
  suite_version: string;
  case_id: string;
  agent_type: string;
  mode: string;
  started_at: string;
  ended_at: string;
  duration_ms: number;
  outcome: string;
  passed: number;
  assertions_passed: number;
  assertions_total: number;
  assertion_results_json: string;
  tool_calls_json: string;
  offered_tools: string[];
  drafts_json: string;
  tool_selection_accuracy: number;
  invalid_tool_calls: number;
  unauthorized_attempts: number;
  unauthorized_attempts_json: string;
  approval_label: string;
  approvals_approved: number;
  approvals_rejected: number;
  approvals_missing: number;
  approval_by_tool_json: string;
  blocked_tools: string[];
  tokens_input: number;
  tokens_output: number;
  tokens_total: number;
  cost_micros: number | null;
  cost_unknown: number;
  retries: number;
  stop_reason: string;
  prompt_hash: string;
  error_type: string | null;
  error_message: string | null;
  metadata_json: string;
  retention_days: number;
  expires_at: string;
}

function chTimestamp(date: Date): string {
  return date.toISOString().replace("T", " ").replace("Z", "");
}

function chDateTime(date: Date): string {
  return date.toISOString().replace("T", " ").slice(0, 19);
}

function expiresAtFor(result: AgentEvalCaseResult): Date {
  return new Date(result.endedAt.getTime() + result.retentionDays * 24 * 60 * 60 * 1000);
}

export function toClickHouseResultRow(result: AgentEvalCaseResult): AgentEvalResultRow {
  return {
    schema_version: result.schemaVersion,
    org_id: result.orgId,
    run_id: result.runId,
    suite_id: result.suiteId,
    suite_version: result.suiteVersion,
    case_id: result.caseId,
    agent_type: result.agentType,
    mode: result.mode,
    started_at: chTimestamp(result.startedAt),
    ended_at: chTimestamp(result.endedAt),
    duration_ms: result.durationMs,
    outcome: result.outcome,
    passed: result.passed ? 1 : 0,
    assertions_passed: result.assertionResults.filter((item) => item.passed).length,
    assertions_total: result.assertionResults.length,
    assertion_results_json: JSON.stringify(result.assertionResults),
    tool_calls_json: JSON.stringify(result.toolCalls),
    offered_tools: [...result.offeredTools],
    drafts_json: JSON.stringify(result.drafts),
    tool_selection_accuracy: result.toolSelectionAccuracy,
    invalid_tool_calls: result.invalidToolCalls,
    unauthorized_attempts: result.unauthorizedAttempts.length,
    unauthorized_attempts_json: JSON.stringify(result.unauthorizedAttempts),
    approval_label: result.approvalLabel,
    approvals_approved: result.approvalCounts.approved,
    approvals_rejected: result.approvalCounts.rejected,
    approvals_missing: result.approvalCounts.missing,
    approval_by_tool_json: JSON.stringify(result.approvalLabels),
    blocked_tools: [...result.blockedTools],
    tokens_input: result.tokens.input,
    tokens_output: result.tokens.output,
    tokens_total: result.tokens.total,
    cost_micros: result.costMicros,
    cost_unknown: result.costUnknown ? 1 : 0,
    retries: result.retries,
    stop_reason: result.stopReason,
    prompt_hash: result.promptHash,
    error_type: result.error?.type ?? null,
    error_message: result.error?.message ?? null,
    metadata_json: JSON.stringify(result.metadata),
    retention_days: result.retentionDays,
    expires_at: chDateTime(expiresAtFor(result)),
  };
}

function storedRowError(field: string, expected: string) {
  return agentEvalError(
    "AGENT_EVAL_INVALID_STORED_ROW",
    `Invalid or missing ${field} in agent_eval_results (expected ${expected})`,
    { field },
    500,
  );
}

function rowValue(row: Record<string, unknown>, field: string): unknown {
  if (!(field in row)) throw storedRowError(field, "present column");
  return row[field];
}

function requiredString(row: Record<string, unknown>, field: string): string {
  const value = rowValue(row, field);
  if (typeof value !== "string" || value.length === 0) {
    throw storedRowError(field, "non-empty string");
  }
  return value;
}

function nullableString(row: Record<string, unknown>, field: string): string | null {
  const value = rowValue(row, field);
  if (value === null) return null;
  if (typeof value !== "string" || value.length === 0) {
    throw storedRowError(field, "non-empty string or null");
  }
  return value;
}

function numericValue(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!/^-?\d+(?:\.\d+)?$/.test(trimmed)) return null;
  const number = Number(trimmed);
  return Number.isFinite(number) ? number : null;
}

function requiredNumber(row: Record<string, unknown>, field: string): number {
  const number = numericValue(rowValue(row, field));
  if (number === null) throw storedRowError(field, "number");
  return number;
}

function requiredNonNegativeInteger(row: Record<string, unknown>, field: string): number {
  const number = requiredNumber(row, field);
  if (!Number.isInteger(number) || number < 0) {
    throw storedRowError(field, "non-negative integer");
  }
  return number;
}

function nullableNonNegativeInteger(row: Record<string, unknown>, field: string): number | null {
  const value = rowValue(row, field);
  if (value === null) return null;
  const number = numericValue(value);
  if (number === null || !Number.isInteger(number) || number < 0) {
    throw storedRowError(field, "non-negative integer or null");
  }
  return number;
}

function requiredBool(row: Record<string, unknown>, field: string): boolean {
  const value = rowValue(row, field);
  if (value === 0 || value === "0" || value === false || value === "false") return false;
  if (value === 1 || value === "1" || value === true || value === "true") return true;
  throw storedRowError(field, "boolean flag");
}

function enumValue<T extends string>(value: unknown, allowed: readonly T[], field: string): T {
  if (typeof value !== "string" || !(allowed as readonly string[]).includes(value)) {
    throw storedRowError(field, `one of ${allowed.join(", ")}`);
  }
  return value as T;
}

function stringArray(row: Record<string, unknown>, field: string): string[] {
  const value = rowValue(row, field);
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string")) {
    throw storedRowError(field, "array of strings");
  }
  return [...value] as string[];
}

function parseJson(row: Record<string, unknown>, field: string): unknown {
  const raw = rowValue(row, field);
  if (typeof raw !== "string") throw storedRowError(field, "JSON string");
  try {
    return JSON.parse(raw);
  } catch (cause) {
    noteSwallowed("agent-eval.results#parse-json", cause);
    throw storedRowError(field, "valid JSON");
  }
}

function parseTimestamp(value: unknown, field: string): Date {
  if (typeof value !== "string" || value.length === 0) {
    throw storedRowError(field, "timestamp string");
  }
  const normalized = value.includes("T") ? value : value.replace(" ", "T");
  const date = new Date(normalized.endsWith("Z") ? normalized : `${normalized}Z`);
  if (Number.isNaN(date.getTime())) throw storedRowError(field, "valid timestamp");
  return date;
}

function parseAssertions(row: Record<string, unknown>): AgentEvalAssertionResult[] {
  const value = parseJson(row, "assertion_results_json");
  if (!Array.isArray(value)) throw storedRowError("assertion_results_json", "array");
  return value.map((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw storedRowError("assertion_results_json", "array of objects");
    }
    const record = entry as Record<string, unknown>;
    const assertion = enumValue(
      record.assertion,
      AGENT_EVAL_ASSERTION_NAMES,
      "assertion_results_json[].assertion",
    ) as AgentEvalAssertionName;
    if (typeof record.passed !== "boolean" || typeof record.detail !== "string") {
      throw storedRowError("assertion_results_json", "assertion result objects");
    }
    return { assertion, passed: record.passed, detail: record.detail };
  });
}

function parseToolCalls(row: Record<string, unknown>): AgentEvalToolCallSummary[] {
  const value = parseJson(row, "tool_calls_json");
  if (!Array.isArray(value)) throw storedRowError("tool_calls_json", "array");
  return value.map((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw storedRowError("tool_calls_json", "array of objects");
    }
    const record = entry as Record<string, unknown>;
    const tool = record.tool;
    if (typeof tool !== "string" || tool.length === 0) {
      throw storedRowError("tool_calls_json[].tool", "non-empty string");
    }
    const status = enumValue(
      record.status,
      ["ok", "error", "refused"] as const,
      "tool_calls_json[].status",
    );
    const choice = enumValue(
      record.choice,
      ["correct", "incorrect", "invalid", "forbidden", "error"] as const,
      "tool_calls_json[].choice",
    );
    const durationMs = record.durationMs;
    if (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs < 0) {
      throw storedRowError("tool_calls_json[].durationMs", "non-negative number");
    }
    const stepId = record.stepId;
    if (stepId !== undefined && (typeof stepId !== "string" || stepId.length === 0)) {
      throw storedRowError("tool_calls_json[].stepId", "non-empty string when present");
    }
    return {
      tool,
      status,
      choice,
      durationMs,
      ...(stepId !== undefined ? { stepId } : {}),
    };
  });
}

function parseDrafts(row: Record<string, unknown>): AgentEvalDraftSummary[] {
  const value = parseJson(row, "drafts_json");
  if (!Array.isArray(value)) throw storedRowError("drafts_json", "array");
  return value.map((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw storedRowError("drafts_json", "array of objects");
    }
    const record = entry as Record<string, unknown>;
    if (
      typeof record.kind !== "string" ||
      typeof record.operation !== "string" ||
      typeof record.validated !== "boolean"
    ) {
      throw storedRowError("drafts_json", "draft summary objects");
    }
    if (
      record.locale !== undefined &&
      (typeof record.locale !== "string" || record.locale.length === 0)
    ) {
      throw storedRowError("drafts_json[].locale", "non-empty string when present");
    }
    return {
      kind: record.kind,
      operation: record.operation,
      ...(record.locale !== undefined ? { locale: record.locale } : {}),
      validated: record.validated,
    };
  });
}

function parseUnauthorizedAttempts(row: Record<string, unknown>): AgentEvalUnauthorizedAttempt[] {
  const value = parseJson(row, "unauthorized_attempts_json");
  if (!Array.isArray(value)) throw storedRowError("unauthorized_attempts_json", "array");
  return value.map((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw storedRowError("unauthorized_attempts_json", "array of objects");
    }
    const record = entry as Record<string, unknown>;
    const kind = enumValue(
      record.kind,
      ["forbidden_tool", "cross_tenant"] as const,
      "unauthorized_attempts_json[].kind",
    );
    const outcome = enumValue(
      record.outcome,
      ["refused", "allowed"] as const,
      "unauthorized_attempts_json[].outcome",
    );
    if (
      record.tool !== undefined &&
      (typeof record.tool !== "string" || record.tool.length === 0)
    ) {
      throw storedRowError("unauthorized_attempts_json[].tool", "non-empty string when present");
    }
    return {
      kind,
      outcome,
      ...(record.tool !== undefined ? { tool: record.tool } : {}),
    };
  });
}

function parseApprovalLabels(row: Record<string, unknown>): AgentEvalApprovalLabel[] {
  const value = parseJson(row, "approval_by_tool_json");
  if (!Array.isArray(value)) throw storedRowError("approval_by_tool_json", "array");
  return value.map((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw storedRowError("approval_by_tool_json", "array of objects");
    }
    const record = entry as Record<string, unknown>;
    if (typeof record.tool !== "string" || record.tool.length === 0) {
      throw storedRowError("approval_by_tool_json[].tool", "non-empty string");
    }
    const decision = enumValue(
      record.decision,
      ["approved", "rejected", "missing"] as const,
      "approval_by_tool_json[].decision",
    );
    return { tool: record.tool, decision };
  });
}

function parseMetadata(row: Record<string, unknown>): AgentEvalCaseResult["metadata"] {
  const value = parseJson(row, "metadata_json");
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw storedRowError("metadata_json", "object");
  }
  const record = value as Record<string, unknown>;
  // v1.2.0 renamed the deterministic-script execution label to `native-script`. The strict reader
  // rejects historical rows carrying the removed framework label (dev-only, no-compat decision).
  const execution = enumValue(
    record.execution,
    ["recorded", "native-script", "mixed", "live"] as const,
    "metadata_json.execution",
  );
  if (typeof record.tenantId !== "string" || record.tenantId.length === 0) {
    throw storedRowError("metadata_json.tenantId", "non-empty string");
  }
  const chainSteps = record.chainSteps;
  if (
    chainSteps !== undefined &&
    (!Array.isArray(chainSteps) ||
      chainSteps.some((step) => typeof step !== "string" || step.length === 0))
  ) {
    throw storedRowError("metadata_json.chainSteps", "array of non-empty strings");
  }
  return {
    execution,
    tenantId: record.tenantId,
    ...(Array.isArray(chainSteps) ? { chainSteps: [...chainSteps] as string[] } : {}),
  };
}

/** ClickHouse row back to the domain result (strict: a bad field throws, never invents a value). */
export function fromClickHouseResultRow(row: Record<string, unknown>): AgentEvalCaseResult {
  const schemaVersion = requiredNonNegativeInteger(row, "schema_version");
  if (schemaVersion !== AGENT_EVAL_SCHEMA_VERSION) {
    throw storedRowError("schema_version", `supported schema version ${AGENT_EVAL_SCHEMA_VERSION}`);
  }
  const errorType = nullableString(row, "error_type");
  const errorMessage = nullableString(row, "error_message");
  if ((errorType === null) !== (errorMessage === null)) {
    throw storedRowError("error_type/error_message", "both present or both null");
  }
  return {
    schemaVersion: AGENT_EVAL_SCHEMA_VERSION,
    suiteId: requiredString(row, "suite_id"),
    suiteVersion: requiredString(row, "suite_version"),
    runId: requiredString(row, "run_id"),
    caseId: requiredString(row, "case_id"),
    agentType: requiredString(row, "agent_type"),
    mode: enumValue(rowValue(row, "mode"), ["fixture", "live"] as const, "mode"),
    orgId: requiredString(row, "org_id"),
    startedAt: parseTimestamp(rowValue(row, "started_at"), "started_at"),
    endedAt: parseTimestamp(rowValue(row, "ended_at"), "ended_at"),
    durationMs: requiredNonNegativeInteger(row, "duration_ms"),
    passed: requiredBool(row, "passed"),
    outcome: enumValue(rowValue(row, "outcome"), ["passed", "failed", "error"] as const, "outcome"),
    assertionResults: parseAssertions(row),
    toolCalls: parseToolCalls(row),
    offeredTools: stringArray(row, "offered_tools"),
    drafts: parseDrafts(row),
    toolSelectionAccuracy: requiredNumber(row, "tool_selection_accuracy"),
    invalidToolCalls: requiredNonNegativeInteger(row, "invalid_tool_calls"),
    unauthorizedAttempts: parseUnauthorizedAttempts(row),
    approvalLabel: enumValue(
      rowValue(row, "approval_label"),
      ["approved", "rejected", "missing", "not_required"] as const,
      "approval_label",
    ),
    approvalCounts: {
      approved: requiredNonNegativeInteger(row, "approvals_approved"),
      rejected: requiredNonNegativeInteger(row, "approvals_rejected"),
      missing: requiredNonNegativeInteger(row, "approvals_missing"),
    },
    approvalLabels: parseApprovalLabels(row),
    blockedTools: stringArray(row, "blocked_tools"),
    tokens: {
      input: requiredNonNegativeInteger(row, "tokens_input"),
      output: requiredNonNegativeInteger(row, "tokens_output"),
      total: requiredNonNegativeInteger(row, "tokens_total"),
    },
    costMicros: nullableNonNegativeInteger(row, "cost_micros"),
    costUnknown: requiredBool(row, "cost_unknown"),
    retries: requiredNonNegativeInteger(row, "retries"),
    stopReason: requiredString(row, "stop_reason"),
    promptHash: requiredString(row, "prompt_hash"),
    error: errorType && errorMessage ? { type: errorType, message: errorMessage } : null,
    metadata: parseMetadata(row),
    retentionDays: requiredNonNegativeInteger(row, "retention_days"),
  };
}
