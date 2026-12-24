import { describe, expect, it } from "vitest";
import { createLlmGenerationRuntime } from "../../composition/llm-generation";
import { createLlmRunAdmission } from "../../composition/llm-run-admission";
import { createAIPipeline } from "../ai-generation/service";
import {
  createLlmDomain,
  createModelGateway,
  llmError,
  type ModelTransport,
  type TransportInput,
  type TransportOutput,
} from "../llm";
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
} from "../llm/testing/fixtures";
import { createLegacyAgentExecutor } from "./legacy-executor";
import { AgentRunFatalError } from "./run-fatal";

/**
 * Legacy direct-generation task types (review round 1 P1-4): `generate_layout` /
 * `generate_content` / `generate_aggregate_type` now bind the worker-pinned run actor (starter
 * user, run/task, agent type, pinned model/credential/funding, ONE `worker` channel) through the
 * AI pipeline. The llm generation lifecycle therefore enforces the per-user/key admission, records
 * attributed `llm_usage` rows, and the legacy executor enforces the per-run token ceiling.
 */

const GPT_A = ref("prov-openai", "gpt-a");
const OPENAI = provider({ id: "prov-openai", name: "OpenAI" });
const MODELS = [model("prov-openai", "gpt-a"), model("prov-openai", "gpt-b")];

const RUN_INPUT = {
  taskId: "task-1",
  onBehalfOf: "user-1",
  agentType: "site_builder",
  model: GPT_A,
  funding: "tenant",
  runTokensLimit: 100,
};

function replyJson(usage: Record<string, unknown> = {}): TransportOutput {
  return {
    message: { role: "assistant", content: [{ type: "text", text: '{"type":"container"}' }] },
    finishReason: "stop",
    usage,
  };
}

function fakeTransport(handler?: (request: TransportInput) => TransportOutput) {
  const requests: TransportInput[] = [];
  const transport: ModelTransport = {
    async generate(request) {
      requests.push(request);
      return handler ? handler(request) : replyJson();
    },
  };
  return { transport, requests };
}

async function harness(input: {
  usageTokens?: number;
  userCap?: number;
  transport?: ModelTransport;
  channelOverrides?: Record<string, unknown>;
}) {
  const storage = createMemoryLlmStorage({
    providers: [OPENAI],
    models: MODELS,
    platformPolicy: platformPolicy({
      defaultModel: GPT_A,
      limitDefaults: { monthlyTokens: 1000, runTokens: 100 },
      hardCaps: { monthlyTokens: 1000, runTokens: 100 },
    }),
    orgPolicy: orgPolicy({
      defaultModel: GPT_A,
      allowPlatformFallback: false,
      limits: { monthlyTokens: 1000 },
      ...(input.channelOverrides ? { channelOverrides: input.channelOverrides } : {}),
    }),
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
      input.usageTokens && input.usageTokens > 0
        ? [
            usageRow({
              orgId: "org-1",
              userId: "user-1",
              credentialId: "cred-byok",
              model: "gpt-a",
              funding: "tenant",
              tokensIn: input.usageTokens,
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
  const transport = input.transport ?? fakeTransport().transport;
  const gateway = createModelGateway({
    transport,
    resolveCredentials: llm.credentialResolver,
    retry: { maxAttempts: 1, attemptTimeoutMs: 2_000, totalDeadlineMs: 10_000 },
  });
  const generation = createLlmGenerationRuntime({ llm, runAdmission, gateway });
  const pipeline = createAIPipeline({
    resolveProvider: async (orgId, actor) => {
      // Mirror the composition root: the per-call provider runs the generation lifecycle bound to
      // the actor (the legacy executor passes it on every generate* call).
      const { createLlmProvider } = await import("../ai-generation/providers");
      return createLlmProvider(orgId, generation, actor);
    },
  });
  const executor = createLegacyAgentExecutor({
    aiPipeline: pipeline,
    analytics: { query: async () => [], aggregate: async () => [] },
  });
  return { llm, executor };
}

describe("legacy direct-generation task types bind the run context", () => {
  it("threads the pinned actor into generateLayout/generateContent/generateAggregateType", async () => {
    const calls: Array<{ method: string; options: unknown }> = [];
    const capturing = {
      generateLayout: async (
        _org: string,
        _prompt: string,
        _context: unknown,
        options: unknown,
      ) => {
        calls.push({ method: "layout", options });
        return {
          id: "g1",
          orgId: "org-1",
          prompt: "p",
          response: {},
          model: "m",
          tokens: 1,
          createdAt: new Date(),
        };
      },
      generateContent: async (
        _org: string,
        _type: string,
        _prompt: string,
        _locale: string | undefined,
        options: unknown,
      ) => {
        calls.push({ method: "content", options });
        return {
          id: "g2",
          orgId: "org-1",
          prompt: "p",
          response: {},
          model: "m",
          tokens: 1,
          createdAt: new Date(),
        };
      },
      generateAggregateType: async (
        _org: string,
        _type: string,
        _prompt: string,
        options: unknown,
      ) => {
        calls.push({ method: "aggregate", options });
        return {
          id: "g3",
          orgId: "org-1",
          prompt: "p",
          response: {},
          model: "m",
          tokens: 1,
          createdAt: new Date(),
        };
      },
    };
    const executor = createLegacyAgentExecutor({
      aiPipeline: capturing as never,
      analytics: { query: async () => [], aggregate: async () => [] },
    });
    const input = {
      ...RUN_INPUT,
      credentialId: "cred-byok",
    };
    for (const type of ["generate_layout", "generate_content", "generate_aggregate_type"]) {
      await executor.execute("org-1", type, "a prompt", input);
    }
    expect(calls).toHaveLength(3);
    for (const call of calls) {
      expect(call.options).toEqual({
        actor: {
          channel: "worker",
          userId: "user-1",
          runId: "task-1",
          taskId: "task-1",
          agentType: "site_builder",
          model: GPT_A,
          credentialId: "cred-byok",
          funding: "tenant",
        },
      });
    }
  });

  it("refuses a zero run-token ceiling before any provider call", async () => {
    const { transport, requests } = fakeTransport();
    const { executor } = await harness({ transport });
    await expect(
      executor.execute("org-1", "generate_layout", "build", { ...RUN_INPUT, runTokensLimit: 0 }),
    ).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      details: { field: "budget", stopCause: "budget_exhausted" },
    });
    expect(requests).toHaveLength(0);
  });

  it("enforces the per-run ceiling against the generation call's tokens", async () => {
    const { transport } = fakeTransport(() =>
      replyJson({ prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }),
    );
    const { executor } = await harness({ transport });
    await expect(
      executor.execute("org-1", "generate_layout", "build", { ...RUN_INPUT, runTokensLimit: 10 }),
    ).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      details: { field: "budget", stopCause: "budget_exhausted" },
    });
  });

  it("unwraps fatal generation errors into their typed DomainError", async () => {
    const rejecting = createLegacyAgentExecutor({
      aiPipeline: {
        generateLayout: async () => {
          throw new AgentRunFatalError(
            llmError("LLM_CREDENTIAL_REVOKED", "The LLM credential has been revoked"),
            "LLM_CREDENTIAL_REVOKED",
          );
        },
        generateContent: async () => {
          throw new AgentRunFatalError(new Error("db down"), "usage_accounting_failed");
        },
        generateAggregateType: async () => {
          throw new Error("unreachable");
        },
      } as never,
      analytics: { query: async () => [], aggregate: async () => [] },
    });
    await expect(
      rejecting.execute("org-1", "generate_layout", "build", RUN_INPUT),
    ).rejects.toMatchObject({ code: "LLM_CREDENTIAL_REVOKED", httpStatus: 409 });
    await expect(
      rejecting.execute("org-1", "generate_content", "build", RUN_INPUT),
    ).rejects.toMatchObject({ code: "usage_accounting_failed", httpStatus: 500 });
  });

  it("blocks a legacy generation task when the starter's user cap is exhausted (no provider call)", async () => {
    const { transport, requests } = fakeTransport();
    const { executor } = await harness({ transport, usageTokens: 51, userCap: 50 });
    await expect(
      executor.execute("org-1", "generate_layout", "build", RUN_INPUT),
    ).rejects.toMatchObject({
      code: "LLM_LIMIT_EXCEEDED",
      details: { scope: "user" },
    });
    expect(requests).toHaveLength(0);
  });

  it("records an attributed llm_usage row and uses the same worker channel as preflight", async () => {
    const { transport, requests } = fakeTransport(() =>
      replyJson({ prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }),
    );
    const { executor, llm } = await harness({
      transport,
      usageTokens: 10,
      userCap: 50,
      // The ai_generation channel is closed; the run must select under the worker channel (the one
      // the worker preflight used) or it would be refused/inconsistent.
      channelOverrides: { ai_generation: { allowedModels: [] } },
    });
    const result = await executor.execute("org-1", "generate_layout", "build", RUN_INPUT);
    expect(result).toMatchObject({ model: "gpt-a", tokens: 15 });
    expect(requests).toHaveLength(1);
    const rows = await llm.service.listUsage({ orgId: "org-1", period: "2026-12" });
    // The seeded usage row (10 tokens, no run attribution) plus the generated attempt row.
    const attributed = rows.find((row) => row.runId === "task-1");
    expect(attributed).toMatchObject({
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
});
