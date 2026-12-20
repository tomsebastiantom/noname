import type { ClickHouseClient } from "@clickhouse/client";
import { describe, expect, it, vi } from "vitest";
import { toClickHouseResultRow } from "../results";
import type { AgentEvalCaseResult } from "../types";
import { createClickHouseAgentEvalResultStorage } from "./clickhouse";

function sampleResult(overrides: Partial<AgentEvalCaseResult> = {}): AgentEvalCaseResult {
  return {
    schemaVersion: 1,
    suiteId: "first-slice",
    suiteVersion: "1.0.0",
    runId: "11111111-1111-4111-8111-111111111111",
    caseId: "site-builder.golden",
    agentType: "site_builder",
    mode: "fixture",
    orgId: "org-eval-first-slice",
    startedAt: new Date("2026-12-19T12:00:00.000Z"),
    endedAt: new Date("2026-12-19T12:00:01.500Z"),
    durationMs: 1500,
    passed: true,
    outcome: "passed",
    assertionResults: [{ assertion: "tool_selection", passed: true, detail: "ok" }],
    toolCalls: [{ tool: "readDocument", status: "ok", choice: "correct", durationMs: 4 }],
    offeredTools: ["readDocument"],
    drafts: [{ kind: "layout", operation: "create", validated: true }],
    toolSelectionAccuracy: 1,
    invalidToolCalls: 0,
    unauthorizedAttempts: [],
    approvalLabel: "approved",
    approvalCounts: { approved: 1, rejected: 0, missing: 0 },
    approvalLabels: [{ tool: "generateLayoutDraft", decision: "approved" }],
    blockedTools: [],
    tokens: { input: 10, output: 5, total: 15 },
    costMicros: null,
    costUnknown: true,
    retries: 0,
    stopReason: "completed",
    promptHash: "a".repeat(64),
    error: null,
    metadata: { execution: "recorded", tenantId: "first-slice" },
    retentionDays: 180,
    ...overrides,
  };
}

function fakeClient(rows: Record<string, unknown>[] = []) {
  const json = vi.fn(async () => rows);
  const query = vi.fn(
    async (_params: {
      query: string;
      format?: string;
      query_params?: Record<string, unknown>;
    }) => ({ json }),
  );
  const insert = vi.fn(
    async (_params: { table: string; values: unknown[]; format?: string }) => undefined,
  );
  const client = { insert, query } as unknown as ClickHouseClient;
  return { client, insert, query, json };
}

describe("ClickHouse agent-eval result storage", () => {
  it("appends per-case results as JSONEachRow into the dedicated table", async () => {
    const { client, insert } = fakeClient();
    const storage = createClickHouseAgentEvalResultStorage({ client });
    const result = sampleResult();
    await storage.append([result]);
    expect(insert).toHaveBeenCalledTimes(1);
    expect(insert).toHaveBeenCalledWith({
      table: "agent_eval_results",
      values: [toClickHouseResultRow(result)],
      format: "JSONEachRow",
    });

    const empty = fakeClient();
    await createClickHouseAgentEvalResultStorage({ client: empty.client }).append([]);
    expect(empty.insert).not.toHaveBeenCalled();
  });

  it("queries a run with an org filter, ordering and a bound, and maps rows back", async () => {
    const result = sampleResult();
    const row = toClickHouseResultRow(result) as unknown as Record<string, unknown>;
    const { client, query, json } = fakeClient([row]);
    const storage = createClickHouseAgentEvalResultStorage({ client });
    const rows = await storage.listRunResults(result.orgId, result.runId, { limit: 5 });
    expect(rows).toEqual([result]);
    expect(json).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledTimes(1);
    const call = query.mock.calls[0]?.[0] as
      | { query: string; format: string; query_params: Record<string, unknown> }
      | undefined;
    expect(call?.format).toBe("JSONEachRow");
    expect(call?.query).toContain("SELECT * FROM agent_eval_results");
    expect(call?.query).toContain("WHERE org_id = {orgId:String} AND run_id = {runId:UUID}");
    expect(call?.query).toContain("ORDER BY started_at ASC, case_id ASC");
    expect(call?.query).toContain("LIMIT {limit:UInt32}");
    expect(call?.query).not.toMatch(/\b(CREATE|ALTER|DROP|INSERT)\b/i);
    expect(call?.query_params).toEqual({
      orgId: result.orgId,
      runId: result.runId,
      limit: 5,
    });
  });

  it("queries one case across runs with suite, version and case filters", async () => {
    const result = sampleResult();
    const { client, query } = fakeClient([
      toClickHouseResultRow(result) as unknown as Record<string, unknown>,
    ]);
    const storage = createClickHouseAgentEvalResultStorage({ client });
    const rows = await storage.listCaseResults(
      result.orgId,
      result.suiteId,
      result.suiteVersion,
      result.caseId,
    );
    expect(rows).toHaveLength(1);
    const call = query.mock.calls[0]?.[0] as
      | { query: string; query_params: Record<string, unknown> }
      | undefined;
    expect(call?.query).toContain("org_id = {orgId:String} AND suite_id = {suiteId:String}");
    expect(call?.query).toContain(
      "AND suite_version = {suiteVersion:String} AND case_id = {caseId:String}",
    );
    expect(call?.query_params).toEqual({
      orgId: result.orgId,
      suiteId: result.suiteId,
      suiteVersion: result.suiteVersion,
      caseId: result.caseId,
      limit: 1000,
    });
  });

  it("refuses invalid query inputs before calling the client", async () => {
    const { client, query } = fakeClient();
    const storage = createClickHouseAgentEvalResultStorage({ client });
    await expect(
      storage.listRunResults("", "11111111-1111-4111-8111-111111111111"),
    ).rejects.toMatchObject({
      code: "AGENT_EVAL_INVALID_ORG",
    });
    await expect(storage.listRunResults("org", "not-a-uuid")).rejects.toMatchObject({
      code: "AGENT_EVAL_INVALID_ID",
    });
    await expect(
      storage.listRunResults("org", "11111111-1111-4111-8111-111111111111", { limit: 0 }),
    ).rejects.toMatchObject({ code: "AGENT_EVAL_INVALID_LIMIT" });
    await expect(
      storage.listRunResults("org", "11111111-1111-4111-8111-111111111111", { limit: 5001 }),
    ).rejects.toMatchObject({ code: "AGENT_EVAL_INVALID_LIMIT" });
    await expect(storage.listCaseResults("org", "", "1.0.0", "case")).rejects.toMatchObject({
      code: "AGENT_EVAL_INVALID_QUERY",
    });
    expect(query).not.toHaveBeenCalled();
  });

  it("rejects an invalid stored row instead of inventing values", async () => {
    const result = sampleResult();
    const row = {
      ...(toClickHouseResultRow(result) as unknown as Record<string, unknown>),
      schema_version: 2,
    };
    const { client } = fakeClient([row]);
    const storage = createClickHouseAgentEvalResultStorage({ client });
    await expect(storage.listRunResults(result.orgId, result.runId)).rejects.toMatchObject({
      code: "AGENT_EVAL_INVALID_STORED_ROW",
    });
  });
});
