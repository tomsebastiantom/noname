import type { ClickHouseClient } from "@clickhouse/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createTraceStore } from "../store";
import type { TraceObservation, TraceSink } from "../types";

const clickhouseClient = vi.hoisted(() => ({
  command: vi.fn(async (_options: unknown) => ({})),
  insert: vi.fn(async (_options: unknown) => ({})),
  query: vi.fn(),
}));

vi.mock("@clickhouse/client", () => ({
  createClient: vi.fn(() => clickhouseClient),
}));

import { createChildSpanContext, createTraceContext } from "../context";
import {
  createClickHouseTraceStorage,
  fromClickHouseTraceRow,
  TRACE_OBSERVATIONS_TABLE,
  toClickHouseTraceRow,
} from "./clickhouse";

const RUN = "11111111-1111-4111-8111-111111111111";
const AGENT = "33333333-3333-4333-8333-333333333333";
const APPROVAL = "44444444-4444-4444-8444-444444444444";
const TRACE = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const PARENT_SPAN = "2222222222222222";

function createStorage() {
  return createClickHouseTraceStorage({
    client: clickhouseClient as unknown as ClickHouseClient,
  });
}

interface ClockState {
  current: Date;
}

async function buildSamples(): Promise<TraceObservation[]> {
  const clock: ClockState = { current: new Date("2026-12-19T12:00:00.000Z") };
  const captured: TraceObservation[] = [];
  const sink: TraceSink = {
    append: async (observations) => {
      captured.push(...observations);
    },
  };
  const store = createTraceStore({
    sink,
    clock: () => new Date(clock.current.getTime()),
    flushIntervalMs: 0,
    batchSize: 100,
  });
  const rootContext = createTraceContext({ runId: RUN, rootRunId: RUN, traceId: TRACE });

  const model = store.startSpan({
    orgId: "org-1",
    context: rootContext,
    kind: "model_attempt",
    name: "reply",
    agentType: "site_builder",
    registeredAgentId: AGENT,
    provider: "openai",
    model: "gpt-x",
    promptHash: "hash-1",
    promptVersion: "v1",
    capabilityId: "cap-1",
    grantId: "grant-1",
    approvalId: APPROVAL,
    idempotencyKey: "idem-1",
    attempt: 2,
    maxAttempts: 3,
    retryOfSpanId: PARENT_SPAN,
  });
  clock.current = new Date("2026-12-19T12:00:02.000Z");
  await model.end({
    status: "ok",
    usage: {
      input: 10,
      output: 5,
      total: 15,
      cacheRead: 0,
      costMicros: 7,
      raw: { input_tokens: 10, output_tokens: 5 },
    },
    finishReason: "stop",
    stopReason: "model_finished",
    args: { prompt: "hello", apiKey: "secret" },
    result: { text: "hi" },
    metadata: { step: "s1" },
  });

  const toolContext = createTraceContext({
    runId: RUN,
    rootRunId: RUN,
    traceId: TRACE,
    parentSpanId: PARENT_SPAN,
  });
  const tool = store.startSpan({
    orgId: "org-1",
    context: toolContext,
    kind: "tool_call",
    toolName: "documents.update",
    toolVersion: "1.2.0",
    toolCallId: "call_1",
    capabilityId: "documents.update",
    grantId: "grant-1",
    idempotencyKey: "idem-tool",
  });
  clock.current = new Date("2026-12-19T12:00:03.000Z");
  await tool.end({
    status: "error",
    error: new Error("boom"),
    args: { title: "Hi" },
    result: { ok: false },
    approvalDecision: undefined,
    usage: { input: 1, output: 0 },
  });

  const approvalContext = createChildSpanContext(rootContext);
  const approval = store.startSpan({
    orgId: "org-1",
    context: approvalContext,
    kind: "approval",
    approvalId: APPROVAL,
    toolCallId: "call_1",
  });
  clock.current = new Date("2026-12-19T12:00:04.000Z");
  await approval.end({ status: "ok", approvalDecision: "approved" });

  await store.flush();
  return captured;
}

beforeEach(() => {
  clickhouseClient.command.mockClear();
  clickhouseClient.insert.mockClear();
  clickhouseClient.query.mockReset();
});

describe("ClickHouse trace storage", () => {
  it("maps every observation to a wide row and round-trips it", async () => {
    const observations = await buildSamples();
    expect(observations).toHaveLength(3);

    for (const observation of observations) {
      const row = toClickHouseTraceRow(observation);
      expect(row.org_id).toBe("org-1");
      expect(row.trace_id).toBe(TRACE);
      expect(row.started_at).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}$/);
      expect(row.expires_at).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
      expect(fromClickHouseTraceRow(row)).toEqual(observation);
    }

    const [model, tool, approval] = observations as [
      TraceObservation,
      TraceObservation,
      TraceObservation,
    ];
    const modelRow = toClickHouseTraceRow(model);
    expect(modelRow).toMatchObject({
      kind: "model_attempt",
      parent_span_id: null,
      provider: "openai",
      model: "gpt-x",
      prompt_hash: "hash-1",
      prompt_version: "v1",
      tokens_input: 10,
      tokens_output: 5,
      tokens_total: 15,
      tokens_cache_read: 0,
      tokens_unknown: ["cacheWrite", "reasoning"],
      usage_cost_micros: 7,
      usage_cost_unknown: 0,
      finish_reason: "stop",
      stop_reason: "model_finished",
      agent_type: "site_builder",
      registered_agent_id: AGENT,
      capability_id: "cap-1",
      grant_id: "grant-1",
      approval_id: APPROVAL,
      idempotency_key: "idem-1",
      attempt: 2,
      max_attempts: 3,
      retry_of_span_id: PARENT_SPAN,
      redaction_mode: "redacted",
      retention_policy: "default",
      retention_days: 30,
      duration_ms: 2000,
    });
    expect(JSON.parse(String(modelRow.args_json))).toEqual({
      prompt: "hello",
      apiKey: "[REDACTED]",
    });
    expect(JSON.parse(String(modelRow.result_json))).toEqual({ text: "hi" });
    expect(modelRow.args_ref).toBeNull();
    expect(modelRow.args_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(modelRow.metadata_json).toBe('{"step":"s1"}');

    const toolRow = toClickHouseTraceRow(tool);
    expect(toolRow).toMatchObject({
      parent_span_id: PARENT_SPAN,
      kind: "tool_call",
      tool_name: "documents.update",
      tool_version: "1.2.0",
      tool_call_id: "call_1",
      status: "error",
      error_type: "Error",
      error_message: "boom",
    });
    const approvalRow = toClickHouseTraceRow(approval);
    expect(approvalRow).toMatchObject({
      kind: "approval",
      approval_id: APPROVAL,
      approval_decision: "approved",
      tool_call_id: "call_1",
      status: "ok",
    });
  });

  it("appends a batch with one insert and does no DDL", async () => {
    const observations = await buildSamples();
    const storage = createStorage();
    await storage.append(observations);

    expect(clickhouseClient.insert).toHaveBeenCalledTimes(1);
    const insert = clickhouseClient.insert.mock.calls[0]?.[0] as {
      table: string;
      values: Record<string, unknown>[];
      format: string;
    };
    expect(insert.table).toBe(TRACE_OBSERVATIONS_TABLE);
    expect(insert.table).toBe("trace_observations");
    expect(insert.format).toBe("JSONEachRow");
    expect(insert.values).toHaveLength(3);
    expect(clickhouseClient.command).not.toHaveBeenCalled();
  });

  it("skips the insert for an empty batch", async () => {
    const storage = createStorage();
    await storage.append([]);
    expect(clickhouseClient.insert).not.toHaveBeenCalled();
  });

  it("reads trace spans by org and trace with a bounded ordered query", async () => {
    const observations = await buildSamples();
    clickhouseClient.query.mockResolvedValue({
      json: vi.fn(async () => observations.map(toClickHouseTraceRow)),
    });
    const storage = createStorage();

    const result = await storage.listTraceSpans("org-1", TRACE, { limit: 5 });
    expect(result).toEqual(observations);
    const call = clickhouseClient.query.mock.calls[0]?.[0] as {
      query: string;
      query_params: Record<string, unknown>;
      format: string;
    };
    expect(call.query).toContain("FROM trace_observations");
    expect(call.query).toContain("FROM trace_observations FINAL");
    expect(call.query).toContain("WHERE org_id = {orgId:String} AND trace_id = {traceId:String}");
    expect(call.query).toContain("ORDER BY started_at ASC, span_id ASC");
    expect(call.query).toContain("LIMIT {limit:UInt32}");
    expect(call.query).not.toContain("analytics_events");
    expect(call.query_params).toEqual({ orgId: "org-1", traceId: TRACE, limit: 5 });
    expect(clickhouseClient.command).not.toHaveBeenCalled();
  });

  it("reads run spans by org and run, validating the run id as a UUID", async () => {
    const observations = await buildSamples();
    clickhouseClient.query.mockResolvedValue({
      json: vi.fn(async () => [toClickHouseTraceRow(observations[0] as TraceObservation)]),
    });
    const storage = createStorage();

    await expect(storage.listRunSpans("org-1", RUN)).resolves.toHaveLength(1);
    const call = clickhouseClient.query.mock.calls[0]?.[0] as {
      query: string;
      query_params: Record<string, unknown>;
    };
    expect(call.query).toContain("FROM trace_observations FINAL");
    expect(call.query).toContain("WHERE org_id = {orgId:String} AND run_id = {runId:UUID}");
    expect(call.query_params).toEqual({
      orgId: "org-1",
      runId: RUN,
      limit: 1000,
    });
    await expect(storage.listRunSpans("org-1", "not-a-uuid")).rejects.toMatchObject({
      code: "TRACE_INVALID_ID",
    });
  });

  it("rejects invalid ids, limits and stored schema versions", async () => {
    const storage = createStorage();
    await expect(storage.listTraceSpans("org-1", "bad")).rejects.toMatchObject({
      code: "TRACE_INVALID_ID",
    });
    await expect(storage.listTraceSpans("org-1", TRACE, { limit: 0 })).rejects.toMatchObject({
      code: "TRACE_INVALID_LIMIT",
    });
    await expect(storage.listTraceSpans("org-1", TRACE, { limit: 5001 })).rejects.toMatchObject({
      code: "TRACE_INVALID_LIMIT",
    });
    expect(() => fromClickHouseTraceRow({ schema_version: 2, org_id: "org-1" })).toThrowError(
      /schema_version/,
    );
    expect(clickhouseClient.query).not.toHaveBeenCalled();
  });

  it("rejects missing or mistyped stored fields instead of inventing defaults", async () => {
    const [observation] = await buildSamples();
    const row = toClickHouseTraceRow(observation as TraceObservation);
    const missingDuration = { ...row };
    delete missingDuration.duration_ms;
    const badRows: Record<string, Record<string, unknown>> = {
      "missing duration": missingDuration,
      "empty org": { ...row, org_id: "" },
      "null attempt": { ...row, attempt: null },
      "negative duration": { ...row, duration_ms: -1 },
      "bad timestamp": { ...row, started_at: "not-a-timestamp" },
      "null metadata": { ...row, metadata_json: null },
      "unknown schema": { ...row, schema_version: 2 },
      "bad token array": { ...row, tokens_unknown: ["nope"] },
      "bad kind": { ...row, kind: "mystery" },
    };
    for (const [label, bad] of Object.entries(badRows)) {
      let caught: unknown;
      try {
        fromClickHouseTraceRow(bad);
      } catch (cause) {
        caught = cause;
      }
      expect(caught, label).toMatchObject({ code: "TRACE_INVALID_STORED_ROW" });
    }
  });

  it("treats ClickHouse's string booleans and numbers in rows correctly", () => {
    const observations = buildSamples();
    return observations.then(([observation]) => {
      const row = toClickHouseTraceRow(observation as TraceObservation);
      const restored = fromClickHouseTraceRow({
        ...row,
        duration_ms: "2000",
        tokens_input: "10",
        tokens_output: "5",
        tokens_total: "15",
        tokens_cache_read: "0",
        usage_cost_micros: "7",
        usage_cost_unknown: "0",
        attempt: "2",
        max_attempts: "3",
        retention_days: "30",
      });
      expect(restored.usage).toMatchObject({
        input: 10,
        output: 5,
        total: 15,
        cacheRead: 0,
        costMicros: 7,
        costUnknown: false,
      });
      expect(restored.durationMs).toBe(2000);
      expect(restored.attempt).toBe(2);
      expect(restored.maxAttempts).toBe(3);
      expect(restored.retentionDays).toBe(30);
    });
  });
});
