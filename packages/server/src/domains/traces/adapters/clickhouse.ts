import type { ClickHouseClient } from "@clickhouse/client";
import { createClient } from "@clickhouse/client";
import { ServiceUnavailableError } from "../../../kernel/errors/domain-error";
import {
  type NormalizedTokenUsage,
  TOKEN_USAGE_FIELDS,
  type TokenUsageField,
  type TraceApprovalDecision,
  type TraceObservation,
  type TracePayload,
  type TracePayloadMode,
  type TraceSpanKind,
  type TraceSpanStatus,
  type TraceStorage,
} from "../types";
import { normalizeOrgId, normalizeTraceId, normalizeUuid, traceError } from "../validation";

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

function parseClickHouseTimestamp(value: unknown, field: string): Date {
  const text = String(value ?? "");
  const normalized = text.includes("T") ? text : text.replace(" ", "T");
  const date = new Date(normalized.endsWith("Z") ? normalized : `${normalized}Z`);
  if (Number.isNaN(date.getTime())) {
    throw traceError("TRACE_INVALID_STORED_ROW", `Invalid ${field} in trace_observations`, {
      field,
    });
  }
  return date;
}

function stringOrNull(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const text = String(value);
  return text.length > 0 ? text : null;
}

function numberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function boolFromRow(value: unknown): boolean {
  return value === true || value === 1 || value === "1" || value === "true";
}

function enumFromRow<T extends string>(value: unknown, allowed: readonly T[], field: string): T {
  const text = String(value ?? "");
  if (!(allowed as readonly string[]).includes(text)) {
    throw traceError(
      "TRACE_INVALID_STORED_ROW",
      `Invalid ${field} in trace_observations: ${text}`,
      { field, value: text },
    );
  }
  return text as T;
}

function optionalEnumFromRow<T extends string>(
  value: unknown,
  allowed: readonly T[],
  field: string,
): T | null {
  const text = stringOrNull(value);
  if (text === null) return null;
  return enumFromRow(text, allowed, field);
}

function unknownUsageFields(value: unknown): TokenUsageField[] {
  if (!Array.isArray(value)) return [];
  const allowed = new Set<string>(TOKEN_USAGE_FIELDS);
  const out: TokenUsageField[] = [];
  for (const entry of value) {
    if (typeof entry === "string" && allowed.has(entry)) out.push(entry as TokenUsageField);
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
  inline: unknown,
  ref: unknown,
  sha256: unknown,
  bytes: unknown,
): TracePayload {
  const hash = stringOrNull(sha256);
  const size = numberOrNull(bytes);
  const storageKey = stringOrNull(ref);
  return {
    inlineJson: stringOrNull(inline) ?? "null",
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
  const schemaVersion = Number(row.schema_version);
  if (schemaVersion !== 1) {
    throw traceError(
      "TRACE_INVALID_STORED_ROW",
      `Unsupported trace observation schema version: ${String(row.schema_version)}`,
      { schemaVersion },
    );
  }
  const usage: NormalizedTokenUsage = {
    input: numberOrNull(row.tokens_input),
    output: numberOrNull(row.tokens_output),
    total: numberOrNull(row.tokens_total),
    cacheRead: numberOrNull(row.tokens_cache_read),
    cacheWrite: numberOrNull(row.tokens_cache_write),
    reasoning: numberOrNull(row.tokens_reasoning),
    unknownFields: unknownUsageFields(row.tokens_unknown),
    costMicros: numberOrNull(row.usage_cost_micros),
    costUnknown: boolFromRow(row.usage_cost_unknown),
    rawJson: stringOrNull(row.usage_raw),
  };
  const errorType = stringOrNull(row.error_type);
  const errorMessage = stringOrNull(row.error_message);
  return {
    schemaVersion: 1,
    orgId: String(row.org_id ?? ""),
    traceId: String(row.trace_id ?? ""),
    spanId: String(row.span_id ?? ""),
    parentSpanId: stringOrNull(row.parent_span_id),
    runId: String(row.run_id ?? ""),
    rootRunId: String(row.root_run_id ?? ""),
    parentRunId: stringOrNull(row.parent_run_id),
    kind: enumFromRow(
      row.kind,
      ["run", "step", "model_attempt", "tool_call", "approval"] as const,
      "kind",
    ) as TraceSpanKind,
    name: stringOrNull(row.name),
    status: enumFromRow(
      row.status,
      ["ok", "error", "cancelled"] as const,
      "status",
    ) as TraceSpanStatus,
    agentType: stringOrNull(row.agent_type),
    registeredAgentId: stringOrNull(row.registered_agent_id),
    startedAt: parseClickHouseTimestamp(row.started_at, "started_at"),
    endedAt: parseClickHouseTimestamp(row.ended_at, "ended_at"),
    durationMs: numberOrNull(row.duration_ms) ?? 0,
    provider: stringOrNull(row.provider),
    model: stringOrNull(row.model),
    promptHash: stringOrNull(row.prompt_hash),
    promptVersion: stringOrNull(row.prompt_version),
    usage,
    finishReason: stringOrNull(row.finish_reason),
    stopReason: stringOrNull(row.stop_reason),
    toolName: stringOrNull(row.tool_name),
    toolVersion: stringOrNull(row.tool_version),
    toolCallId: stringOrNull(row.tool_call_id),
    args: payloadFromRow(row.args_json, row.args_ref, row.args_sha256, row.args_bytes),
    result: payloadFromRow(row.result_json, row.result_ref, row.result_sha256, row.result_bytes),
    error: errorType || errorMessage ? { type: errorType, message: errorMessage } : null,
    capabilityId: stringOrNull(row.capability_id),
    grantId: stringOrNull(row.grant_id),
    approvalId: stringOrNull(row.approval_id),
    approvalDecision: optionalEnumFromRow(
      row.approval_decision,
      ["approved", "rejected", "expired"] as const,
      "approval_decision",
    ) as TraceApprovalDecision | null,
    idempotencyKey: stringOrNull(row.idempotency_key),
    attempt: numberOrNull(row.attempt) ?? 1,
    maxAttempts: numberOrNull(row.max_attempts),
    retryOfSpanId: stringOrNull(row.retry_of_span_id),
    redactionMode: enumFromRow(
      row.redaction_mode,
      ["full", "redacted", "reference", "none"] as const,
      "redaction_mode",
    ) as TracePayloadMode,
    retentionPolicy: String(row.retention_policy ?? ""),
    retentionDays: numberOrNull(row.retention_days) ?? 0,
    expiresAt: parseClickHouseTimestamp(row.expires_at, "expires_at"),
    metadataJson: stringOrNull(row.metadata_json) ?? "{}",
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
        `SELECT * FROM ${TRACE_OBSERVATIONS_TABLE}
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
        `SELECT * FROM ${TRACE_OBSERVATIONS_TABLE}
         WHERE org_id = {orgId:String} AND run_id = {runId:UUID}
         ORDER BY started_at ASC, span_id ASC
         LIMIT {limit:UInt32}`,
        { orgId: org, runId: run, limit },
      );
    },
  };
}
