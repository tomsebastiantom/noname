import { AGENT_CATALOGUE } from "@noname/contracts";
import { describe, expect, it, vi } from "vitest";

// `create` enqueues; the queue is Redis-backed and irrelevant to the policy decision under test.
vi.mock("./queue", () => ({ enqueueAgentTask: vi.fn(async () => {}) }));

import { type LlmRunSelection, llmError } from "../llm";
import type { AgentTaskStorage } from "./ports";
import { createAgentService } from "./service";
import { DEFAULT_ACTIONS_PER_RUN, exceedsActionCeiling, resolveAgentPolicy } from "./spend";
import { resolveRunStartPolicy } from "./worker";

/**
 * The agent policy that remains in `agent` (F4 D5): only the per-run action ceiling. Token/rate/
 * concurrency/model limits moved to the `llm` domain; the old tenant-settings limit authority was
 * deleted. The service tests pin the pre-enqueue rate signal + llm admission refusal, and that the
 * resolved selection is pinned on the task and fed into the run-tree envelope.
 */

function selection(overrides: Partial<LlmRunSelection> = {}): LlmRunSelection {
  return {
    orgId: "org-1",
    userId: "user-1",
    agentType: "analyst",
    channel: "worker",
    model: { providerId: "11111111-1111-4111-8111-111111111111", modelId: "model-1" },
    modelSource: "org",
    funding: "platform",
    path: "platform",
    explicitCredentialId: null,
    defaultCredentialId: "22222222-2222-4222-8222-222222222222",
    credentials: [],
    limits: {
      org: { monthlyTokens: 1000, runTokens: 500, ratePerMinute: 6, concurrency: 2 },
      user: { monthlyTokens: 800, runTokens: 700, ratePerMinute: 4, concurrency: 2 },
      credential: { monthlyTokens: 600, runTokens: 900, ratePerMinute: 3, concurrency: 1 },
    },
    orgLimits: { monthlyTokens: 1200, runTokens: 600, ratePerMinute: 8, concurrency: 4 },
    userLimits: { monthlyTokens: 900, runTokens: 750, ratePerMinute: 5, concurrency: 3 },
    credentialLimits: { monthlyTokens: 700, runTokens: 850, ratePerMinute: 7, concurrency: 2 },
    usage: { org: 0, user: 0, credential: 0 },
    policy: {} as never,
    override: {} as never,
    alert: { notify: false, percentUsed: null, thresholdPercent: null },
    ...overrides,
  };
}

describe("resolveAgentPolicy (actionsPerRun only)", () => {
  it("prefers a per-agent override over the shipped default", () => {
    const resolved = resolveAgentPolicy({
      agentType: "ops",
      stored: { ops: { actionsPerRun: 4 } },
    });
    expect(resolved).toEqual({ actionsPerRun: 4 });
    expect(resolveAgentPolicy({ agentType: "ops", stored: null })).toEqual({
      actionsPerRun: DEFAULT_ACTIONS_PER_RUN,
    });
    // Old limit fields in a stored dev document are ignored, not enforced as a second authority.
    expect(
      resolveAgentPolicy({
        agentType: "analyst",
        stored: { analyst: { actionsPerRun: 6 } },
      }),
    ).toEqual({ actionsPerRun: 6 });
  });

  it("does not let one type's entry affect another", () => {
    const stored = { analyst: { actionsPerRun: 1 } };
    for (const entry of AGENT_CATALOGUE) {
      const resolved = resolveAgentPolicy({ agentType: entry.type, stored });
      expect(resolved.actionsPerRun).toBe(entry.type === "analyst" ? 1 : DEFAULT_ACTIONS_PER_RUN);
    }
  });
});

describe("the action ceiling", () => {
  it("stops at the ceiling, not past it", () => {
    const policy = { actionsPerRun: 3 };
    expect(exceedsActionCeiling(2, policy)).toBe(false);
    expect(exceedsActionCeiling(3, policy)).toBe(true);
    expect(exceedsActionCeiling(4, policy)).toBe(true);
  });
});

describe("enforcement point 1: create (pre-enqueue)", () => {
  function storageSpy(overrides: Record<string, unknown> = {}) {
    return {
      create: vi.fn(async () => ({})),
      ...overrides,
    } as unknown as AgentTaskStorage & Record<string, ReturnType<typeof vi.fn>>;
  }

  function policyDeps(overrides: Record<string, unknown> = {}) {
    return {
      policyForAgentType: async () => ({ actionsPerRun: DEFAULT_ACTIONS_PER_RUN }),
      agentTypeOf: async () => "analyst",
      runtime: { checkRate: vi.fn(async () => ({ ok: true as const })) },
      ...overrides,
    } as never;
  }

  function runDeps(overrides: Record<string, unknown> = {}) {
    return {
      agentTypeOf: async () => "analyst",
      llm: { assertRunAdmission: vi.fn(async () => selection()) },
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
    const service = createAgentService(storage, {
      policyDeps: policyDeps({ runtime: { checkRate } }),
      runDeps: runDeps(),
    });
    await expect(
      service.create("org-1", {
        type: "orchestrate",
        prompt: "a",
        registeredAgentId: "a-1",
        starterUserId: "user-1",
      }),
    ).rejects.toMatchObject({
      code: "AGENT_RATE_LIMITED",
      httpStatus: 429,
      details: { agentType: "analyst", retryAfterMs: 2_500 },
    });
    // The admission check is read-only: the worker's acquire is the one consumption. Its limits
    // come from the llm selection (org/user/credential tiers) and it names the acting user + key.
    expect(checkRate).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: "org-1",
        agentType: "analyst",
        channel: "worker",
        userId: "user-1",
        credentialId: "22222222-2222-4222-8222-222222222222",
        limits: {
          // org/user/credential tiers are the un-narrowed shared tiers; only scope is narrowed.
          org: { ratePerMinute: 8, concurrency: 4 },
          scope: { ratePerMinute: 6, concurrency: 2 },
          user: { ratePerMinute: 5, concurrency: 3 },
          credential: { ratePerMinute: 7, concurrency: 2 },
        },
      }),
    );
    expect(storage.create).not.toHaveBeenCalled();
  });

  it("refuses a run the llm admission rejects and creates no row or queue item", async () => {
    const storage = storageSpy();
    const assertRunAdmission = vi.fn(async () => {
      throw llmError("LLM_MODEL_NOT_ALLOWED", "Model model-x is not in the effective allowlist", {
        model: { providerId: "p", modelId: "model-x" },
      });
    });
    const service = createAgentService(storage, {
      policyDeps: policyDeps(),
      runDeps: runDeps({ llm: { assertRunAdmission } }),
    });
    await expect(
      service.create("org-1", {
        type: "orchestrate",
        prompt: "a",
        registeredAgentId: "a-1",
        requestedModel: { providerId: "p", modelId: "model-x" },
        starterUserId: "user-1",
      }),
    ).rejects.toMatchObject({ code: "LLM_MODEL_NOT_ALLOWED", httpStatus: 400 });
    expect(assertRunAdmission).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: "org-1",
        userId: "user-1",
        agentType: "analyst",
        channel: "worker",
        model: { providerId: "p", modelId: "model-x" },
      }),
    );
    expect(storage.create).not.toHaveBeenCalled();
  });

  it("creates a non-LLM analyze_analytics task without LLM admission, selection or pre-enqueue limiter", async () => {
    const storage = storageSpy();
    const assertRunAdmission = vi.fn(async () => {
      throw llmError("LLM_NO_DEFAULT_MODEL", "No default model is configured");
    });
    const checkRate = vi.fn(async () => ({
      ok: false as const,
      reason: "unavailable" as const,
      retryAfterMs: 1,
    }));
    const service = createAgentService(storage, {
      policyDeps: policyDeps({ runtime: { checkRate } }),
      runDeps: runDeps({ llm: { assertRunAdmission } }),
    });
    await service.create("org-1", {
      type: "analyze_analytics",
      prompt: "events last week",
      starterUserId: "user-1",
    });
    expect(assertRunAdmission).not.toHaveBeenCalled();
    expect(checkRate).not.toHaveBeenCalled();
    expect(storage.create).toHaveBeenCalledTimes(1);
    const created = storage.create.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(created).toMatchObject({
      model: null,
      providerId: null,
      credentialId: null,
      funding: null,
    });
  });

  it("pins the resolved selection on the task row/input and feeds the run-token ceiling into the envelope", async () => {
    const storage = storageSpy();
    const runTree = { create: vi.fn(async () => ({})) };
    const checkRate = vi.fn(async () => ({ ok: true as const }));
    const service = createAgentService(storage, {
      policyDeps: policyDeps({ runtime: { checkRate } }),
      runDeps: runDeps({
        runTree,
        runToolsOf: async () => ["readDocument"],
      }),
    });
    await service.create(
      "org-1",
      {
        type: "orchestrate",
        prompt: "a",
        registeredAgentId: "a-1",
        requestedModel: selection().model,
        starterUserId: "user-1",
      },
      { actorType: "human", actorId: "user-1", permissions: [], verticalPermissions: [] } as never,
    );
    // The run-tree envelope's token ceiling is min(user.runTokens 700, credential.runTokens 900).
    expect(runTree.create).toHaveBeenCalledWith(
      expect.objectContaining({ tokenLimit: 700, agentType: "analyst" }),
    );
    const created = storage.create.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(created).toMatchObject({
      model: "model-1",
      providerId: "11111111-1111-4111-8111-111111111111",
      credentialId: "22222222-2222-4222-8222-222222222222",
      funding: "platform",
      input: { model: selection().model },
    });
  });
});

describe("enforcement point 2: run start", () => {
  it("resolves the type's action ceiling once and does nothing for an untyped run", async () => {
    const policyForAgentType = vi.fn(async () => ({ actionsPerRun: 5 }));
    const resolved = await resolveRunStartPolicy({
      budget: { policyForAgentType },
      orgId: "org-1",
      agentType: "analyst",
    });
    expect(resolved).toEqual({ actionsPerRun: 5 });
    expect(policyForAgentType).toHaveBeenCalledWith("org-1", "analyst");
    await expect(
      resolveRunStartPolicy({
        budget: { policyForAgentType },
        orgId: "org-1",
        agentType: null,
      }),
    ).resolves.toBeNull();
  });
});
