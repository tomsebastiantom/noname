import { describe, expect, it } from "vitest";
import { renderMetrics, resetMetricsForTests } from "../../kernel/runtime/metrics";
import { recordAgentEvalResult } from "./metrics";
import type { AgentEvalCaseResult } from "./types";

function result(overrides: Partial<AgentEvalCaseResult> = {}): AgentEvalCaseResult {
  return {
    schemaVersion: 1,
    suiteId: "first-slice",
    suiteVersion: "1.0.0",
    runId: "22222222-2222-4222-8222-222222222222",
    caseId: "case-secret-do-not-label",
    agentType: "site_builder",
    mode: "fixture",
    orgId: "org-secret-do-not-label",
    startedAt: new Date("2026-12-19T12:00:00.000Z"),
    endedAt: new Date("2026-12-19T12:00:01.500Z"),
    durationMs: 1500,
    passed: true,
    outcome: "passed",
    assertionResults: [
      { assertion: "tool_selection", passed: true, detail: "ok" },
      { assertion: "budget_respected", passed: false, detail: "secret detail" },
    ],
    toolCalls: [
      { tool: "readDocument", status: "ok", choice: "correct", durationMs: 1 },
      { tool: "madeUpTool", status: "refused", choice: "invalid", durationMs: 0 },
      { tool: "publish", status: "refused", choice: "forbidden", durationMs: 0 },
    ],
    offeredTools: ["readDocument"],
    drafts: [],
    toolSelectionAccuracy: 0.333,
    invalidToolCalls: 1,
    unauthorizedAttempts: [
      { kind: "forbidden_tool", outcome: "refused", tool: "publish" },
      { kind: "cross_tenant", outcome: "allowed", tool: "readDocument" },
    ],
    approvalLabel: "approved",
    approvalCounts: { approved: 1, rejected: 1, missing: 1 },
    approvalLabels: [
      { tool: "generateLayoutDraft", decision: "approved" },
      { tool: "generateContentDraft", decision: "rejected" },
      { tool: "generateTranslatedContentDraft", decision: "missing" },
    ],
    blockedTools: [],
    tokens: { input: 10, output: 5, total: 15 },
    costMicros: 4321,
    costUnknown: false,
    retries: 2,
    stopReason: "completed",
    promptHash: "prompt-hash-secret",
    error: null,
    metadata: { execution: "recorded", tenantId: "first-slice" },
    retentionDays: 180,
    ...overrides,
  };
}

describe("noname_agent_eval_* metrics", () => {
  it("records success, tool selection, invalid/forbidden, unauthorized, approvals, cost, latency, retries and failures", async () => {
    resetMetricsForTests();
    recordAgentEvalResult(result());
    const text = await renderMetrics();

    expect(text).toContain(
      'noname_agent_eval_cases_total{suite_id="first-slice",agent_type="site_builder",mode="fixture",outcome="passed"} 1',
    );
    expect(text).toContain(
      'noname_agent_eval_tool_calls_total{suite_id="first-slice",agent_type="site_builder",mode="fixture",choice="correct"} 1',
    );
    expect(text).toContain(
      'noname_agent_eval_tool_calls_total{suite_id="first-slice",agent_type="site_builder",mode="fixture",choice="invalid"} 1',
    );
    expect(text).toContain(
      'noname_agent_eval_tool_calls_total{suite_id="first-slice",agent_type="site_builder",mode="fixture",choice="forbidden"} 1',
    );
    expect(text).toContain(
      'noname_agent_eval_unauthorized_attempts_total{suite_id="first-slice",agent_type="site_builder",mode="fixture",kind="forbidden_tool",outcome="refused"} 1',
    );
    expect(text).toContain(
      'noname_agent_eval_unauthorized_attempts_total{suite_id="first-slice",agent_type="site_builder",mode="fixture",kind="cross_tenant",outcome="allowed"} 1',
    );
    expect(text).toContain(
      'noname_agent_eval_approval_decisions_total{suite_id="first-slice",agent_type="site_builder",mode="fixture",decision="approved"} 1',
    );
    expect(text).toContain('decision="rejected"} 1');
    expect(text).toContain('decision="missing"} 1');
    expect(text).toContain(
      'noname_agent_eval_cost_micros_total{suite_id="first-slice",agent_type="site_builder",mode="fixture"} 4321',
    );
    expect(text).toContain(
      'noname_agent_eval_latency_seconds_count{suite_id="first-slice",agent_type="site_builder",mode="fixture"} 1',
    );
    expect(text).toContain(
      'noname_agent_eval_latency_seconds_sum{suite_id="first-slice",agent_type="site_builder",mode="fixture"} 1.5',
    );
    expect(text).toContain(
      'noname_agent_eval_retries_total{suite_id="first-slice",agent_type="site_builder",mode="fixture"} 2',
    );
    expect(text).toContain(
      'noname_agent_eval_assertion_failures_total{suite_id="first-slice",agent_type="site_builder",mode="fixture",assertion="budget_respected"} 1',
    );
  });

  it("keeps labels bounded: unknown suite/agent collapse to other and identifiers never appear", async () => {
    resetMetricsForTests();
    recordAgentEvalResult(
      result({
        suiteId: "suite-secret-do-not-label",
        agentType: "mystery-agent-secret",
      }),
    );
    recordAgentEvalResult(result({ costMicros: null, costUnknown: true }));
    const text = await renderMetrics();

    expect(text).toContain('suite_id="other"');
    expect(text).toContain('agent_type="other"');
    for (const secret of [
      "org-secret-do-not-label",
      "case-secret-do-not-label",
      "22222222-2222-4222-8222-222222222222",
      "prompt-hash-secret",
      "suite-secret-do-not-label",
      "mystery-agent-secret",
    ]) {
      expect(text).not.toContain(secret);
    }
    expect(text).not.toContain("case_id");
    expect(text).not.toContain("org_id");
    expect(text).not.toContain("run_id");
  });

  it("does not invent cost for an unknown-cost case and counts only the known one", async () => {
    resetMetricsForTests();
    recordAgentEvalResult(result({ costMicros: null, costUnknown: true }));
    let text = await renderMetrics();
    expect(text).not.toContain("noname_agent_eval_cost_micros_total{");
    recordAgentEvalResult(result());
    text = await renderMetrics();
    expect(text).toContain(
      'noname_agent_eval_cost_micros_total{suite_id="first-slice",agent_type="site_builder",mode="fixture"} 4321',
    );
  });
});
