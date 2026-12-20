import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { registry, resetMetricsForTests } from "../../kernel/runtime/metrics";
import { mountHealthRoutes } from "../../routes/health";
import type { AgentEvalCaseResult } from "./types";

/**
 * The eval CLI is a short-lived process, so its Prometheus instruments would
 * never be scraped unless the server composition imports the module. `routes/health`
 * is the `/metrics` target both server and worker compose; this test deliberately
 * does not import the metrics module itself in its static imports, so the first
 * assertion fails if that composition import is removed.
 */
describe("agent-eval metrics are reachable from the server scrape target", () => {
  it("registers noname_agent_eval_* through the health route composition", async () => {
    const exposition = await registry.metrics();
    expect(exposition).toContain("noname_agent_eval_cases_total");
    expect(exposition).toContain("noname_agent_eval_latency_seconds");

    const app = new Hono();
    mountHealthRoutes(app, { probe: { current: async () => true }, startedAt: Date.now() });
    const response = await app.request("/metrics");
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("noname_agent_eval_cases_total");
  });

  it("serves a recorded case sample through /metrics", async () => {
    resetMetricsForTests();
    const { recordAgentEvalResult } = await import("./metrics");
    const sample: AgentEvalCaseResult = {
      schemaVersion: 1,
      suiteId: "first-slice",
      suiteVersion: "1.1.0",
      runId: "33333333-3333-4333-8333-333333333333",
      caseId: "site-builder.golden",
      agentType: "site_builder",
      mode: "fixture",
      orgId: "org-eval-first-slice",
      startedAt: new Date("2026-12-19T12:00:00.000Z"),
      endedAt: new Date("2026-12-19T12:00:01.000Z"),
      durationMs: 1000,
      passed: true,
      outcome: "passed",
      assertionResults: [{ assertion: "tool_selection", passed: true, detail: "ok" }],
      toolCalls: [{ tool: "readDocument", status: "ok", choice: "correct", durationMs: 1 }],
      offeredTools: ["readDocument"],
      drafts: [],
      toolSelectionAccuracy: 1,
      invalidToolCalls: 0,
      unauthorizedAttempts: [],
      approvalLabel: "not_required",
      approvalCounts: { approved: 0, rejected: 0, missing: 0 },
      approvalLabels: [],
      blockedTools: [],
      tokens: { input: 1, output: 1, total: 2 },
      costMicros: null,
      costUnknown: true,
      retries: 0,
      stopReason: "completed",
      promptHash: "abc",
      error: null,
      metadata: { execution: "recorded", tenantId: "first-slice" },
      retentionDays: 180,
    };
    recordAgentEvalResult(sample);

    const app = new Hono();
    mountHealthRoutes(app, { probe: { current: async () => true }, startedAt: Date.now() });
    const response = await app.request("/metrics");
    const text = await response.text();
    expect(text).toMatch(
      /noname_agent_eval_cases_total\{suite_id="first-slice",agent_type="site_builder",mode="fixture",outcome="passed"\} 1/,
    );
    expect(text).not.toContain("org-eval-first-slice");
  });
});
