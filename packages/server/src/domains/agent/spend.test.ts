import { describe, expect, it } from "vitest";
import {
  budgetStateFor,
  DEFAULT_ORG_TOKEN_BUDGET,
  DEFAULT_RUN_TOKEN_CEILING,
  DEFAULT_WARN_AT_PERCENT,
  defaultBudgetPolicy,
  exceedsRunCeiling,
  inflightDecisionAtExhaustion,
  periodStart,
  resolveBudgetPolicy,
  stepDecision,
} from "./spend";

/**
 * SRV-EX-09's rule, with no database: the period, the policy fallbacks, the warn/block thresholds, and the in-flight decision. The guard and the admin surface both
 * read these, so the console cannot disagree with the API about what "blocked" means.
 */
describe("agent spend ceilings", () => {
  it("starts a period at the first instant of the calendar month, UTC", () => {
    expect(periodStart(new Date("2026-12-15T13:45:00Z")).toISOString()).toBe(
      "2026-12-01T00:00:00.000Z",
    );
    expect(periodStart(new Date("2026-01-01T00:00:00Z")).toISOString()).toBe(
      "2026-01-01T00:00:00.000Z",
    );
  });

  it("uses the recorded defaults when nothing is configured", () => {
    const policy = defaultBudgetPolicy({});

    expect(policy.runCeiling).toBe(DEFAULT_RUN_TOKEN_CEILING);
    expect(policy.monthlyBudget).toBe(DEFAULT_ORG_TOKEN_BUDGET);
    expect(policy.warnAtPercent).toBe(DEFAULT_WARN_AT_PERCENT);
    expect(policy.inflightOnExhaustion).toBe("stop");
  });

  it("fails fast on a typo instead of blocking everything or nothing", () => {
    // A 0 would block every run; NaN would block none. Both are worse than refusing to start.
    expect(() => defaultBudgetPolicy({ AGENT_ORG_TOKEN_BUDGET: "0" })).toThrow(/positive integers/);
    expect(() => defaultBudgetPolicy({ AGENT_RUN_TOKEN_CEILING: "lots" })).toThrow(
      /positive integers/,
    );
    expect(() => defaultBudgetPolicy({ AGENT_BUDGET_WARN_PERCENT: "150" })).toThrow(/percentage/);
  });

  it("lets a tenant policy win field by field, so a blank field falls back", () => {
    const policy = resolveBudgetPolicy(
      { monthlyBudget: 1000, inflightOnExhaustion: "finish" },
      defaultBudgetPolicy({ AGENT_RUN_TOKEN_CEILING: "500" }),
    );

    expect(policy.monthlyBudget).toBe(1000);
    expect(policy.inflightOnExhaustion).toBe("finish");
    // Not supplied by the tenant, so the platform default still applies rather than becoming 0.
    expect(policy.runCeiling).toBe(500);
    expect(policy.warnAtPercent).toBe(DEFAULT_WARN_AT_PERCENT);
  });

  it("warns at the threshold and blocks at the budget", () => {
    const policy = resolveBudgetPolicy({ monthlyBudget: 1000, warnAtPercent: 80 });

    expect(budgetStateFor(0, policy)).toBe("ok");
    expect(budgetStateFor(799, policy)).toBe("ok");
    expect(budgetStateFor(800, policy)).toBe("warned");
    expect(budgetStateFor(999, policy)).toBe("warned");
    expect(budgetStateFor(1000, policy)).toBe("blocked");
    expect(budgetStateFor(5000, policy)).toBe("blocked");
  });

  it("stops a run past its own ceiling, not at it", () => {
    const policy = resolveBudgetPolicy({ runCeiling: 1000 });

    expect(exceedsRunCeiling(999, policy)).toBe(false);
    expect(exceedsRunCeiling(1000, policy)).toBe(false);
    expect(exceedsRunCeiling(1001, policy)).toBe(true);
  });

  it("reports the tenant's choice for work already in flight", () => {
    expect(
      inflightDecisionAtExhaustion(resolveBudgetPolicy({ inflightOnExhaustion: "finish" })),
    ).toBe("finish");
    expect(inflightDecisionAtExhaustion(resolveBudgetPolicy({}))).toBe("stop");
  });

  it("stops a run at a step boundary when the budget is gone and the policy says stop", () => {
    const policy = resolveBudgetPolicy({ monthlyBudget: 1000, inflightOnExhaustion: "stop" });

    expect(stepDecision({ spend: 999, policy })).toEqual({
      action: "continue",
      reason: "within_budget",
    });
    expect(stepDecision({ spend: 1000, policy })).toEqual({
      action: "stop",
      reason: "budget_exhausted",
    });
  });

  it("lets the run finish when the tenant chose finish, and reports that the policy allowed it", () => {
    const policy = resolveBudgetPolicy({ monthlyBudget: 1000, inflightOnExhaustion: "finish" });

    expect(stepDecision({ spend: 4000, policy })).toEqual({
      action: "continue",
      reason: "policy_allows_finish",
    });
  });
});
