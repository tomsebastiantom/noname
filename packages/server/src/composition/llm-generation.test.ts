import { describe, expect, it } from "vitest";
import {
  createLlmDomain,
  type ModelGateway,
  normalizeProviderUsage,
  platformFallbackModels,
} from "../domains/llm";
import {
  byokCredential,
  createMemoryLlmStorage,
  credential,
  memberPolicy,
  model,
  NOW,
  orgPolicy,
  platformPolicy,
  provider,
  ref,
  usageRow,
} from "../domains/llm/testing/fixtures";
import { createLlmGenerationRuntime } from "./llm-generation";
import { createLlmRunAdmission } from "./llm-run-admission";

/**
 * Tool-called generation inherits the agent run's actor (LLM RFC §6.3): `resolveModel` selects under
 * the run's user/agent/channel scope, the returned lifecycle admits the attempt against the same
 * org/user/key caps + run ceiling and records usage attributed to the run/task. A plain HTTP
 * generation call has no actor (org-level selection, null run attribution).
 */

const GPT_A = ref("prov-openai", "gpt-a");
const GPT_B = ref("prov-openai", "gpt-b");
const OPENAI = provider({ id: "prov-openai", name: "OpenAI" });
const MODELS = [model("prov-openai", "gpt-a"), model("prov-openai", "gpt-b")];

function runtime(input: {
  allowPlatformFallback?: boolean;
  userUsageTokens?: number;
  userCap?: number;
  platformDefault?: typeof GPT_A;
}) {
  const storage = createMemoryLlmStorage({
    providers: [OPENAI],
    models: MODELS,
    platformPolicy: platformPolicy({
      defaultModel: input.platformDefault ?? GPT_B,
      limitDefaults: { monthlyTokens: 1000, runTokens: 100 },
      hardCaps: { monthlyTokens: 1000, runTokens: 100 },
    }),
    orgPolicy: orgPolicy({ allowPlatformFallback: input.allowPlatformFallback ?? false }),
    memberPolicy: memberPolicy({
      userId: "user-1",
      limits: { monthlyTokens: input.userCap ?? 50, runTokens: 20 },
    }),
    credentials: [
      credential({ id: "cred-p1", providerId: "prov-openai", limits: {} }),
      byokCredential({
        id: "cred-byok",
        providerId: "prov-openai",
        defaultModel: GPT_A,
        limits: {},
      }),
    ],
    usage:
      input.userUsageTokens !== undefined && input.userUsageTokens > 0
        ? [
            usageRow({
              orgId: "org-1",
              userId: "user-1",
              credentialId: "cred-byok",
              model: "gpt-a",
              funding: "tenant",
              tokensIn: input.userUsageTokens,
              tokensOut: 0,
            }),
          ]
        : [],
  });
  const llm = createLlmDomain({
    storage,
    vault: {
      get: async () => ({ apiKey: "byok-key" }),
      put: async () => {},
      retire: async () => {},
    },
    now: () => NOW,
  });
  const runAdmission = createLlmRunAdmission(llm);
  const gateway: ModelGateway = {
    async generate() {
      throw new Error("the gateway must not be called by these tests");
    },
  };
  const generation = createLlmGenerationRuntime({ llm, runAdmission, gateway });
  return { llm, generation };
}

const ACTOR = {
  userId: "user-1",
  agentType: "site_builder",
  channel: "worker",
  runId: "task-1",
  taskId: "task-1",
  runTokensUsed: 0,
};

function attemptContext() {
  return {
    attempt: 1,
    maxAttempts: 1,
    providerId: "prov-openai",
    providerKind: "openai_compatible" as const,
    modelId: "gpt-a",
    credentialId: "cred-byok",
    funding: "tenant" as const,
    startedAt: 0,
  };
}

describe("tool-called generation inherits the run actor (LLM RFC §6.3)", () => {
  it("blocks a generation tool attempt when the inherited user's monthly cap is exhausted", async () => {
    const { generation } = runtime({ userUsageTokens: 51, userCap: 50 });
    const selection = await generation.resolveModel({ orgId: "org-1", actor: ACTOR });
    expect(selection.funding).toBe("tenant");
    expect(selection.lifecycle).toBeDefined();
    await expect(
      selection.lifecycle?.beforeAttempt?.(attemptContext() as never),
    ).rejects.toMatchObject({ name: "AgentRunFatalError", code: "LLM_LIMIT_EXCEEDED" });
    const userError = await selection.lifecycle
      ?.beforeAttempt?.(attemptContext() as never)
      .catch((cause: { name?: string; code?: string; cause?: unknown }) => cause);
    // The lifecycle marks the typed refusal fatal for the loop; the original LlmError (code +
    // details) travels as the cause so the run fails with the typed code.
    expect(userError?.cause).toMatchObject({
      code: "LLM_LIMIT_EXCEEDED",
      details: { scope: "user" },
    });
  });

  it("enforces the per-run token ceiling on a generation tool attempt using the run's tokens so far", async () => {
    // Member/key run cap: min(member 20, key uncapped) = 20; the run already charged 21 tokens.
    const { generation } = runtime({ userCap: 1000 });
    const selection = await generation.resolveModel({
      orgId: "org-1",
      actor: { ...ACTOR, runTokensUsed: 21 },
    });
    await expect(
      selection.lifecycle?.beforeAttempt?.(attemptContext() as never),
    ).rejects.toMatchObject({ name: "AgentRunFatalError", code: "LLM_LIMIT_EXCEEDED" });
    const runError = await selection.lifecycle
      ?.beforeAttempt?.(attemptContext() as never)
      .catch((cause: { cause?: unknown }) => cause);
    expect(runError?.cause).toMatchObject({
      code: "LLM_LIMIT_EXCEEDED",
      details: { scope: "run", limit: 20 },
    });
  });

  it("records a generation attempt's usage against the inherited run/task/user", async () => {
    const { generation, llm } = runtime({ userCap: 50 });
    const selection = await generation.resolveModel({ orgId: "org-1", actor: ACTOR });
    await selection.lifecycle?.beforeAttempt?.(attemptContext() as never);
    await selection.lifecycle?.afterAttempt?.({
      providerId: "prov-openai",
      providerKind: "openai_compatible",
      modelId: "gpt-a",
      credentialId: "cred-byok",
      funding: "tenant",
      attempt: 1,
      status: "ok",
      usage: normalizeProviderUsage({ inputTokens: 10, outputTokens: 5, totalTokens: 15 }),
      durationMs: 1,
    });
    const rows = await llm.service.listUsage({ orgId: "org-1", period: "2026-12" });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      orgId: "org-1",
      userId: "user-1",
      agentType: "site_builder",
      runId: "task-1",
      taskId: "task-1",
      credentialId: "cred-byok",
      providerId: "prov-openai",
      funding: "tenant",
      model: "gpt-a",
      tokensIn: 10,
      tokensOut: 5,
      tokensTotal: 15,
    });
  });

  it("keeps a plain HTTP generation call org-scoped (no inherited user/run attribution)", async () => {
    const { generation, llm } = runtime({ userUsageTokens: 51, userCap: 50 });
    // No actor: the member policy for user-1 does not apply (the call is not attributed to a run).
    const selection = await generation.resolveModel({ orgId: "org-1" });
    expect(selection.userId).toBeNull();
    await selection.lifecycle?.beforeAttempt?.(attemptContext() as never);
    await selection.lifecycle?.afterAttempt?.({
      providerId: "prov-openai",
      providerKind: "openai_compatible",
      modelId: "gpt-a",
      credentialId: "cred-byok",
      funding: "tenant",
      attempt: 1,
      status: "ok",
      usage: normalizeProviderUsage({ inputTokens: 2, outputTokens: 1, totalTokens: 3 }),
      durationMs: 1,
    });
    const rows = await llm.service.listUsage({ orgId: "org-1", period: "2026-12" });
    const recorded = rows.find((row) => row.tokensTotal === 3);
    expect(recorded).toMatchObject({ userId: null, runId: null, taskId: null, agentType: null });
  });
});

describe("cross-model platform fallback for generation", () => {
  it("returns the platform default only when allowPlatformFallback is on", async () => {
    const off = runtime({ allowPlatformFallback: false });
    const offSelection = await off.llm.selection.resolveRunSelection({
      orgId: "org-1",
      model: GPT_A,
    });
    expect(
      platformFallbackModels(offSelection.policy, {
        funding: offSelection.funding,
        model: offSelection.model,
      }),
    ).toEqual([]);

    const on = runtime({ allowPlatformFallback: true });
    const onSelection = await on.llm.selection.resolveRunSelection({
      orgId: "org-1",
      model: GPT_A,
    });
    expect(
      platformFallbackModels(onSelection.policy, {
        funding: onSelection.funding,
        model: onSelection.model,
      }),
    ).toEqual([{ ...GPT_B, funding: "platform" }]);
    const resolved = await on.generation.resolveModel({ orgId: "org-1", actor: ACTOR });
    expect(resolved.fallbackModels).toEqual([{ ...GPT_B, funding: "platform" }]);
  });
});
