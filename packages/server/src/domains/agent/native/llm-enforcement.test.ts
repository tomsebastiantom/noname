import { PERMISSIONS } from "@noname/auth";
import { describe, expect, it, vi } from "vitest";
import { createLlmGenerationRuntime } from "../../../composition/llm-generation";
import { createLlmRunAdmission } from "../../../composition/llm-run-admission";
import { createLlmProvider } from "../../ai-generation/providers";
import { createAIPipeline } from "../../ai-generation/service";
import {
  createAgentRunSelectionResolver,
  createLlmDomain,
  createModelGateway,
  llmError,
  type ModelTransport,
  ModelTransportError,
  type TransportInput,
  type TransportOutput,
} from "../../llm";
import {
  byokCredential,
  createMemoryLlmStorage,
  credential,
  model,
  NOW,
  orgPolicy,
  platformPolicy,
  provider,
  ref,
  usageRow,
} from "../../llm/testing/fixtures";
import { createNativeAgentExecutor } from "./executor";

/**
 * L3 run-path enforcement through the real `llm` selection/Vault-resolver/gateway and the real
 * native executor + loop lifecycle (no database, no live provider):
 *
 * - allowlist refusal before any provider call;
 * - revoked/disabled/expired credentials and a Vault outage fail closed with their typed code;
 * - per-attempt admission re-checks the fallback credential's per-key cap BEFORE its provider call;
 * - cross-model platform fallback runs only when `allowPlatformFallback` is configured, and the
 *   fallback attempt is admitted/attributed on the platform path;
 * - every committed provider attempt writes one usage row with mapped tokens and run attribution.
 */

const GPT_A = ref("prov-openai", "gpt-a");
const GPT_B = ref("prov-openai", "gpt-b");
const OPENAI = provider({ id: "prov-openai", name: "OpenAI" });
const MODELS = [model("prov-openai", "gpt-a"), model("prov-openai", "gpt-b")];

function scriptedTransport(
  script: (request: TransportInput, index: number) => TransportOutput | Promise<TransportOutput>,
): ModelTransport & {
  requests: TransportInput[];
} {
  const requests: TransportInput[] = [];
  return {
    requests,
    async generate(request) {
      requests.push(request);
      return script(request, requests.length - 1);
    },
  };
}

function reply(text: string, usage: Record<string, unknown> = {}): TransportOutput {
  return {
    message: { role: "assistant", content: [{ type: "text", text }] },
    finishReason: "stop",
    usage,
  };
}

function failingProvider(status = 500): never {
  throw new ModelTransportError("upstream failed", {
    type: "provider_error",
    message: "upstream failed",
    status,
    retryable: true,
  });
}

async function harness(input: {
  seed?: Parameters<typeof createMemoryLlmStorage>[0];
  transport: ModelTransport;
  vaultGet?: (path: string) => Promise<{ apiKey: string } | null>;
  aiPipeline?: Record<string, unknown>;
  /** Override the executor's usage-attribution port (planner usage-write failure test). */
  recordUsage?: (input: {
    orgId: string;
    userId: string | null;
    agentType: string | null;
    runId: string | null;
    taskId: string | null;
    credentialId: string;
    providerId: string;
    funding: "platform" | "tenant";
    model: string;
    tokensIn: number;
    tokensOut: number;
    tokensTotal: number;
  }) => Promise<void>;
  /** Build an agent tool pipeline over this harness's llm/gateway/runAdmission (for tool-called runs). */
  buildPipeline?: (ctx: {
    llm: ReturnType<typeof createLlmDomain>;
    runAdmission: ReturnType<typeof createLlmRunAdmission>;
    gateway: ReturnType<typeof createModelGateway>;
  }) => Record<string, unknown>;
}) {
  const storage = createMemoryLlmStorage({
    providers: [OPENAI],
    models: MODELS,
    platformPolicy: platformPolicy({ defaultModel: GPT_A }),
    credentials: [credential({ id: "cred-p1", providerId: "prov-openai", limits: {} })],
    ...input.seed,
  });
  const llm = createLlmDomain({
    storage,
    vault: {
      get:
        input.vaultGet ??
        (async (path) => ({ apiKey: path.includes("/orgs/") ? "byok-key" : "platform-key" })),
      put: async () => {},
      retire: async () => {},
    },
    now: () => NOW,
  });
  const runAdmission = createLlmRunAdmission(llm);
  const gateway = createModelGateway({
    transport: input.transport,
    resolveCredentials: llm.credentialResolver,
    // One attempt per credential so a retryable failure moves straight to the next fallback.
    retry: { maxAttempts: 1, attemptTimeoutMs: 2_000, totalDeadlineMs: 10_000 },
  });
  const resolveRunSelection = createAgentRunSelectionResolver(llm.selection, {
    channel: "worker",
  });
  const aiPipeline =
    input.buildPipeline?.({ llm, runAdmission, gateway }) ?? input.aiPipeline ?? {};
  const executor = createNativeAgentExecutor({
    authorization: {},
    documents: {},
    analytics: {},
    integrations: {},
    aiPipeline,
    layout: {},
    content: {},
    runtime: {},
    layoutCollabRooms: {},
    gateway,
    resolveRunSelection,
    assertAttemptAdmission: runAdmission.assertAttemptAdmission,
    recordUsage: input.recordUsage ?? runAdmission.recordUsage,
  } as never);
  return { llm, storage, runAdmission, gateway, executor };
}

const RUN_INPUT = {
  taskId: "task-1",
  registeredAgentId: "agent-1",
  agentType: "site_builder",
  agentSlug: "site-builder-one",
  onBehalfOf: "user-1",
  allowedTools: [],
};

async function rejection(promise: Promise<unknown>): Promise<Record<string, unknown>> {
  try {
    await promise;
    return {};
  } catch (cause) {
    return cause as Record<string, unknown>;
  }
}

describe("agent run path: fail closed before any provider call", () => {
  it("refuses a model outside the effective allowlist with the typed error and no provider request", async () => {
    const transport = scriptedTransport(() => reply("should not run"));
    const { executor } = await harness({
      seed: {
        platformPolicy: platformPolicy({ defaultModel: GPT_A, allowedModels: [GPT_A] }),
      },
      transport,
    });
    const error = await rejection(
      executor.execute("org-1", "orchestrate", "build it", { ...RUN_INPUT, model: GPT_B }),
    );
    expect(error).toMatchObject({ code: "LLM_MODEL_NOT_ALLOWED", httpStatus: 400 });
    expect(transport.requests).toHaveLength(0);
  });

  it.each([
    ["revoked", { status: "revoked" as const }, "LLM_CREDENTIAL_REVOKED"],
    ["disabled", { status: "disabled" as const }, "LLM_CREDENTIAL_DISABLED"],
    ["expired", { expiresAt: new Date(NOW.getTime() - 1_000) }, "LLM_CREDENTIAL_EXPIRED"],
  ])(
    "fails closed on a %s BYOK credential before any provider call",
    async (_label, state, code) => {
      const transport = scriptedTransport(() => reply("should not run"));
      const { executor } = await harness({
        seed: {
          orgPolicy: orgPolicy({ defaultModel: GPT_A }),
          credentials: [
            credential({ id: "cred-p1", providerId: "prov-openai", limits: {} }),
            byokCredential({ id: "cred-byok", providerId: "prov-openai", ...state }),
          ],
        },
        transport,
      });
      const error = await rejection(
        executor.execute("org-1", "orchestrate", "build it", {
          ...RUN_INPUT,
          model: GPT_A,
          credentialId: "cred-byok",
        }),
      );
      expect(error).toMatchObject({ code, httpStatus: 409 });
      expect(transport.requests).toHaveLength(0);
    },
  );

  it("surfaces a Vault outage as the typed LLM_VAULT_UNAVAILABLE error, never a mock/env call", async () => {
    const transport = scriptedTransport(() => reply("should not run"));
    const { executor } = await harness({
      transport,
      vaultGet: async () => {
        throw llmError("LLM_VAULT_UNAVAILABLE", "Vault is unreachable");
      },
    });
    const error = await rejection(executor.execute("org-1", "orchestrate", "build it", RUN_INPUT));
    expect(error).toMatchObject({ code: "LLM_VAULT_UNAVAILABLE", httpStatus: 503 });
    expect(transport.requests).toHaveLength(0);
  });

  it("fails closed mid-run when the credential is revoked between model calls", async () => {
    let revoke: () => void = () => {};
    const aiPipeline = {
      generateDraft: async () => ({
        generationId: "gen-1",
        model: "gpt-a",
        tokens: 2,
        attempts: 1,
        mode: "live" as const,
        proposal: { name: "receipt" },
      }),
    };
    const transport = scriptedTransport((_request, index) => {
      if (index === 0) {
        // The first call used the active key; revoke it before the loop's next model call.
        revoke();
        return {
          message: {
            role: "assistant",
            content: [
              {
                type: "tool_call",
                toolCallId: "call-1",
                toolName: "generateStateMachineDraft",
                args: { stateMachineType: "receipt", description: "a receipt flow" },
              },
            ],
          },
          finishReason: "tool-calls",
          usage: { prompt_tokens: 10, completion_tokens: 0, total_tokens: 10 },
        };
      }
      return reply("done");
    });
    const { executor, storage } = await harness({ transport, aiPipeline });
    revoke = () => {
      const credential = storage.state.credentials.get("cred-p1");
      if (credential) credential.status = "revoked";
    };
    const error = await rejection(
      executor.execute(
        "org-1",
        "orchestrate",
        "build it",
        {
          ...RUN_INPUT,
          agentType: null,
          allowedTools: ["generateStateMachineDraft"],
          actorGrant: { permissions: [PERMISSIONS.RUNTIME_DEFINE] },
        },
        { onDraft: async () => ({ id: "draft-1" }) },
      ),
    );
    expect(error).toMatchObject({ code: "LLM_CREDENTIAL_REVOKED", httpStatus: 409 });
    // The revoked key never reached the provider again.
    expect(transport.requests).toHaveLength(1);
  });
});

describe("agent run path: per-attempt admission re-checks the fallback key before its provider call", () => {
  it("stops before the second key when its per-key monthly cap is exhausted", async () => {
    const transport = scriptedTransport(() => failingProvider(500));
    const { executor, llm } = await harness({
      seed: {
        platformPolicy: platformPolicy({
          defaultModel: GPT_A,
          limitDefaults: { monthlyTokens: 10_000, runTokens: 1_000 },
          hardCaps: { monthlyTokens: 10_000, runTokens: 1_000 },
        }),
        credentials: [
          credential({ id: "cred-p1", providerId: "prov-openai", limits: {} }),
          credential({
            id: "cred-p2",
            providerId: "prov-openai",
            createdAt: new Date(NOW.getTime() + 1000),
            limits: { monthlyTokens: 10 },
          }),
        ],
        // Key p2 is already over its own 10-token cap; the org has plenty of room.
        usage: [
          usageRow({
            orgId: "org-1",
            userId: "user-1",
            credentialId: "cred-p2",
            model: "gpt-a",
            tokensIn: 15,
            tokensOut: 0,
          }),
        ],
      },
      transport,
    });
    const error = await rejection(executor.execute("org-1", "orchestrate", "build it", RUN_INPUT));
    // The run stops with the worker's typed budget failure; only key p1's provider request was made.
    expect(error).toMatchObject({
      code: "VALIDATION_ERROR",
      details: { field: "budget", stopCause: "budget_exhausted" },
    });
    expect(transport.requests).toHaveLength(1);
    // The reached-but-failed attempt was still attributed.
    const usage = await llm.service.listUsage({ orgId: "org-1", period: "2026-12" });
    const attributed = usage.filter(
      (row) => row.runId === "task-1" && row.credentialId === "cred-p1",
    );
    expect(attributed).toHaveLength(1);
  });
});

describe("agent run path: cross-model platform fallback", () => {
  it("falls back to the platform default model after a BYOK failure only when allowPlatformFallback is on", async () => {
    const transport = scriptedTransport((request) => {
      if (request.modelId === "gpt-a") failingProvider(500);
      return reply("done", { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 });
    });
    const { executor, llm } = await harness({
      seed: {
        // BYOK default comes from the credential; the platform chain falls to the platform default.
        orgPolicy: orgPolicy({ allowPlatformFallback: true }),
        platformPolicy: platformPolicy({ defaultModel: GPT_B }),
        credentials: [
          credential({ id: "cred-p1", providerId: "prov-openai", limits: {} }),
          byokCredential({
            id: "cred-byok",
            providerId: "prov-openai",
            defaultModel: GPT_A,
            limits: {},
          }),
        ],
      },
      transport,
    });
    const result = await executor.execute("org-1", "orchestrate", "build it", {
      ...RUN_INPUT,
      model: GPT_A,
    });
    // Primary BYOK key failed → the SAME model was retried on an eligible platform key (L1 same-model
    // call-time fallback) → then the platform default model answered on the platform path.
    expect(transport.requests.map((request) => request.modelId)).toEqual([
      "gpt-a",
      "gpt-a",
      "gpt-b",
    ]);
    expect(transport.requests[0]?.apiKey).toBe("byok-key");
    expect(transport.requests[1]?.apiKey).toBe("platform-key");
    expect(transport.requests[2]?.apiKey).toBe("platform-key");
    expect(result.model).toBe("gpt-b");
    expect(result.providerId).toBe("prov-openai");
    expect(result.funding).toBe("platform");
    // Both committed attempts (the failed BYOK attempt and the successful platform attempt) are
    // attributed with their own payer/credential.
    const rows = await llm.service.listUsage({ orgId: "org-1", period: "2026-12" });
    expect(
      rows
        .map((row) => ({ model: row.model, funding: row.funding, credentialId: row.credentialId }))
        .sort((a, b) => a.model.localeCompare(b.model) || a.funding.localeCompare(b.funding)),
    ).toEqual([
      { model: "gpt-a", funding: "platform", credentialId: "cred-p1" },
      { model: "gpt-a", funding: "tenant", credentialId: "cred-byok" },
      { model: "gpt-b", funding: "platform", credentialId: "cred-p1" },
    ]);
  });

  it("does not try the platform model when allowPlatformFallback is off", async () => {
    const transport = scriptedTransport((request) => {
      if (request.modelId === "gpt-a") failingProvider(500);
      return reply("done");
    });
    const { executor } = await harness({
      seed: {
        orgPolicy: orgPolicy({ allowPlatformFallback: false }),
        platformPolicy: platformPolicy({ defaultModel: GPT_B }),
        credentials: [
          credential({ id: "cred-p1", providerId: "prov-openai", limits: {} }),
          byokCredential({
            id: "cred-byok",
            providerId: "prov-openai",
            defaultModel: GPT_A,
            limits: {},
          }),
        ],
      },
      transport,
    });
    const error = await rejection(
      executor.execute("org-1", "orchestrate", "build it", { ...RUN_INPUT, model: GPT_A }),
    );
    expect(error).toMatchObject({ code: "AGENT_RUN_FAILED" });
    expect(transport.requests.map((request) => request.modelId)).toEqual(["gpt-a"]);
  });
});

describe("agent run path: attribution rows + task result", () => {
  it("writes one llm_usage row per committed attempt with mapped tokens and run attribution", async () => {
    const transport = scriptedTransport(() =>
      reply("done", { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 }),
    );
    const { executor, llm } = await harness({ transport });
    const result = await executor.execute("org-1", "orchestrate", "build it", RUN_INPUT);
    expect(result).toMatchObject({
      model: "gpt-a",
      providerId: "prov-openai",
      credentialId: "cred-p1",
      funding: "platform",
      tokens: 18,
    });
    const rows = await llm.service.listUsage({ orgId: "org-1", period: "2026-12" });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      orgId: "org-1",
      userId: "user-1",
      agentType: "site_builder",
      runId: "task-1",
      taskId: "task-1",
      credentialId: "cred-p1",
      providerId: "prov-openai",
      funding: "platform",
      model: "gpt-a",
      tokensIn: 11,
      tokensOut: 7,
      tokensTotal: 18,
    });
    // The summary counts rows as runs (one row per attempt, not per tool call).
    const summary = await llm.service.getUsageSummary({ orgId: "org-1", period: "2026-12" });
    expect(summary.total.runs).toBe(1);
    expect(summary.byUser).toEqual([
      { key: "user-1", tokensIn: 11, tokensOut: 7, tokensTotal: 18, runs: 1 },
    ]);
  });

  it("does not record a usage row for a failure that never reached the model", async () => {
    const transport = scriptedTransport(() => {
      throw new ModelTransportError("connect refused", {
        type: "network",
        message: "connect refused",
        reachedModel: false,
        retryable: false,
      });
    });
    const { executor, llm } = await harness({ transport });
    await rejection(executor.execute("org-1", "orchestrate", "build it", RUN_INPUT));
    const rows = await llm.service.listUsage({ orgId: "org-1", period: "2026-12" });
    expect(rows).toHaveLength(0);
  });

  it("fails the run closed when the planner attempt's usage row cannot be recorded", async () => {
    const transport = scriptedTransport(() =>
      reply("done", { prompt_tokens: 4, completion_tokens: 3, total_tokens: 7 }),
    );
    const { executor } = await harness({
      transport,
      recordUsage: async () => {
        throw new Error("usage ledger down");
      },
    });
    const error = await rejection(executor.execute("org-1", "orchestrate", "build it", RUN_INPUT));
    expect(error).toMatchObject({
      code: "AGENT_RUN_FAILED",
      details: { cause: "usage_accounting_failed", stopCause: "failed" },
    });
    // The provider attempt happened once; the run fails closed rather than completing without the row.
    expect(transport.requests).toHaveLength(1);
  });
});

describe("tool-called generation inherits the run actor (LLM RFC §6.3)", () => {
  it("passes the starter user, run/task and tokens-so-far to a generation tool", async () => {
    const captures: Array<{ orgId: string; target: string; options: unknown }> = [];
    const aiPipeline = {
      generateDraft: async (orgId: string, target: string, _input: unknown, options: unknown) => {
        captures.push({ orgId, target, options });
        return {
          generationId: "gen-1",
          model: "gpt-a",
          tokens: 4,
          attempts: 1,
          mode: "live" as const,
          proposal: { name: "receipt" },
        };
      },
    };
    const transport = scriptedTransport((_request, index) =>
      index === 0
        ? {
            message: {
              role: "assistant",
              content: [
                {
                  type: "tool_call",
                  toolCallId: "call-1",
                  toolName: "generateStateMachineDraft",
                  args: { stateMachineType: "receipt", description: "a receipt flow" },
                },
              ],
            },
            finishReason: "tool-calls",
            usage: { prompt_tokens: 18, completion_tokens: 0, total_tokens: 18 },
          }
        : reply("done", { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }),
    );
    const { executor } = await harness({ transport, aiPipeline });
    await executor.execute(
      "org-1",
      "orchestrate",
      "build it",
      {
        ...RUN_INPUT,
        agentType: null,
        allowedTools: ["generateStateMachineDraft"],
        actorGrant: { permissions: [PERMISSIONS.RUNTIME_DEFINE] },
      },
      { onDraft: async () => ({ id: "draft-1" }) },
    );
    expect(captures).toHaveLength(1);
    expect(captures[0]).toMatchObject({
      orgId: "org-1",
      target: "aggregate_type",
      options: {
        actor: {
          userId: "user-1",
          channel: "worker",
          runId: "task-1",
          taskId: "task-1",
          // The planner's 18 tokens already charged to the run, so the tool cannot escape the run ceiling.
          runTokensUsed: 18,
        },
      },
    });
  });

  it("pins the run's explicit model/credential/funding on a generation tool (W4 walk)", async () => {
    const captures: Array<{ options: unknown }> = [];
    const aiPipeline = {
      generateDraft: async (_orgId: string, _target: string, _input: unknown, options: unknown) => {
        captures.push({ options });
        return {
          generationId: "gen-pin",
          model: "gpt-a",
          tokens: 4,
          attempts: 1,
          mode: "live" as const,
          proposal: { name: "receipt" },
        };
      },
    };
    const transport = scriptedTransport((_request, index) =>
      index === 0
        ? {
            message: {
              role: "assistant",
              content: [
                {
                  type: "tool_call",
                  toolCallId: "call-1",
                  toolName: "generateStateMachineDraft",
                  args: { stateMachineType: "receipt", description: "a receipt flow" },
                },
              ],
            },
            finishReason: "tool-calls",
            usage: { prompt_tokens: 18, completion_tokens: 0, total_tokens: 18 },
          }
        : reply("done", { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }),
    );
    const { executor } = await harness({
      seed: {
        platformPolicy: platformPolicy({ defaultModel: GPT_A }),
        orgPolicy: orgPolicy({ defaultModel: GPT_A, defaultCredentialId: "cred-p1" }),
        credentials: [
          credential({ id: "cred-p1", providerId: "prov-openai", limits: {} }),
          byokCredential({ id: "cred-byok", providerId: "prov-openai", limits: {} }),
        ],
      },
      transport,
      aiPipeline,
    });
    await executor.execute(
      "org-1",
      "orchestrate",
      "build it",
      {
        ...RUN_INPUT,
        agentType: null,
        model: GPT_A,
        credentialId: "cred-byok",
        allowedTools: ["generateStateMachineDraft"],
        actorGrant: { permissions: [PERMISSIONS.RUNTIME_DEFINE] },
      },
      { onDraft: async () => ({ id: "draft-1" }) },
    );
    expect(captures).toHaveLength(1);
    // The run's explicit key/default pin travels to the tool; it does not re-resolve the org default
    // (`cred-p1` platform key).
    expect(captures[0]).toMatchObject({
      options: {
        actor: {
          model: GPT_A,
          credentialId: "cred-byok",
          funding: "tenant",
          userId: "user-1",
          runId: "task-1",
        },
      },
    });
  });
});

describe("tool-called generation failures fail the run closed (review round 1 P1-3)", () => {
  function toolCallReply(usage = { prompt_tokens: 10, completion_tokens: 0, total_tokens: 10 }) {
    return {
      message: {
        role: "assistant" as const,
        content: [
          {
            type: "tool_call" as const,
            toolCallId: "call-1",
            toolName: "generateStateMachineDraft",
            args: { stateMachineType: "receipt", description: "a receipt flow" },
          },
        ],
      },
      finishReason: "tool-calls",
      usage,
    };
  }
  const TOOL_INPUT = {
    ...RUN_INPUT,
    agentType: null,
    allowedTools: ["generateStateMachineDraft"],
    actorGrant: { permissions: [PERMISSIONS.RUNTIME_DEFINE] },
  };
  const TOOL_OPTIONS = { onDraft: async () => ({ id: "draft-1" }) };

  function pipelineWith(
    ctx: {
      llm: ReturnType<typeof createLlmDomain>;
      runAdmission: ReturnType<typeof createLlmRunAdmission>;
      gateway: ReturnType<typeof createModelGateway>;
    },
    runAdmissionOverride?: ReturnType<typeof createLlmRunAdmission>,
  ) {
    const generation = createLlmGenerationRuntime({
      llm: ctx.llm,
      runAdmission: runAdmissionOverride ?? ctx.runAdmission,
      gateway: ctx.gateway,
    });
    return createAIPipeline({
      resolveProvider: async (orgId, actor) => createLlmProvider(orgId, generation, actor),
    });
  }

  it("fails the run when the generation attempt's usage row cannot be recorded", async () => {
    const transport = scriptedTransport((_request, index) =>
      index === 0
        ? toolCallReply()
        : reply('{"name":"receipt"}', { prompt_tokens: 5, completion_tokens: 0, total_tokens: 5 }),
    );
    const { executor } = await harness({
      transport,
      buildPipeline: (ctx) =>
        pipelineWith(ctx, {
          ...ctx.runAdmission,
          recordUsage: vi.fn(async () => {
            throw new Error("usage ledger down");
          }),
        }),
    });
    const error = await rejection(
      executor.execute("org-1", "orchestrate", "build it", TOOL_INPUT, TOOL_OPTIONS),
    );
    // The run fails with the accounting code instead of completing while losing the usage row/tokens.
    expect(error).toMatchObject({
      code: "AGENT_RUN_FAILED",
      details: { cause: "usage_accounting_failed", stopCause: "failed" },
    });
    // Planner attempt + one generation provider attempt; the second planner turn never ran.
    expect(transport.requests).toHaveLength(2);
  });

  it("propagates a per-run admission refusal from a generation tool as a budget stop (no second provider call)", async () => {
    const transport = scriptedTransport((_request, index) =>
      index === 0 ? toolCallReply() : reply('{"name":"receipt"}'),
    );
    const { executor } = await harness({
      seed: {
        orgPolicy: orgPolicy({ defaultModel: GPT_A, allowPlatformFallback: false }),
        credentials: [
          byokCredential({
            id: "cred-byok",
            providerId: "prov-openai",
            defaultModel: GPT_A,
            // Per-key run cap 9: the planner's 10-token call fits no further tool-side attempt.
            limits: { runTokens: 9 },
          }),
        ],
      },
      transport,
      buildPipeline: (ctx) => pipelineWith(ctx),
    });
    const error = await rejection(
      executor.execute("org-1", "orchestrate", "build it", TOOL_INPUT, TOOL_OPTIONS),
    );
    expect(error).toMatchObject({
      code: "VALIDATION_ERROR",
      details: { field: "budget", stopCause: "budget_exhausted" },
    });
    // Only the planner provider request was made; the generation provider was refused before its call.
    expect(transport.requests).toHaveLength(1);
  });

  it("propagates a Vault outage inside a generation tool with its typed LLM code", async () => {
    let vaultCalls = 0;
    const transport = scriptedTransport((_request, index) =>
      index === 0 ? toolCallReply() : reply('{"name":"receipt"}'),
    );
    const { executor } = await harness({
      transport,
      vaultGet: async () => {
        vaultCalls += 1;
        if (vaultCalls >= 2) throw llmError("LLM_VAULT_UNAVAILABLE", "Vault is unreachable");
        return { apiKey: "platform-key" };
      },
      buildPipeline: (ctx) => pipelineWith(ctx),
    });
    const error = await rejection(
      executor.execute("org-1", "orchestrate", "build it", TOOL_INPUT, TOOL_OPTIONS),
    );
    expect(error).toMatchObject({ code: "LLM_VAULT_UNAVAILABLE", httpStatus: 503 });
    // The planner's provider request succeeded; the generation tool's Vault resolution failed closed.
    expect(transport.requests).toHaveLength(1);
  });

  it("counts the planner's reserved estimate (unknown usage) toward the tool attempt's run ceiling", async () => {
    // Planner reaches the model but reports no usage: the loop charges the reserved estimate
    // (4096). The generation tool's per-attempt run-ceiling check must see that estimate, not 0
    // (review round 2 P2-4), and refuse before the generation provider call.
    const transport = scriptedTransport((_request, index) =>
      index === 0 ? toolCallReply({}) : reply('{"name":"receipt"}'),
    );
    const { executor } = await harness({
      seed: {
        orgPolicy: orgPolicy({ defaultModel: GPT_A, allowPlatformFallback: false }),
        credentials: [
          byokCredential({
            id: "cred-byok",
            providerId: "prov-openai",
            defaultModel: GPT_A,
            limits: { runTokens: 1000 },
          }),
        ],
      },
      transport,
      buildPipeline: (ctx) => pipelineWith(ctx),
    });
    const error = await rejection(
      executor.execute("org-1", "orchestrate", "build it", TOOL_INPUT, TOOL_OPTIONS),
    );
    expect(error).toMatchObject({
      code: "VALIDATION_ERROR",
      details: { field: "budget", stopCause: "budget_exhausted" },
    });
    // Only the planner request happened; the tool generation attempt was refused before its call.
    expect(transport.requests).toHaveLength(1);
  });
});
