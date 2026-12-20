import { AGENT_CATALOGUE } from "@noname/contracts";
import { describe, expect, it, vi } from "vitest";
import { resolveRuntimeLimits, resolveRuntimePolicy } from "../../kernel/runtime/runtime-policy";

// `create` enqueues; the queue is Redis-backed and irrelevant to the policy decision under test.
vi.mock("./queue", () => ({ enqueueAgentTask: vi.fn(async () => {}) }));

import type { AgentTaskStorage } from "./ports";
import { createAgentService } from "./service";
import {
  budgetStateFor,
  DEFAULT_ACTIONS_PER_RUN,
  DEFAULT_RUNS_PER_MINUTE,
  exceedsActionCeiling,
  resolveAgentPolicies,
  resolveAgentPolicy,
  resolveBudgetPolicy,
} from "./spend";
import { resolveRunStartPolicy } from "./worker";

/**
 * The per-agent policy (F4 D5, §5.4): one shape, one resolver, three enforcement points.
 *
 * Each enforcement point is named, because "the policy is enforced" is exactly the kind of claim that turns out to be
 * true at one of three places. The resolver test pins the merge order (per-agent → tenant → platform); the service test
 * pins the two pre-enqueue refusals; the run-start test pins what is recorded on the run and what refuses it.
 */

const orgPolicy = resolveBudgetPolicy({ runCeiling: 100_000, monthlyBudget: 1_000_000 });

describe("resolveAgentPolicy", () => {
  it("merges per agent → tenant → platform field by field", () => {
    const resolved = resolveAgentPolicy({
      agentType: "analyst",
      stored: { analyst: { runsPerMinute: 2 } },
      orgPolicy,
    });
    // What the type named, it gets.
    expect(resolved.runsPerMinute).toBe(2);
    // What it did not name falls back to the tenant's policy, not to "unlimited".
    expect(resolved.runCeiling).toBe(100_000);
    expect(resolved.monthlyBudget).toBe(1_000_000);
    // The two fields the tenant policy has no counterpart for fall back to the platform defaults.
    expect(resolved.actionsPerRun).toBe(DEFAULT_ACTIONS_PER_RUN);
    expect(resolved.runsPerMinute).toBe(2);
  });

  it("prefers a per-agent ceiling over the tenant's", () => {
    const resolved = resolveAgentPolicy({
      agentType: "ops",
      stored: { ops: { runCeiling: 5_000, monthlyBudget: 50_000, actionsPerRun: 4 } },
      orgPolicy,
    });
    expect(resolved).toEqual({
      runCeiling: 5_000,
      monthlyBudget: 50_000,
      actionsPerRun: 4,
      runsPerMinute: DEFAULT_RUNS_PER_MINUTE,
    });
  });

  it("does not let one type's entry affect another", () => {
    const policies = resolveAgentPolicies({
      stored: { analyst: { monthlyBudget: 1 } },
      orgPolicy,
    });
    expect(policies.analyst?.monthlyBudget).toBe(1);
    for (const entry of AGENT_CATALOGUE) {
      if (entry.type !== "analyst") expect(policies[entry.type]?.monthlyBudget).toBe(1_000_000);
    }
    // Every catalogue type has a resolved policy, so the budget endpoint can publish the whole map.
    expect(Object.keys(policies).sort()).toEqual(AGENT_CATALOGUE.map((e) => e.type).sort());
  });

  it("reports the same rate the shared limiter resolves (org root, channel, enterprise)", () => {
    const agentRuntimePolicy = {
      runsPerMinute: 20,
      channels: { worker: { runsPerMinute: 15 } },
    };
    const resolved = resolveAgentPolicy({
      agentType: "analyst",
      stored: {},
      orgPolicy,
      agentRuntimePolicy,
      channel: "worker",
    });
    const limiter = resolveRuntimePolicy({
      settings: { agentPolicies: {}, agentRuntimePolicy },
      agentType: "analyst",
      channel: "worker",
    });
    expect(resolved.runsPerMinute).toBe(15);
    expect(resolved.runsPerMinute).toBe(limiter.runsPerMinute);

    const withEnterprise = resolveAgentPolicy({
      agentType: "analyst",
      stored: {},
      orgPolicy,
      agentRuntimePolicy,
      enterprise: { runsPerMinute: 30 },
      channel: "worker",
    });
    const enterpriseLimiter = resolveRuntimePolicy({
      settings: { agentPolicies: {}, agentRuntimePolicy },
      agentType: "analyst",
      channel: "worker",
      enterprise: { runsPerMinute: 30 },
    });
    expect(withEnterprise.runsPerMinute).toBe(enterpriseLimiter.runsPerMinute);
    expect(withEnterprise.runsPerMinute).toBe(30);
  });

  it("reports the org-capped rate when a per-agent override raises above the org root", () => {
    const agentRuntimePolicy = { runsPerMinute: 10 };
    const stored = { analyst: { runsPerMinute: 100 } };
    const resolved = resolveAgentPolicy({
      agentType: "analyst",
      stored,
      orgPolicy,
      agentRuntimePolicy,
      channel: "worker",
    });
    const limits = resolveRuntimeLimits({
      settings: { agentPolicies: stored, agentRuntimePolicy },
      agentType: "analyst",
      channel: "worker",
    });
    expect(resolved.runsPerMinute).toBe(10);
    expect(resolved.runsPerMinute).toBe(
      Math.min(limits.org.runsPerMinute, limits.scope.runsPerMinute),
    );
  });
});

describe("the action ceiling", () => {
  it("stops at the ceiling, not past it", () => {
    const policy = { runCeiling: 1, monthlyBudget: 1, actionsPerRun: 3, runsPerMinute: 1 };
    expect(exceedsActionCeiling(2, policy)).toBe(false);
    expect(exceedsActionCeiling(3, policy)).toBe(true);
    expect(exceedsActionCeiling(4, policy)).toBe(true);
  });
});

describe("enforcement point 1: create (pre-enqueue)", () => {
  function storageSpy(overrides: Record<string, unknown> = {}) {
    return {
      sumTokensSince: vi.fn(async () => 0),
      sumTokensSinceForAgentType: vi.fn(async () => 0),
      create: vi.fn(async () => ({})),
      ...overrides,
    } as unknown as AgentTaskStorage & Record<string, ReturnType<typeof vi.fn>>;
  }

  function budgetDeps(overrides: Record<string, unknown> = {}) {
    return {
      policy: async () => orgPolicy,
      warn: async () => undefined,
      policyForAgentType: async () => ({
        runCeiling: 100_000,
        monthlyBudget: 1_000_000,
        actionsPerRun: DEFAULT_ACTIONS_PER_RUN,
        runsPerMinute: 2,
      }),
      agentTypeOf: async () => "analyst",
      runtime: { checkRate: vi.fn(async () => ({ ok: true as const })) },
      ...overrides,
    } as never;
  }

  it("refuses a run the shared runtime limiter denies, with a 429 and the retry-after", async () => {
    const storage = storageSpy();
    const checkRate = vi.fn(async () => ({
      ok: false as const,
      reason: "rate" as const,
      retryAfterMs: 2_500,
    }));
    const service = createAgentService(
      storage,
      budgetDeps({ runtime: { checkRate } }),
      () => new Date(),
    );
    await expect(
      service.create("org-1", { type: "orchestrate", prompt: "a", registeredAgentId: "a-1" }),
    ).rejects.toMatchObject({
      code: "AGENT_RATE_LIMITED",
      httpStatus: 429,
      details: { agentType: "analyst", retryAfterMs: 2_500 },
    });
    // The admission check is read-only: the worker's acquire is the one consumption.
    expect(checkRate).toHaveBeenCalledWith(
      expect.objectContaining({ orgId: "org-1", agentType: "analyst", channel: "worker" }),
    );
    expect(storage.create).not.toHaveBeenCalled();
  });

  it("refuses a run of a type whose own monthly budget is spent, even when the org has room", async () => {
    const storage = storageSpy({ sumTokensSinceForAgentType: vi.fn(async () => 1_000_000) });
    const service = createAgentService(
      storage,
      budgetDeps({
        policyForAgentType: async () => ({
          runCeiling: 100_000,
          monthlyBudget: 1_000_000,
          actionsPerRun: DEFAULT_ACTIONS_PER_RUN,
          runsPerMinute: 10,
        }),
      }),
    );
    await expect(
      service.create("org-1", { type: "orchestrate", prompt: "a", registeredAgentId: "a-1" }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR", details: { field: "budget" } });
    // The budget that was spent is the *type's*, not the org's — the whole point of the per-agent cap.
    expect(storage.sumTokensSinceForAgentType).toHaveBeenCalledWith(
      "org-1",
      expect.any(Date),
      "analyst",
    );
  });

  it("still applies the org policy to an untyped agent", async () => {
    const storage = storageSpy({ sumTokensSince: vi.fn(async () => 1_000_000) });
    const service = createAgentService(storage, budgetDeps({ agentTypeOf: async () => null }));
    await expect(
      service.create("org-1", { type: "orchestrate", prompt: "a", registeredAgentId: "a-1" }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  });
});

describe("enforcement point 2: run start", () => {
  const policy = {
    runCeiling: 100_000,
    monthlyBudget: 10_000,
    actionsPerRun: 5,
    runsPerMinute: 3,
  };

  it("records the judgement on the run and lets it start when the type has room", async () => {
    const update = vi.fn(async () => ({}));
    const result = await resolveRunStartPolicy({
      storage: {
        update,
        sumTokensSinceForAgentType: async () => 0,
      } as never,
      budget: {
        policy: async () => orgPolicy,
        policyForAgentType: async () => policy,
        spendForAgentType: async () => 0,
      },
      orgId: "org-1",
      taskId: "task-1",
      agentType: "analyst",
    });
    expect(result.ok).toBe(true);
    expect(result.policy?.actionsPerRun).toBe(5);
    expect(update).toHaveBeenCalledWith("org-1", "task-1", { usageBudgetState: "ok" });
  });

  it("refuses a run whose type budget was spent while it sat in the queue", async () => {
    const update = vi.fn(async () => ({}));
    const result = await resolveRunStartPolicy({
      storage: {
        update,
        sumTokensSinceForAgentType: async () => 10_000,
      } as never,
      budget: {
        policy: async () => orgPolicy,
        policyForAgentType: async () => policy,
        spendForAgentType: async () => 10_000,
      },
      orgId: "org-1",
      taskId: "task-1",
      agentType: "analyst",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain("exhausted");
    expect(update).toHaveBeenCalledWith("org-1", "task-1", { usageBudgetState: "blocked" });
  });

  it("does nothing for an untyped run", async () => {
    const update = vi.fn(async () => ({}));
    const result = await resolveRunStartPolicy({
      storage: { update, sumTokensSinceForAgentType: async () => 0 } as never,
      budget: { policy: async () => orgPolicy },
      orgId: "org-1",
      taskId: "task-1",
      agentType: null,
    });
    expect(result).toEqual({ ok: true, policy: null });
    expect(update).not.toHaveBeenCalled();
  });
});

describe("spend states", () => {
  it("keeps the org-level states the console already reads", () => {
    expect(budgetStateFor(0, orgPolicy)).toBe("ok");
    expect(budgetStateFor(orgPolicy.monthlyBudget, orgPolicy)).toBe("blocked");
  });
});
