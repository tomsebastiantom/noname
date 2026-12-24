import { describe, expect, it, vi } from "vitest";
import {
  isLlmError,
  llmError,
  type ModelCallInput,
  type ModelGateway,
  ModelGatewayError,
  type ModelOutput,
  type TokenUsage,
} from "../llm";
import { AIProviderUnavailableError, ContentParseError } from "./errors";
import { createLlmGenerationResolver, createLlmProvider, createMockProvider } from "./providers";

/**
 * The `ai-generation` provider adapter over the `llm` runtime (LLM RFC).
 *
 * The old tests pinned an HTTP boundary that lived inside `ai-generation` (and its env key / base URL
 * reads). That transport now lives in `domains/llm/runtime/adapters/ai-sdk.ts` and its retry in the
 * gateway; this adapter's job is: ask `llm` for the default model, call the gateway, extract and
 * parse the model text, and classify provider vs model-output failures. There is no env key, no env
 * model and no mock fallback here.
 */

const MODEL = { providerId: "prov-openai", modelId: "gpt-test" };

function usage(total = 11, input = 7, output = 4): TokenUsage {
  return {
    input,
    output,
    total,
    cacheRead: null,
    cacheWrite: null,
    reasoning: null,
    unknown: ["cacheRead", "cacheWrite", "reasoning"],
    costMicros: null,
    costUnknown: true,
    raw: null,
  };
}

function outputOf(text: string, overrides: Partial<ModelOutput> = {}): ModelOutput {
  return {
    providerId: "prov-openai",
    providerKind: "openai_compatible",
    modelId: "gpt-test",
    credentialId: "cred-1",
    funding: "platform",
    message: { role: "assistant", content: [{ type: "text", text }] },
    finishReason: "stop",
    usage: usage(),
    attempts: [],
    ...overrides,
  };
}

function runtimeWith(generate: (request: ModelCallInput) => Promise<ModelOutput>) {
  const requests: ModelCallInput[] = [];
  const gateway: ModelGateway = {
    async generate(request) {
      requests.push(request);
      return generate(request);
    },
  };
  const resolveModel = vi.fn(async () => ({ model: MODEL, credentialId: null }));
  return {
    runtime: { gateway, resolveModel },
    requests,
    resolveModel,
  };
}

describe("ai-generation adapter over the llm runtime", () => {
  const layoutRequest = { prompt: "build a hero", targetType: "layout" as const };

  it("asks llm for the org's default model and calls the gateway with the target system prompt", async () => {
    const { runtime, requests, resolveModel } = runtimeWith(async () =>
      outputOf('{"type":"container"}'),
    );
    const provider = createLlmProvider("org-1", runtime);
    expect(provider.kind).toBe("live");

    const result = await provider.generate(layoutRequest);

    expect(resolveModel).toHaveBeenCalledWith({ orgId: "org-1" });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ orgId: "org-1", model: MODEL, tools: [] });
    const [system, user] = requests[0]!.messages;
    expect(system?.role).toBe("system");
    expect(system?.content).toEqual([
      { type: "text", text: expect.stringContaining("json-render layout specs") },
    ]);
    expect(user).toEqual({ role: "user", content: [{ type: "text", text: "build a hero" }] });
    expect(result.response).toEqual({ type: "container" });
    expect(result.model).toBe("gpt-test");
    expect(result.tokens).toBe(11);
  });

  it("pins the llm selection context (funding/credential/user/agentType/channel) on the gateway call (S4)", async () => {
    const { runtime, requests } = runtimeWith(async () => outputOf("{}"));
    runtime.resolveModel = vi.fn(async () => ({
      model: MODEL,
      credentialId: "cred-byok",
      funding: "tenant" as const,
      userId: "user-1",
      agentType: "site_builder",
      channel: "ai_generation",
    }));
    await createLlmProvider("org-1", runtime).generate(layoutRequest);
    expect(requests[0]).toMatchObject({
      orgId: "org-1",
      model: MODEL,
      credentialId: "cred-byok",
      funding: "tenant",
      userId: "user-1",
      agentType: "site_builder",
      channel: "ai_generation",
    });
  });

  it("sends the per-call system prompt when the target supplies one and passes maxTokens", async () => {
    const { runtime, requests } = runtimeWith(async () => outputOf("{}"));
    const provider = createLlmProvider("org-1", runtime);
    await provider.generate({ ...layoutRequest, systemPrompt: "FORM RULES", maxTokens: 321 });
    expect(requests[0]?.messages[0]?.content).toEqual([{ type: "text", text: "FORM RULES" }]);
    expect(requests[0]?.maxOutputTokens).toBe(321);
  });

  it("parses content wrapped in prose (Anthropic-style) and keeps the model id", async () => {
    const { runtime } = runtimeWith(async () =>
      outputOf('Here is the spec: {"type":"container"} thanks', {
        providerKind: "anthropic",
        modelId: "claude-test",
      }),
    );
    const result = await createLlmProvider("org-1", runtime).generate(layoutRequest);
    expect(result.response).toEqual({ type: "container" });
    expect(result.model).toBe("claude-test");
  });

  it("classifies a provider/gateway failure as AI_PROVIDER_UNAVAILABLE (503, not retried as output)", async () => {
    const { runtime } = runtimeWith(async () => {
      throw new ModelGatewayError(
        "Model attempt failed",
        { type: "provider_error", message: "429", status: 429, retryable: true },
        [],
      );
    });
    const provider = createLlmProvider("org-1", runtime);
    await expect(provider.generate(layoutRequest)).rejects.toBeInstanceOf(
      AIProviderUnavailableError,
    );
    await expect(provider.generate(layoutRequest)).rejects.toMatchObject({
      code: "AI_PROVIDER_UNAVAILABLE",
      httpStatus: 503,
    });
  });

  it("raises ContentParseError — and only that — for unparseable model content", async () => {
    const { runtime } = runtimeWith(async () => outputOf("not json at all"));
    const cause = await createLlmProvider("org-1", runtime)
      .generate(layoutRequest)
      .catch((error: unknown) => error);
    expect(cause).toBeInstanceOf(ContentParseError);
    // The tokens the provider already charged travel on the error so the pipeline can charge them
    // to the run (AG/AIG review AIG-01/AIG-02); `outputOf` reports a total of 11.
    expect(cause).toMatchObject({ tokens: 11 });
  });

  it("propagates typed llm errors from selection (missing default/allowlist/vault) untouched", async () => {
    const generationFailure = llmError(
      "LLM_NO_DEFAULT_MODEL",
      "No default model is configured for platform-funded runs",
    );
    const { runtime, requests } = runtimeWith(async () => outputOf("{}"));
    runtime.resolveModel = vi.fn(async () => {
      throw generationFailure;
    });
    const cause = await createLlmProvider("org-1", runtime)
      .generate(layoutRequest)
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    expect(isLlmError(cause)).toBe(true);
    if (isLlmError(cause)) expect(cause.code).toBe("LLM_NO_DEFAULT_MODEL");
    expect(requests).toHaveLength(0);
  });

  it("propagates a typed llm error thrown by the gateway's credential resolver", async () => {
    const vaultError = llmError("LLM_VAULT_UNAVAILABLE", "Vault is unreachable");
    const { runtime } = runtimeWith(async () => {
      throw vaultError;
    });
    const cause = await createLlmProvider("org-1", runtime)
      .generate(layoutRequest)
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    expect(isLlmError(cause)).toBe(true);
    if (isLlmError(cause)) expect(cause.code).toBe("LLM_VAULT_UNAVAILABLE");
  });

  it("resolves one provider per org through the resolver factory", async () => {
    const { runtime, resolveModel } = runtimeWith(async () => outputOf("{}"));
    const resolveProvider = createLlmGenerationResolver(runtime);
    expect(typeof resolveProvider).toBe("function");
    const provider = await resolveProvider("org-7");
    await provider.generate(layoutRequest);
    expect(resolveModel).toHaveBeenCalledWith({ orgId: "org-7" });
  });

  it("forwards the run actor, fallback models and attempt lifecycle to selection and the gateway", async () => {
    const requests: ModelCallInput[] = [];
    const gateway: ModelGateway = {
      async generate(request) {
        requests.push(request);
        return outputOf('{"type":"container"}');
      },
    };
    const lifecycle = { beforeAttempt: vi.fn(async () => {}) };
    const resolveModel = vi.fn(async () => ({
      model: MODEL,
      credentialId: "cred-byok",
      funding: "tenant" as const,
      userId: "user-1",
      agentType: "site_builder",
      channel: "worker",
      fallbackModels: [
        { providerId: "prov-openai", modelId: "gpt-fallback", funding: "platform" as const },
      ],
      lifecycle,
    }));
    const resolveProvider = createLlmGenerationResolver({ gateway, resolveModel });
    const actor = {
      userId: "user-1",
      agentType: "site_builder",
      channel: "worker",
      runId: "task-1",
      taskId: "task-1",
      runTokensUsed: 18,
    };
    const provider = await resolveProvider("org-7", actor);
    await provider.generate(layoutRequest);
    // Selection receives the inherited actor (tool-called run context).
    expect(resolveModel).toHaveBeenCalledWith({ orgId: "org-7", actor });
    // The gateway gets the pinned context, the cross-model fallback and the per-attempt lifecycle.
    expect(requests[0]).toMatchObject({
      orgId: "org-7",
      model: MODEL,
      credentialId: "cred-byok",
      funding: "tenant",
      userId: "user-1",
      agentType: "site_builder",
      channel: "worker",
      fallbackModels: [{ providerId: "prov-openai", modelId: "gpt-fallback", funding: "platform" }],
      lifecycle,
    });
  });
});

describe("the explicit mock double (test-only, never selected by runtime)", () => {
  it("declares itself as the mock and answers from the target registry", async () => {
    const provider = createMockProvider();
    expect(provider.kind).toBe("mock");
    const result = await provider.generate({ prompt: "signup", targetType: "form" });
    expect(result.model).toBe("mock");
    expect(result.tokens).toBe(0);
    expect(result.response).toMatchObject({ title: "Generated form" });
  });

  it("is not wired by createAIPipeline: a missing provider fails rather than returning mock output", async () => {
    const { createAIPipeline } = await import("./service");
    const pipeline = createAIPipeline({});
    await expect(pipeline.generateLayout("org-1", "x", {})).rejects.toMatchObject({
      code: "AI_PROVIDER_UNAVAILABLE",
    });
  });
});
