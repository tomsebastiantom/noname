/**
 * Agent spend ceilings (SRV-EX-09).
 *
 * The decision: a **per-run ceiling** and a **per-org budget** for the calendar month, operator-visible; new runs are refused once the budget is exhausted; crossing the
 * warn threshold fires an audit notice once per period; and what happens to a run already in flight is a **per-org setting** because spending money is the tenant's call,
 * not a platform default.
 *
 * This module is the rule, with no database and no queue: what counts as the period, where the defaults come from, and what state a given spend is in. The guard and the
 * admin surface both read it, so "blocked" cannot mean one thing in the API and another in the console.
 */

import { ValidationError } from "../../kernel/errors/domain-error";

/** The defaults from the decision, which were provisional until measured; these are the values the commit recorded. */
export const DEFAULT_RUN_TOKEN_CEILING = 150_000;
export const DEFAULT_ORG_TOKEN_BUDGET = 5_000_000;
export const DEFAULT_WARN_AT_PERCENT = 80;

/** Whether an in-flight run may keep spending once the org budget is gone. The safe value is the default. */
export type InflightOnExhaustion = "stop" | "finish";

export interface AgentBudgetPolicy {
  /** Tokens allowed for one run. */
  runCeiling: number;
  /** Tokens allowed per org per period. */
  monthlyBudget: number;
  /** Percentage of the budget at which an operator is warned (1–100). */
  warnAtPercent: number;
  /** What to do with a run that is already going when the budget runs out. */
  inflightOnExhaustion: InflightOnExhaustion;
}

export type BudgetState = "ok" | "warned" | "blocked" | "stopped";

/**
 * Where a period starts: the first instant of the calendar month, UTC.
 *
 * The reporting surfaces already use calendar months, and a rolling window would make "this month's spend" disagree with the invoice.
 */
export function periodStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0, 0));
}

function positiveInt(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === "") return fallback;
  const parsed = Number(value);
  // Failing fast on nonsense is the point: a typo that became 0 would block every run, and one that became NaN would block nothing.
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new ValidationError(
      "AGENT_BUDGET",
      `agent budget settings must be positive integers (got "${value}")`,
    );
  }
  return parsed;
}

function percent(value: string | undefined, fallback: number): number {
  const parsed = positiveInt(value, fallback);
  if (parsed > 100)
    throw new ValidationError(
      "AGENT_BUDGET",
      `warn threshold must be a percentage (got "${value}")`,
    );
  return parsed;
}

/** The platform defaults, from the environment — used only when a tenant has no policy of its own. */
export function defaultBudgetPolicy(env: NodeJS.ProcessEnv = process.env): AgentBudgetPolicy {
  return {
    runCeiling: positiveInt(env.AGENT_RUN_TOKEN_CEILING, DEFAULT_RUN_TOKEN_CEILING),
    monthlyBudget: positiveInt(env.AGENT_ORG_TOKEN_BUDGET, DEFAULT_ORG_TOKEN_BUDGET),
    warnAtPercent: percent(env.AGENT_BUDGET_WARN_PERCENT, DEFAULT_WARN_AT_PERCENT),
    inflightOnExhaustion: env.AGENT_INFLIGHT_ON_EXHAUSTION === "finish" ? "finish" : "stop",
  };
}

/** A tenant's stored policy wins field by field, so a blank field falls back rather than disabling the ceiling. */
export function resolveBudgetPolicy(
  stored: Partial<AgentBudgetPolicy> | null | undefined,
  defaults: AgentBudgetPolicy = defaultBudgetPolicy(),
): AgentBudgetPolicy {
  return {
    runCeiling: stored?.runCeiling ?? defaults.runCeiling,
    monthlyBudget: stored?.monthlyBudget ?? defaults.monthlyBudget,
    warnAtPercent: stored?.warnAtPercent ?? defaults.warnAtPercent,
    inflightOnExhaustion: stored?.inflightOnExhaustion ?? defaults.inflightOnExhaustion,
  };
}

/** Refuse a new run, or warn, based on what the org has already spent this period. */
export function budgetStateFor(spend: number, policy: AgentBudgetPolicy): BudgetState {
  if (spend >= policy.monthlyBudget) return "blocked";
  if (spend >= (policy.monthlyBudget * policy.warnAtPercent) / 100) return "warned";
  return "ok";
}

/** Whether one run has spent past its own ceiling. */
export function exceedsRunCeiling(tokens: number, policy: AgentBudgetPolicy): boolean {
  return tokens > policy.runCeiling;
}

/**
 * What an in-flight run should do once the org budget is exhausted.
 *
 * `finish` is the tenant's explicit choice to keep spending; the audit row records the policy that allowed it, which is why the state is reported rather than hidden.
 */
export function inflightDecisionAtExhaustion(policy: AgentBudgetPolicy): "stop" | "finish" {
  return policy.inflightOnExhaustion;
}

/**
 * The step-boundary decision: keep going, or stop because the budget is gone.
 *
 * Called after each model step with what that step cost. `finish` is the tenant's explicit choice to keep spending, and the caller records that the policy allowed it —
 * which is why the decision returns the policy rather than hiding it.
 */
export function stepDecision(input: { spend: number; policy: AgentBudgetPolicy }): {
  action: "continue" | "stop";
  reason: "within_budget" | "budget_exhausted" | "policy_allows_finish";
} {
  if (input.spend < input.policy.monthlyBudget)
    return { action: "continue", reason: "within_budget" };
  if (input.policy.inflightOnExhaustion === "finish") {
    return { action: "continue", reason: "policy_allows_finish" };
  }
  return { action: "stop", reason: "budget_exhausted" };
}
