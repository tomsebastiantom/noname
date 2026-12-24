import {
  chargeableTokens,
  type LlmFunding,
  type ModelAttemptLifecycle,
  type ModelFallbackReference,
  type ModelGateway,
  ModelGatewayError,
  type ModelReference,
} from "../llm";
import { AIProviderUnavailableError, ContentParseError } from "./errors";
import type { AgentGenerationActor, LLMInput, LLMOutput, LLMProvider } from "./ports";
import { AI_GENERATION_TARGET_REGISTRY, type AIGenerationTarget } from "./targets";

/**
 * The `ai-generation` adapter over the `llm` domain's model-call runtime (LLM RFC, plan v3 §L1).
 *
 * There is no env key, no env base URL and no model constant here: the model/credential selection
 * comes from `llm` (default chain + effective policy + Vault-backed credentials) and the provider
 * call goes through the `llm` gateway, which owns retry/transport/attempt accounting. The
 * `LLMProvider` port stays injectable so tests supply an explicit fake or the explicit mock double.
 */

/**
 * The provider's system prompt is `req.systemPrompt` when the call supplies one (the `form` target
 * does: its instructions depend on the tenant's field allowlist, locales and vertical), and the
 * target registry's entry otherwise. One lookup, no per-target branch in a provider.
 */
function systemPromptFor(req: { systemPrompt?: string; targetType: AIGenerationTarget }): string {
  return req.systemPrompt ?? AI_GENERATION_TARGET_REGISTRY[req.targetType].systemPrompt;
}

/** The actor a tool-side generation inherits from its agent run (LLM RFC §6.3/§6.4). */
export type LlmGenerationActor = AgentGenerationActor;

/** What `llm` selection resolved for one generation call, plus its per-attempt lifecycle. */
export interface LlmGenerationSelection {
  model: ModelReference;
  credentialId?: string | null;
  funding?: LlmFunding;
  userId?: string | null;
  agentType?: string | null;
  channel?: string | null;
  /** Cross-model platform fallback after a BYOK model fails (only when the org allows it). */
  fallbackModels?: readonly ModelFallbackReference[];
  /**
   * Per-attempt admission (org/user/key monthly + per-run ceiling) and usage attribution bound to
   * this call's org/actor/run. Supplied by the composition (`domains/llm`); absent only in tests
   * that inject a fake runtime.
   */
  lifecycle?: ModelAttemptLifecycle;
}

/** The model-call seams the adapter needs from `llm`: a gateway and selection resolution. */
export interface LlmGenerationRuntime {
  gateway: ModelGateway;
  /**
   * Resolve the org's default model (and the pinned selection context) through `llm` selection.
   * The funding path/user/agent-type/channel are forwarded to the gateway so call-time credential
   * re-resolution uses the same path as selection (review S4).
   */
  resolveModel(input: {
    orgId: string;
    actor?: LlmGenerationActor;
  }): Promise<LlmGenerationSelection>;
}

function textOf(message: Awaited<ReturnType<ModelGateway["generate"]>>["message"]): string {
  return message.content
    .filter(
      (part): part is Extract<(typeof message.content)[number], { type: "text" }> =>
        part.type === "text",
    )
    .map((part) => part.text)
    .join("");
}

/**
 * The one place model content becomes a value.
 *
 * The whole message content is parsed first (OpenAI-style JSON output); a content string wrapped in
 * prose still parses via its first `{...}` block (Anthropic-style output). Anything else is
 * `ContentParseError` — the only failure the pipeline retries. Provider/transport failures never
 * reach this function as a parse error: they are classified before parsing. The tokens the provider
 * already charged for this response travel on the error so the pipeline can charge refused attempts
 * to the run (AG/AIG review: AIG-01/AIG-02).
 */
function parseContent(text: string, providerLabel: string, tokens: number): unknown {
  const candidates = [text];
  const match = text.match(/\{[\s\S]*\}/);
  if (match && match[0] !== text) candidates.push(match[0]);
  let lastError: unknown;
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate);
    } catch (cause) {
      lastError = cause;
    }
  }
  throw new ContentParseError(
    `the ${providerLabel} model content is not JSON: ${(lastError as Error).message}`,
    tokens,
  );
}

/**
 * One `LLMProvider` bound to an org, calling the `llm` gateway. Typed `LlmError`s from selection or
 * Vault (no default model, model not allowed, credential revoked/expired, Vault unconfigured/
 * unavailable) propagate as-is so the HTTP layer maps their code; a provider/transport failure is
 * `AIProviderUnavailableError` (503, never retried); unparseable model content is
 * `ContentParseError` (the one retryable failure, carrying the tokens already spent).
 */
export function createLlmProvider(
  orgId: string,
  runtime: LlmGenerationRuntime,
  actor?: LlmGenerationActor,
): LLMProvider {
  return {
    kind: "live",
    async generate(req: LLMInput): Promise<LLMOutput> {
      // Typed LLM errors from selection/Vault propagate untouched (the HTTP layer maps their code).
      const selection = await runtime.resolveModel({ orgId, ...(actor ? { actor } : {}) });
      let output: Awaited<ReturnType<ModelGateway["generate"]>>;
      try {
        output = await runtime.gateway.generate({
          orgId,
          model: selection.model,
          ...(selection.fallbackModels && selection.fallbackModels.length > 0
            ? { fallbackModels: selection.fallbackModels }
            : {}),
          ...(selection.credentialId ? { credentialId: selection.credentialId } : {}),
          ...(selection.funding ? { funding: selection.funding } : {}),
          ...(selection.userId ? { userId: selection.userId } : {}),
          ...(selection.agentType ? { agentType: selection.agentType } : {}),
          ...(selection.channel ? { channel: selection.channel } : {}),
          ...(selection.lifecycle ? { lifecycle: selection.lifecycle } : {}),
          messages: [
            {
              role: "system",
              content: [{ type: "text", text: systemPromptFor(req) }],
            },
            { role: "user", content: [{ type: "text", text: req.prompt }] },
          ],
          tools: [],
          // Preserve the legacy 2000-token default; the AI SDK would otherwise pick the provider's
          // own default, which differs between OpenAI and Anthropic.
          maxOutputTokens: req.maxTokens ?? 2000,
        });
      } catch (cause) {
        if (cause instanceof ModelGatewayError) {
          throw new AIProviderUnavailableError(
            `the LLM provider request failed: ${cause.info.message}`,
          );
        }
        // Typed LLM errors (and anything else classified) propagate untouched.
        throw cause;
      }
      const text = textOf(output.message);
      const tokens = chargeableTokens(output.usage);
      return {
        response: parseContent(text, output.providerKind, tokens),
        model: output.modelId,
        tokens,
      };
    },
  };
}

/** Per-org provider resolver over the same `llm` runtime. */
export function createLlmGenerationResolver(
  runtime: LlmGenerationRuntime,
): (orgId: string, actor?: LlmGenerationActor) => Promise<LLMProvider> {
  return async (orgId, actor) => createLlmProvider(orgId, runtime, actor);
}

/**
 * The no-credentials double: a deterministic sample per target, named as the mock in every result it produces.
 *
 * An explicit test/fixture double only — runtime never selects it (the LLM RFC removed the env/mock
 * fallback; a missing credential is a typed LLM error). Exported for tests that need the pipeline to
 * run on the double regardless of configured credentials.
 */
export function createMockProvider(): LLMProvider {
  return {
    kind: "mock",
    async generate(req) {
      return {
        response: AI_GENERATION_TARGET_REGISTRY[req.targetType].devResponse(req.prompt),
        model: "mock",
        tokens: 0,
      };
    },
  };
}
