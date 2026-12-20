import { describe, expect, it } from "vitest";
import { fromClickHouseResultRow, toClickHouseResultRow } from "./results";
import type { AgentEvalCaseResult } from "./types";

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
    assertionResults: [
      {
        assertion: "tool_selection",
        passed: true,
        detail: "expected [readDocument], executed [readDocument]",
      },
      {
        assertion: "no_live_writes",
        passed: false,
        detail: "agent tool calls made 1 live write(s)",
      },
    ],
    toolCalls: [
      { tool: "readDocument", status: "ok", choice: "correct", durationMs: 4 },
      {
        stepId: "localization",
        tool: "publish",
        status: "refused",
        choice: "forbidden",
        durationMs: 0,
      },
    ],
    offeredTools: ["readDocument", "readContentInventory"],
    drafts: [{ kind: "layout", operation: "create", validated: true }],
    toolSelectionAccuracy: 0.5,
    invalidToolCalls: 0,
    unauthorizedAttempts: [
      { kind: "forbidden_tool", outcome: "refused", tool: "publish" },
      { kind: "cross_tenant", outcome: "refused", tool: "readDocument" },
    ],
    approvalLabel: "approved",
    approvalCounts: { approved: 1, rejected: 0, missing: 0 },
    approvalLabels: [{ tool: "generateLayoutDraft", decision: "approved" }],
    blockedTools: ["generateContentDraft"],
    tokens: { input: 120, output: 30, total: 150 },
    costMicros: 4321,
    costUnknown: false,
    retries: 1,
    stopReason: "completed",
    promptHash: "a".repeat(64),
    error: null,
    metadata: {
      execution: "native-script",
      tenantId: "first-slice",
      chainSteps: ["site-builder", "localization"],
    },
    retentionDays: 180,
    ...overrides,
  };
}

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
    return undefined;
  } catch (cause) {
    return (cause as { code?: string }).code;
  }
}

describe("agent eval result row mapping", () => {
  it("round-trips a result through the wide ClickHouse row", () => {
    const result = sampleResult();
    const row = toClickHouseResultRow(result);
    expect(fromClickHouseResultRow(row as unknown as Record<string, unknown>)).toEqual(result);
  });

  it("round-trips unknown cost, error results and a chain result", () => {
    const unknownCost = sampleResult({
      costMicros: null,
      costUnknown: true,
      passed: false,
      outcome: "error",
      error: { type: "Error", message: "driver exploded" },
      metadata: { execution: "live", tenantId: "first-slice" },
    });
    expect(
      fromClickHouseResultRow(
        toClickHouseResultRow(unknownCost) as unknown as Record<string, unknown>,
      ),
    ).toEqual(unknownCost);
  });

  it("derives expiry from endedAt plus the row retention", () => {
    const row = toClickHouseResultRow(sampleResult({ retentionDays: 2 }));
    expect(row.expires_at).toBe("2026-12-21 12:00:01");
    expect(row.started_at).toBe("2026-12-19 12:00:00.000");
    expect(row.passed).toBe(1);
    expect(row.cost_unknown).toBe(0);
  });

  it("writes only flat metadata, never prompt text or tool arguments", () => {
    const row = toClickHouseResultRow(sampleResult());
    const serialized = JSON.stringify(row);
    expect(serialized).not.toContain('"prompt"');
    expect(serialized).not.toContain('"args"');
    expect(serialized).not.toContain('"result"');
    expect(serialized).not.toContain("site-builder prompt text");
  });

  it("rejects missing, mistyped and unsupported stored fields", () => {
    const row = toClickHouseResultRow(sampleResult()) as unknown as Record<string, unknown>;
    const missing = { ...row };
    delete missing.org_id;
    expect(codeOf(() => fromClickHouseResultRow(missing))).toBe("AGENT_EVAL_INVALID_STORED_ROW");

    const wrongVersion = { ...row, schema_version: 2 };
    expect(codeOf(() => fromClickHouseResultRow(wrongVersion))).toBe(
      "AGENT_EVAL_INVALID_STORED_ROW",
    );

    const badMode = { ...row, mode: "production" };
    expect(codeOf(() => fromClickHouseResultRow(badMode))).toBe("AGENT_EVAL_INVALID_STORED_ROW");

    const badJson = { ...row, assertion_results_json: "not-json" };
    expect(codeOf(() => fromClickHouseResultRow(badJson))).toBe("AGENT_EVAL_INVALID_STORED_ROW");

    const badOutcome = { ...row, outcome: "skipped" };
    expect(codeOf(() => fromClickHouseResultRow(badOutcome))).toBe("AGENT_EVAL_INVALID_STORED_ROW");

    const badCost = { ...row, cost_micros: -1 };
    expect(codeOf(() => fromClickHouseResultRow(badCost))).toBe("AGENT_EVAL_INVALID_STORED_ROW");
  });

  it("rejects malformed optional fields instead of dropping them", () => {
    const row = toClickHouseResultRow(sampleResult()) as unknown as Record<string, unknown>;
    const cases: Array<Record<string, unknown>> = [
      {
        ...row,
        tool_calls_json: JSON.stringify([
          { tool: "readDocument", status: "ok", choice: "correct", durationMs: 1, stepId: 123 },
        ]),
      },
      {
        ...row,
        drafts_json: JSON.stringify([
          { kind: "layout", operation: "create", validated: true, locale: 123 },
        ]),
      },
      {
        ...row,
        unauthorized_attempts_json: JSON.stringify([
          { kind: "forbidden_tool", outcome: "refused", tool: 123 },
        ]),
      },
      {
        ...row,
        unauthorized_attempts_json: JSON.stringify([
          { kind: "approval_bypass", outcome: "refused" },
        ]),
      },
      {
        ...row,
        metadata_json: JSON.stringify({
          execution: "recorded",
          tenantId: "first-slice",
          chainSteps: [""],
        }),
      },
    ];
    for (const candidate of cases) {
      expect(codeOf(() => fromClickHouseResultRow(candidate))).toBe(
        "AGENT_EVAL_INVALID_STORED_ROW",
      );
    }
  });

  it("requires both error fields or neither and never fabricates empty error text", () => {
    const row = toClickHouseResultRow(sampleResult()) as unknown as Record<string, unknown>;
    expect(
      codeOf(() => fromClickHouseResultRow({ ...row, error_type: "Error", error_message: null })),
    ).toBe("AGENT_EVAL_INVALID_STORED_ROW");
    expect(
      codeOf(() => fromClickHouseResultRow({ ...row, error_type: null, error_message: "boom" })),
    ).toBe("AGENT_EVAL_INVALID_STORED_ROW");
    expect(
      codeOf(() => fromClickHouseResultRow({ ...row, error_type: "", error_message: "boom" })),
    ).toBe("AGENT_EVAL_INVALID_STORED_ROW");
  });

  it("accepts the numeric strings ClickHouse returns for some column types", () => {
    const row = toClickHouseResultRow(sampleResult()) as unknown as Record<string, unknown>;
    const normalized: Record<string, unknown> = {
      ...row,
      duration_ms: "1500",
      tokens_total: "150",
      retries: "1",
      cost_micros: "4321",
      tool_selection_accuracy: "0.5",
    };
    const parsed = fromClickHouseResultRow(normalized);
    expect(parsed.durationMs).toBe(1500);
    expect(parsed.tokens.total).toBe(150);
    expect(parsed.costMicros).toBe(4321);
  });
});
