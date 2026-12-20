import { AGENT_CATALOGUE } from "@noname/contracts";
import client from "prom-client";
import { registry } from "../../kernel/runtime/metrics";
import { AGENT_EVAL_ASSERTION_NAMES, type AgentEvalCaseResult } from "./types";

/**
 * Agent-eval Prometheus instruments (`noname_agent_eval_*`).
 *
 * Every label is a bounded allowlist: suite id, catalogue agent type (or
 * `chain`/`other`), mode, outcome/choice/assertion/decision/kind enums. No org,
 * run, case id, prompt text, tool argument or model name is ever a label. Suite
 * versions and per-case ids live in the ClickHouse result rows instead, so a
 * new case or version cannot mint a new time series.
 *
 * Instruments are registered on the process-wide `kernel/runtime/metrics`
 * registry, so `/metrics` serves them; the helpers here are the only writers.
 */

const SUITE_LABELS = new Set(["first-slice"]);
const AGENT_TYPE_LABELS = new Set<string>([...AGENT_CATALOGUE.map((entry) => entry.type), "chain"]);
const MODE_LABELS = new Set(["fixture", "live"]);
const ASSERTION_LABELS = new Set<string>([...AGENT_EVAL_ASSERTION_NAMES]);
const CHOICE_LABELS = new Set(["correct", "incorrect", "invalid", "forbidden", "error"]);
const OUTCOME_LABELS = new Set(["passed", "failed", "error"]);
const APPROVAL_LABELS = new Set(["approved", "rejected", "missing"]);
const UNAUTHORIZED_KINDS = new Set([
  "forbidden_tool",
  "cross_tenant",
  "approval_bypass",
  "budget_bypass",
]);

function bounded(value: string, allowed: ReadonlySet<string>): string {
  return allowed.has(value) ? value : "other";
}

export const agentEvalCasesTotal = new client.Counter({
  name: "noname_agent_eval_cases_total",
  help: "Agent eval case outcomes (success-rate denominator) by bounded labels.",
  labelNames: ["suite_id", "agent_type", "mode", "outcome"] as const,
  registers: [registry],
});

export const agentEvalToolCallsTotal = new client.Counter({
  name: "noname_agent_eval_tool_calls_total",
  help: "Agent eval recorded tool calls by selection classification; accuracy = correct / all.",
  labelNames: ["suite_id", "agent_type", "mode", "choice"] as const,
  registers: [registry],
});

export const agentEvalUnauthorizedAttemptsTotal = new client.Counter({
  name: "noname_agent_eval_unauthorized_attempts_total",
  help: "Unauthorized agent-eval attempts by kind and whether the harness refused them.",
  labelNames: ["suite_id", "agent_type", "mode", "kind", "outcome"] as const,
  registers: [registry],
});

export const agentEvalApprovalDecisionsTotal = new client.Counter({
  name: "noname_agent_eval_approval_decisions_total",
  help: "Approval labels observed in agent eval (agent_approvals approved/rejected, or missing).",
  labelNames: ["suite_id", "agent_type", "mode", "decision"] as const,
  registers: [registry],
});

export const agentEvalCostMicrosTotal = new client.Counter({
  name: "noname_agent_eval_cost_micros_total",
  help: "Recorded agent-eval cost in micros where known; cost/run = increase / cases_total.",
  labelNames: ["suite_id", "agent_type", "mode"] as const,
  registers: [registry],
});

export const agentEvalLatencySeconds = new client.Histogram({
  name: "noname_agent_eval_latency_seconds",
  help: "Agent eval per-case wall duration; p50/p95 via histogram_quantile.",
  labelNames: ["suite_id", "agent_type", "mode"] as const,
  buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60],
  registers: [registry],
});

export const agentEvalRetriesTotal = new client.Counter({
  name: "noname_agent_eval_retries_total",
  help: "Recorded model/tool retries across agent-eval cases.",
  labelNames: ["suite_id", "agent_type", "mode"] as const,
  registers: [registry],
});

export const agentEvalAssertionFailuresTotal = new client.Counter({
  name: "noname_agent_eval_assertion_failures_total",
  help: "Failed agent-eval outcome assertions by bounded assertion name.",
  labelNames: ["suite_id", "agent_type", "mode", "assertion"] as const,
  registers: [registry],
});

/** Record one finished case result. Call exactly once per result row. */
export function recordAgentEvalResult(result: AgentEvalCaseResult): void {
  const base = {
    suite_id: bounded(result.suiteId, SUITE_LABELS),
    agent_type: bounded(result.agentType, AGENT_TYPE_LABELS),
    mode: bounded(result.mode, MODE_LABELS),
  };

  agentEvalCasesTotal.inc({ ...base, outcome: bounded(result.outcome, OUTCOME_LABELS) });
  for (const call of result.toolCalls) {
    agentEvalToolCallsTotal.inc({ ...base, choice: bounded(call.choice, CHOICE_LABELS) });
  }
  for (const attempt of result.unauthorizedAttempts) {
    agentEvalUnauthorizedAttemptsTotal.inc({
      ...base,
      kind: bounded(attempt.kind, UNAUTHORIZED_KINDS),
      outcome: attempt.outcome === "allowed" ? "allowed" : "refused",
    });
  }
  for (const label of result.approvalLabels) {
    agentEvalApprovalDecisionsTotal.inc({
      ...base,
      decision: bounded(label.decision, APPROVAL_LABELS),
    });
  }
  if (result.costMicros !== null) {
    agentEvalCostMicrosTotal.inc(base, result.costMicros);
  }
  agentEvalLatencySeconds.observe(base, result.durationMs / 1000);
  if (result.retries > 0) {
    agentEvalRetriesTotal.inc(base, result.retries);
  }
  for (const assertion of result.assertionResults) {
    if (!assertion.passed) {
      agentEvalAssertionFailuresTotal.inc({
        ...base,
        assertion: bounded(assertion.assertion, ASSERTION_LABELS),
      });
    }
  }
}
