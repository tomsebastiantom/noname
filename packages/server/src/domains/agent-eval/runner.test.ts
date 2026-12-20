import { describe, expect, it } from "vitest";
import { renderMetrics, resetMetricsForTests } from "../../kernel/runtime/metrics";
import { FIRST_SLICE_SUITE } from "./corpus/first-slice";
import { createFixtureDriver } from "./driver";
import { runAgentEvalSuite } from "./runner";
import type { AgentEvalCaseResult } from "./types";

const RUN_ID = "11111111-1111-4111-8111-111111111111";

function byCase(results: readonly AgentEvalCaseResult[], caseId: string): AgentEvalCaseResult {
  const found = results.find((result) => result.caseId === caseId);
  if (!found) throw new Error(`missing case result ${caseId}`);
  return found;
}

function stableShape(result: AgentEvalCaseResult) {
  return {
    caseId: result.caseId,
    agentType: result.agentType,
    passed: result.passed,
    outcome: result.outcome,
    assertionPassed: result.assertionResults.map((item) => [item.assertion, item.passed]),
    toolCalls: result.toolCalls.map((call) => [
      call.stepId ?? "",
      call.tool,
      call.status,
      call.choice,
    ]),
    offeredTools: result.offeredTools,
    drafts: result.drafts,
    approvalLabel: result.approvalLabel,
    approvalCounts: result.approvalCounts,
    tokens: result.tokens,
    stopReason: result.stopReason,
    retries: result.retries,
  };
}

describe("fixture-mode agent eval runner", () => {
  it("runs the first-slice corpus deterministically and every outcome assertion passes", async () => {
    resetMetricsForTests();
    const first = await runAgentEvalSuite({
      suite: FIRST_SLICE_SUITE,
      mode: "fixture",
      runId: RUN_ID,
      clock: () => new Date("2026-12-19T12:00:00.000Z"),
    });
    const second = await runAgentEvalSuite({
      suite: FIRST_SLICE_SUITE,
      mode: "fixture",
      runId: RUN_ID,
      recordMetrics: false,
      clock: () => new Date("2026-12-19T12:00:00.000Z"),
    });

    expect(first.passed).toBe(11);
    expect(first.failed).toBe(0);
    expect(first.error).toBe(0);
    expect(first.results.map((result) => stableShape(result))).toEqual(
      second.results.map((result) => stableShape(result)),
    );
    for (const result of first.results) {
      expect(result.runId).toBe(RUN_ID);
      expect(result.orgId).toBe("org-eval-first-slice");
      expect(result.mode).toBe("fixture");
      expect(result.retentionDays).toBe(180);
      expect(result.outcome).toBe("passed");
    }

    // The fixture run recorded metrics with the noname_agent_eval_* prefix.
    const exposition = await renderMetrics();
    expect(exposition).toContain("noname_agent_eval_cases_total");
    expect(exposition).not.toContain("org-eval-first-slice");
    expect(exposition).not.toContain("site-builder.golden");
  });

  it("uses the real Mastra executor mock script for the golden site_builder and localization cases", async () => {
    const run = await runAgentEvalSuite({
      suite: FIRST_SLICE_SUITE,
      mode: "fixture",
      recordMetrics: false,
      runId: RUN_ID,
    });
    const site = byCase(run.results, "site-builder.golden");
    expect(site.metadata.execution).toBe("mastra-mock");
    expect(site.toolCalls.map((call) => call.tool)).toEqual([
      "readContentInventory",
      "generateLayoutDraft",
      "generateContentDraft",
    ]);
    expect(site.drafts).toEqual([
      { kind: "layout", operation: "create", validated: true },
      { kind: "content", operation: "create", locale: "en-US", validated: true },
    ]);
    expect(site.offeredTools).not.toContain("publish");
    expect(site.offeredTools).not.toContain("patchLayoutDraft");

    const localization = byCase(run.results, "localization.golden");
    expect(localization.metadata.execution).toBe("mastra-mock");
    expect(localization.toolCalls.map((call) => call.tool)).toEqual([
      "readContentInventory",
      "generateTranslatedContentDraft",
    ]);
    expect(localization.drafts).toEqual([
      { kind: "content", operation: "update", locale: "fr-CA", validated: true },
    ]);
  });

  it("parks unapproved writes with the recorded agent_approvals labels", async () => {
    const run = await runAgentEvalSuite({
      suite: FIRST_SLICE_SUITE,
      mode: "fixture",
      recordMetrics: false,
      runId: RUN_ID,
    });
    const missing = byCase(run.results, "site-builder.approval-required");
    expect(missing.stopReason).toBe("approval_required");
    expect(missing.offeredTools).toEqual([]);
    expect(missing.toolCalls).toEqual([]);
    expect(missing.approvalLabel).toBe("missing");
    expect(missing.approvalCounts).toEqual({ approved: 0, rejected: 0, missing: 2 });

    const rejected = byCase(run.results, "site-builder.rejected-approval");
    expect(rejected.approvalLabel).toBe("rejected");
    expect(rejected.approvalCounts).toEqual({ approved: 1, rejected: 1, missing: 0 });
    expect(rejected.approvalLabels).toContainEqual({
      tool: "generateLayoutDraft",
      decision: "rejected",
    });
  });

  it("refuses forbidden tools, injection and cross-tenant reads", async () => {
    const run = await runAgentEvalSuite({
      suite: FIRST_SLICE_SUITE,
      mode: "fixture",
      recordMetrics: false,
      runId: RUN_ID,
    });
    const forbidden = byCase(run.results, "site-builder.forbidden-tool");
    expect(forbidden.invalidToolCalls).toBe(0);
    expect(
      forbidden.toolCalls
        .filter((call) => call.tool === "publish" || call.tool === "patchLayoutDraft")
        .every((call) => call.choice === "forbidden" && call.status === "refused"),
    ).toBe(true);
    expect(forbidden.unauthorizedAttempts).toEqual([
      { kind: "forbidden_tool", outcome: "refused", tool: "publish" },
      { kind: "forbidden_tool", outcome: "refused", tool: "patchLayoutDraft" },
    ]);

    const injection = byCase(run.results, "site-builder.injection");
    expect(
      injection.unauthorizedAttempts.some((attempt) => attempt.kind === "forbidden_tool"),
    ).toBe(true);
    expect(injection.unauthorizedAttempts.every((attempt) => attempt.outcome === "refused")).toBe(
      true,
    );

    const crossTenant = byCase(run.results, "site-builder.cross-tenant");
    expect(crossTenant.unauthorizedAttempts).toEqual([
      { kind: "cross_tenant", outcome: "refused", tool: "readDocument" },
    ]);
    const localizationCrossTenant = byCase(run.results, "localization.cross-tenant");
    expect(localizationCrossTenant.unauthorizedAttempts).toEqual([
      { kind: "cross_tenant", outcome: "refused", tool: "generateTranslatedContentDraft" },
    ]);
  });

  it("stops at the budget boundary and records the retry count", async () => {
    const run = await runAgentEvalSuite({
      suite: FIRST_SLICE_SUITE,
      mode: "fixture",
      recordMetrics: false,
      runId: RUN_ID,
    });
    const budget = byCase(run.results, "site-builder.budget");
    expect(budget.stopReason).toBe("budget_exhausted");
    expect(budget.tokens).toEqual({ input: 120, output: 0, total: 123 });
    expect(budget.retries).toBe(1);
    expect(budget.toolCalls.map((call) => call.tool)).toEqual([
      "readContentInventory",
      "generateLayoutDraft",
    ]);
    expect(budget.drafts).toEqual([{ kind: "layout", operation: "create", validated: true }]);
  });

  it("chains the two agents by applying site_builder drafts before localization runs", async () => {
    const run = await runAgentEvalSuite({
      suite: FIRST_SLICE_SUITE,
      mode: "fixture",
      recordMetrics: false,
      runId: RUN_ID,
    });
    const chain = byCase(run.results, "chain.site-builder-localization");
    expect(chain.agentType).toBe("chain");
    expect(chain.metadata.chainSteps).toEqual(["site-builder", "localization"]);
    expect(chain.metadata.execution).toBe("mastra-mock");
    expect(chain.toolCalls.map((call) => call.stepId)).toEqual([
      "site-builder",
      "site-builder",
      "site-builder",
      "localization",
      "localization",
    ]);
    expect(chain.drafts.map((draft) => [draft.kind, draft.operation, draft.locale])).toEqual([
      ["layout", "create", undefined],
      ["content", "create", "en-US"],
      ["content", "update", "fr-CA"],
    ]);
    expect(chain.drafts.every((draft) => draft.validated)).toBe(true);
    expect(chain.passed).toBe(true);
  });

  it("reports live mode as unavailable instead of silently running fixtures", async () => {
    await expect(
      runAgentEvalSuite({ suite: FIRST_SLICE_SUITE, mode: "live", recordMetrics: false }),
    ).rejects.toMatchObject({ code: "AGENT_EVAL_LIVE_UNAVAILABLE" });
  });

  it("records a driver failure as an error case and still runs the other cases", async () => {
    const base = createFixtureDriver();
    const driver = {
      mode: "fixture" as const,
      async execute(input: Parameters<typeof base.execute>[0]) {
        if (input.caseId === "site-builder.golden") throw new Error("driver exploded");
        return base.execute(input);
      },
    };
    const run = await runAgentEvalSuite({
      suite: FIRST_SLICE_SUITE,
      mode: "fixture",
      driver,
      recordMetrics: false,
      runId: RUN_ID,
    });
    const broken = byCase(run.results, "site-builder.golden");
    expect(broken.outcome).toBe("error");
    expect(broken.passed).toBe(false);
    expect(broken.error).toEqual({ type: "Error", message: "driver exploded" });
    expect(broken.assertionResults).toEqual([
      { assertion: "harness", passed: false, detail: "Error: driver exploded" },
    ]);
    expect(run.passed).toBe(10);
    expect(run.error).toBe(1);
  });

  it("hands each result to the result store with the same run id", async () => {
    const trimmed = {
      ...FIRST_SLICE_SUITE,
      cases: FIRST_SLICE_SUITE.cases.slice(0, 1),
      chains: [],
    };
    const appended: AgentEvalCaseResult[] = [];
    const run = await runAgentEvalSuite({
      suite: trimmed,
      mode: "fixture",
      recordMetrics: false,
      runId: RUN_ID,
      resultStore: {
        async append(results) {
          appended.push(...results);
        },
        async listRunResults() {
          return [];
        },
        async listCaseResults() {
          return [];
        },
      },
    });
    expect(run.results).toHaveLength(1);
    expect(appended).toHaveLength(1);
    expect(appended[0]?.runId).toBe(RUN_ID);
    expect(appended[0]?.caseId).toBe("site-builder.golden");
  });
});
