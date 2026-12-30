import type { ClickHouseClient } from "@clickhouse/client";
import { createClient } from "@clickhouse/client";
import { type DomainError, ServiceUnavailableError } from "../../../kernel/errors/domain-error";
import { clickHouseTracer } from "../../../platform/tracing/clickhouse";
import {
  type NormalizedTokenUsage,
  TOKEN_USAGE_FIELDS,
  type TokenUsageField,
  type TraceApprovalDecision,
  type TraceContent,
  type TraceObservation,
  type TracePayloadMode,
  type TraceSpanKind,
  type TraceSpanStatus,
  type TraceStorage,
} from "../types";
import {
  normalizeOrgId,
  normalizeSpanId,
  normalizeTraceId,
  normalizeUuid,
  traceError,
} from "../validation";

export const TRACE_OBSERVATIONS_TABLE = "trace_observations";

export const DEFAULT_TRACE_READ_LIMIT = 1_000;
export const MAX_TRACE_READ_LIMIT = 5_000;

function getClickHouseCredentials(): { username: string; password: string } {
  const username = process.env.CLICKHOUSE_USER;
  const password = process.env.CLICKHOUSE_PASSWORD;
  if (process.env.NODE_ENV === "production") {
    if (!username || !password) {
      throw new ServiceUnavailableError(
        "CLICKHOUSE_USER and CLICKHOUSE_PASSWORD are required in production",
      );
    }
    return { username, password };
  }
  return {
    username: username || "noname",
    password: password || "noname_dev",
  };
}

function createTraceClickHouseClient(): ClickHouseClient {
  const url = process.env.CLICKHOUSE_URL || "http://localhost:8123";
  const { username, password } = getClickHouseCredentials();
  return createClient({
    url,
    username,
    password,
    database: process.env.CLICKHOUSE_DB || "app",
    request_timeout: 10_000,
    tracer: clickHouseTracer(),
  });
}

/**
 * One shared client per process, following the analytics adapter. The trace adapter never issues
 * DDL: ClickHouse has no transactional DDL, so `packages/server/clickhouse/migrate.ts` applies
 * `0003_trace_observations.sql` before the API rolls.
 */
const state: { client: ClickHouseClient | null } = { client: null };

function resolveTraceClickHouseClient(injected: ClickHouseClient | undefined): ClickHouseClient {
  if (injected) return injected;
  if (state.client) return state.client;
  const created = createTraceClickHouseClient();
  state.client = created;
  return created;
}

function clickHouseTimestamp(date: Date): string {
  return date.toISOString().replace("T", " ").replace("Z", "");
}

/** `DateTime` (seconds) for `expires_at`; retention is day-granular. */
function clickHouseDateTime(date: Date): string {
  return date.toISOString().replace("T", " ").slice(0, 19);
}

function storedRowError(field: string, expected: string): DomainError {
  return traceError(
    "TRACE_INVALID_STORED_ROW",
    `Invalid or missing ${field} in trace_observations (expected ${expected})`,
    { field },
  );
}

function parseClickHouseTimestamp(value: unknown, field: string): Date {
  if (typeof value !== "string" || value.length === 0) {
    throw storedRowError(field, "timestamp string");
  }
  const normalized = value.includes("T") ? value : value.replace(" ", "T");
  const date = new Date(normalized.endsWith("Z") ? normalized : `${normalized}Z`);
  if (Number.isNaN(date.getTime())) {
    throw storedRowError(field, "valid timestamp");
  }
  return date;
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
  // Every numeric trace column is an unsigned integer; reject blanks, signs and floats rather
  // than letting Number(" ") or Number("0x10") invent a value.
  if (!/^\d+$/.test(trimmed)) return null;
  const number = Number(trimmed);
  return Number.isSafeInteger(number) ? number : null;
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

function requiredPositiveInteger(row: Record<string, unknown>, field: string): number {
  const number = requiredNonNegativeInteger(row, field);
  if (number < 1) throw storedRowError(field, "positive integer");
  return number;
}

function nullableNumber(row: Record<string, unknown>, field: string): number | null {
  const value = rowValue(row, field);
  if (value === null) return null;
  const number = numericValue(value);
  if (number === null) throw storedRowError(field, "number or null");
  return number;
}

function nullableNonNegativeInteger(row: Record<string, unknown>, field: string): number | null {
  const number = nullableNumber(row, field);
  if (number !== null && (!Number.isInteger(number) || number < 0)) {
    throw storedRowError(field, "non-negative integer or null");
  }
  return number;
}

function nullablePositiveInteger(row: Record<string, unknown>, field: string): number | null {
  const number = nullableNonNegativeInteger(row, field);
  if (number !== null && number < 1) throw storedRowError(field, "positive integer or null");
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

function requiredEnum<T extends string>(
  row: Record<string, unknown>,
  field: string,
  allowed: readonly T[],
): T {
  return enumValue(rowValue(row, field), allowed, field);
}

function nullableEnum<T extends string>(
  row: Record<string, unknown>,
  field: string,
  allowed: readonly T[],
): T | null {
  const value = rowValue(row, field);
  if (value === null) return null;
  return enumValue(value, allowed, field);
}

function requiredOrgId(row: Record<string, unknown>, field: string): string {
  const value = requiredString(row, field);
  try {
    return normalizeOrgId(value);
  } catch {
    throw storedRowError(field, "org id");
  }
}

function requiredTraceId(row: Record<string, unknown>, field: string): string {
  const value = requiredString(row, field);
  try {
    return normalizeTraceId(value);
  } catch {
    throw storedRowError(field, "32-character hex trace id");
  }
}

function requiredSpanId(row: Record<string, unknown>, field: string): string {
  const value = requiredString(row, field);
  try {
    return normalizeSpanId(value, field);
  } catch {
    throw storedRowError(field, "16-character hex span id");
  }
}

function nullableSpanId(row: Record<string, unknown>, field: string): string | null {
  const value = nullableString(row, field);
  if (value === null) return null;
  try {
    return normalizeSpanId(value, field);
  } catch {
    throw storedRowError(field, "16-character hex span id or null");
  }
}

function requiredUuid(row: Record<string, unknown>, field: string): string {
  const value = requiredString(row, field);
  try {
    return normalizeUuid(value, field);
  } catch {
    throw storedRowError(field, "UUID");
  }
}

function nullableUuid(row: Record<string, unknown>, field: string): string | null {
  const value = nullableString(row, field);
  if (value === null) return null;
  try {
    return normalizeUuid(value, field);
  } catch {
    throw storedRowError(field, "UUID or null");
  }
}

function requiredUnknownUsageFields(
  row: Record<string, unknown>,
  field: string,
): TokenUsageField[] {
  const value = rowValue(row, field);
  if (!Array.isArray(value)) throw storedRowError(field, "array of token field names");
  const allowed = new Set<string>(TOKEN_USAGE_FIELDS);
  const out: TokenUsageField[] = [];
  for (const entry of value) {
    if (typeof entry !== "string" || !allowed.has(entry)) {
      throw storedRowError(field, "known token field names");
    }
    out.push(entry as TokenUsageField);
  }
  return out;
}

/** Domain observation to the wide ClickHouse row. */
export function toClickHouseTraceRow(observation: TraceObservation): Record<string, unknown> {
  const usage = observation.usage;
  return {
    schema_version: observation.schemaVersion,
    org_id: observation.orgId,
    trace_id: observation.traceId,
    span_id: observation.spanId,
    parent_span_id: observation.parentSpanId,
    run_id: observation.runId,
    root_run_id: observation.rootRunId,
    parent_run_id: observation.parentRunId,
    kind: observation.kind,
    name: observation.name,
    status: observation.status,
    agent_type: observation.agentType,
    registered_agent_id: observation.registeredAgentId,
    started_at: clickHouseTimestamp(observation.startedAt),
    ended_at: clickHouseTimestamp(observation.endedAt),
    duration_ms: observation.durationMs,
    provider: observation.provider,
    model: observation.model,
    prompt_hash: observation.promptHash,
    prompt_version: observation.promptVersion,
    tokens_input: usage.input,
    tokens_output: usage.output,
    tokens_total: usage.total,
    tokens_cache_read: usage.cacheRead,
    tokens_cache_write: usage.cacheWrite,
    tokens_reasoning: usage.reasoning,
    tokens_unknown: usage.unknownFields,
    usage_cost_micros: usage.costMicros,
    usage_cost_unknown: usage.costUnknown ? 1 : 0,
    usage_raw: usage.rawJson,
    finish_reason: observation.finishReason,
    stop_reason: observation.stopReason,
    tool_name: observation.toolName,
    tool_version: observation.toolVersion,
    tool_call_id: observation.toolCallId,
    args_json: observation.args.inlineJson,
    args_ref: observation.args.ref?.storageKey ?? null,
    args_sha256: observation.args.sha256,
    args_bytes: observation.args.bytes,
    result_json: observation.result.inlineJson,
    result_ref: observation.result.ref?.storageKey ?? null,
    result_sha256: observation.result.sha256,
    result_bytes: observation.result.bytes,
    error_type: observation.error?.type ?? null,
    error_message: observation.error?.message ?? null,
    capability_id: observation.capabilityId,
    grant_id: observation.grantId,
    approval_id: observation.approvalId,
    approval_decision: observation.approvalDecision,
    idempotency_key: observation.idempotencyKey,
    attempt: observation.attempt,
    max_attempts: observation.maxAttempts,
    retry_of_span_id: observation.retryOfSpanId,
    redaction_mode: observation.redactionMode,
    retention_policy: observation.retentionPolicy,
    retention_days: observation.retentionDays,
    expires_at: clickHouseDateTime(observation.expiresAt),
    metadata_json: observation.metadataJson,
  };
}

function payloadFromRow(
  row: Record<string, unknown>,
  inlineField: string,
  refField: string,
  shaField: string,
  bytesField: string,
): TraceContent {
  const inlineJson = requiredString(row, inlineField);
  const storageKey = nullableString(row, refField);
  const hash = nullableString(row, shaField);
  const size = nullableNonNegativeInteger(row, bytesField);
  return {
    inlineJson,
    ref: storageKey
      ? {
          storageKey,
          ...(hash ? { sha256: hash } : {}),
          ...(size !== null ? { bytes: size } : {}),
        }
      : null,
    sha256: hash,
    bytes: size,
  };
}

/** ClickHouse row back to the domain observation. */
export function fromClickHouseTraceRow(row: Record<string, unknown>): TraceObservation {
  const schemaVersion = requiredNonNegativeInteger(row, "schema_version");
  if (schemaVersion !== 1) {
    throw storedRowError("schema_version", "supported schema version 1");
  }
  const usage: NormalizedTokenUsage = {
    input: nullableNonNegativeInteger(row, "tokens_input"),
    output: nullableNonNegativeInteger(row, "tokens_output"),
    total: nullableNonNegativeInteger(row, "tokens_total"),
    cacheRead: nullableNonNegativeInteger(row, "tokens_cache_read"),
    cacheWrite: nullableNonNegativeInteger(row, "tokens_cache_write"),
    reasoning: nullableNonNegativeInteger(row, "tokens_reasoning"),
    unknownFields: requiredUnknownUsageFields(row, "tokens_unknown"),
    costMicros: nullableNonNegativeInteger(row, "usage_cost_micros"),
    costUnknown: requiredBool(row, "usage_cost_unknown"),
    rawJson: nullableString(row, "usage_raw"),
  };
  const errorType = nullableString(row, "error_type");
  const errorMessage = nullableString(row, "error_message");
  const startedAt = parseClickHouseTimestamp(rowValue(row, "started_at"), "started_at");
  const endedAt = parseClickHouseTimestamp(rowValue(row, "ended_at"), "ended_at");
  if (endedAt.getTime() < startedAt.getTime()) {
    throw storedRowError("ended_at", "timestamp not before started_at");
  }
  return {
    schemaVersion: 1,
    orgId: requiredOrgId(row, "org_id"),
    traceId: requiredTraceId(row, "trace_id"),
    spanId: requiredSpanId(row, "span_id"),
    parentSpanId: nullableSpanId(row, "parent_span_id"),
    runId: requiredUuid(row, "run_id"),
    rootRunId: requiredUuid(row, "root_run_id"),
    parentRunId: nullableUuid(row, "parent_run_id"),
    kind: requiredEnum(row, "kind", [
      "run",
      "step",
      "model_attempt",
      "tool_call",
      "approval",
    ] as const) as TraceSpanKind,
    name: nullableString(row, "name"),
    status: requiredEnum(row, "status", ["ok", "error", "cancelled"] as const) as TraceSpanStatus,
    agentType: nullableString(row, "agent_type"),
    registeredAgentId: nullableUuid(row, "registered_agent_id"),
    startedAt,
    endedAt,
    durationMs: requiredNonNegativeInteger(row, "duration_ms"),
    provider: nullableString(row, "provider"),
    model: nullableString(row, "model"),
    promptHash: nullableString(row, "prompt_hash"),
    promptVersion: nullableString(row, "prompt_version"),
    usage,
    finishReason: nullableString(row, "finish_reason"),
    stopReason: nullableString(row, "stop_reason"),
    toolName: nullableString(row, "tool_name"),
    toolVersion: nullableString(row, "tool_version"),
    toolCallId: nullableString(row, "tool_call_id"),
    args: payloadFromRow(row, "args_json", "args_ref", "args_sha256", "args_bytes"),
    result: payloadFromRow(row, "result_json", "result_ref", "result_sha256", "result_bytes"),
    error: errorType || errorMessage ? { type: errorType, message: errorMessage } : null,
    capabilityId: nullableString(row, "capability_id"),
    grantId: nullableString(row, "grant_id"),
    approvalId: nullableUuid(row, "approval_id"),
    approvalDecision: nullableEnum(row, "approval_decision", [
      "approved",
      "rejected",
      "expired",
    ] as const) as TraceApprovalDecision | null,
    idempotencyKey: nullableString(row, "idempotency_key"),
    attempt: requiredPositiveInteger(row, "attempt"),
    maxAttempts: nullablePositiveInteger(row, "max_attempts"),
    retryOfSpanId: nullableSpanId(row, "retry_of_span_id"),
    redactionMode: requiredEnum(row, "redaction_mode", [
      "full",
      "redacted",
      "reference",
      "none",
    ] as const) as TracePayloadMode,
    retentionPolicy: requiredString(row, "retention_policy"),
    retentionDays: requiredPositiveInteger(row, "retention_days"),
    expiresAt: parseClickHouseTimestamp(rowValue(row, "expires_at"), "expires_at"),
    metadataJson: requiredString(row, "metadata_json"),
  };
}

function resolveReadLimit(limit: number | undefined): number {
  if (limit === undefined) return DEFAULT_TRACE_READ_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_TRACE_READ_LIMIT) {
    throw traceError(
      "TRACE_INVALID_LIMIT",
      `limit must be an integer in 1..${MAX_TRACE_READ_LIMIT}`,
    );
  }
  return limit;
}

export function createClickHouseTraceStorage(
  options: { client?: ClickHouseClient } = {},
): TraceStorage {
  const client = resolveTraceClickHouseClient(options.client);

  async function readRows(
    query: string,
    queryParams: Record<string, string | number>,
  ): Promise<TraceObservation[]> {
    const result = await client.query({
      query,
      format: "JSONEachRow",
      query_params: queryParams,
    });
    const rows = await result.json<Record<string, unknown>>();
    return rows.map(fromClickHouseTraceRow);
  }

  return {
    async append(observations) {
      if (observations.length === 0) return;
      await client.insert({
        table: TRACE_OBSERVATIONS_TABLE,
        values: observations.map(toClickHouseTraceRow),
        format: "JSONEachRow",
      });
    },

    async listTraceSpans(orgId, traceId, options = {}) {
      const org = normalizeOrgId(orgId);
      const trace = normalizeTraceId(traceId);
      const limit = resolveReadLimit(options.limit);
      return readRows(
        `SELECT * FROM ${TRACE_OBSERVATIONS_TABLE} FINAL
         WHERE org_id = {orgId:String} AND trace_id = {traceId:String}
         ORDER BY started_at ASC, span_id ASC
         LIMIT {limit:UInt32}`,
        { orgId: org, traceId: trace, limit },
      );
    },

    async listRunSpans(orgId, runId, options = {}) {
      const org = normalizeOrgId(orgId);
      const run = normalizeUuid(runId, "runId");
      const limit = resolveReadLimit(options.limit);
      return readRows(
        `SELECT * FROM ${TRACE_OBSERVATIONS_TABLE} FINAL
         WHERE org_id = {orgId:String} AND run_id = {runId:UUID}
         ORDER BY started_at ASC, span_id ASC
         LIMIT {limit:UInt32}`,
        { orgId: org, runId: run, limit },
      );
    },
  };
}
