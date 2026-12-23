import { AIProviderUnavailableError, ContentParseError } from "./errors";
import { envOpenAiApiKey, openAiCompatibleBaseUrl, openAiCompatibleModelId } from "./llm-env";

import type { LLMProvider } from "./ports";
import { AI_GENERATION_TARGET_REGISTRY, type AIGenerationTarget } from "./targets";

/**
 * The provider's system prompt is `req.systemPrompt` when the call supplies one (the `form` target
 * does: its instructions depend on the tenant's field allowlist, locales and vertical), and the
 * target registry's entry otherwise. One lookup, no per-target branch in a provider.
 */
function systemPromptFor(req: { systemPrompt?: string; targetType: AIGenerationTarget }): string {
  return req.systemPrompt ?? AI_GENERATION_TARGET_REGISTRY[req.targetType].systemPrompt;
}

/**
 * Reads the HTTP envelope, distinguishing "the provider refused or failed" from "the model answered
 * with something unparseable".
 *
 * Before this, both adapters parsed the body without looking at `response.ok`: a 401/429/5xx body has no
 * `choices`/`content`, so the content defaulted to `"{}"`, the validator refused it, and the pipeline
 * retried a rejected API key — reporting `FORM_GENERATION_INVALID` (422, "your description was bad")
 * after two paid calls instead of `AI_PROVIDER_UNAVAILABLE` (503). A non-JSON body (an HTML error page
 * from a gateway) threw a `SyntaxError`, which the retry logic read as unparseable output.
 *
 * The rule now: the envelope is the provider's, so a non-2xx status or a body that is not JSON is the
 * provider failing (503, no retry). Only `JSON.parse` of the *extracted content* is model output, and
 * that `SyntaxError` is the one the pipeline retries.
 */
async function callProvider(url: string, init: RequestInit, provider: string): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (error) {
    // A transport failure is the provider being unreachable, and it is classified *here* so the
    // pipeline never has to guess: a blanket catch around the call would turn a storage failure or a
    // programmer error into the same 503.
    throw new AIProviderUnavailableError(
      `the ${provider} LLM provider could not be reached: ${(error as Error).message}`,
    );
  }
}

async function readEnvelope(response: Response, provider: string): Promise<any> {
  if (!response.ok) {
    const status = `${response.status}${response.statusText ? ` ${response.statusText}` : ""}`;
    throw new AIProviderUnavailableError(`the ${provider} LLM provider answered ${status}`);
  }
  try {
    return await response.json();
  } catch (error) {
    throw new AIProviderUnavailableError(
      `the ${provider} LLM provider returned a body that is not JSON: ${(error as Error).message}`,
    );
  }
}

export function createLLMProvider(): LLMProvider {
  const openaiKey = envOpenAiApiKey();
  const anthropicKey = process.env.ANTHROPIC_API_KEY?.trim();

  if (openaiKey) return createOpenAIProvider(openaiKey);
  if (anthropicKey) return createAnthropicProvider(anthropicKey);

  return createMockProvider();
}

export function createLLMProviderForApiKey(
  provider: "openai" | "anthropic",
  apiKey: string,
): LLMProvider {
  if (provider === "openai") return createOpenAIProvider(apiKey);
  return createAnthropicProvider(apiKey);
}

function createOpenAIProvider(apiKey: string): LLMProvider {
  const chatUrl = `${openAiCompatibleBaseUrl() ?? "https://api.openai.com/v1"}/chat/completions`;
  const model = openAiCompatibleModelId();

  return {
    kind: "live",
    async generate(req) {
      const response = await callProvider(
        chatUrl,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            model,
            messages: [
              { role: "system", content: systemPromptFor(req) },
              { role: "user", content: req.prompt },
            ],
            max_tokens: req.maxTokens ?? 2000,
            response_format: { type: "json_object" },
          }),
        },
        "OpenAI",
      );

      const data = await readEnvelope(response, "OpenAI");
      const content = data.choices?.[0]?.message?.content ?? "{}";
      const tokens = data.usage?.total_tokens ?? 0;

      return {
        // The only retryable failure: malformed *content* is model output; the envelope above is not.
        response: parseContent(content, "OpenAI", tokens),
        model: data.model ?? model,
        tokens,
      };
    },
  };
}

function createAnthropicProvider(apiKey: string): LLMProvider {
  return {
    kind: "live",
    async generate(req) {
      const response = await callProvider(
        "https://api.anthropic.com/v1/messages",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-api-key": apiKey,
            "anthropic-version": "2023-06-01",
          },
          body: JSON.stringify({
            model: "claude-sonnet-4-20250514",
            max_tokens: req.maxTokens ?? 2000,
            system: systemPromptFor(req),
            messages: [{ role: "user", content: `${req.prompt}\n\nRespond with valid JSON only.` }],
          }),
        },
        "Anthropic",
      );

      const data = await readEnvelope(response, "Anthropic");
      const content = data.content?.[0]?.text ?? "{}";
      const tokens = (data.usage?.input_tokens ?? 0) + (data.usage?.output_tokens ?? 0);

      return {
        response: parseContent(extractJson(content), "Anthropic", tokens),
        model: data.model ?? "claude-sonnet-4-20250514",
        tokens,
      };
    },
  };
}

/**
 * The no-credentials double: a deterministic sample per target, named as the mock in every result it produces.
 *
 * Exported for tests that need the pipeline to run on the double regardless of the host's credentials — the
 * alternative is a copy of this generator, which is exactly the drift `targets.ts` exists to prevent.
 */
export function createMockProvider(): LLMProvider {
  return {
    // The one provider that may claim the degraded mode: no credentials are configured, so the answer
    // is a sample and the result says so (`mode: "mock"`).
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

/**
 * The one place model content becomes a value.
 *
 * Every other JSON parse in this module reads the HTTP envelope (after `response.ok`), and every other
 * throw is a typed provider failure — so a captured `ContentParseError` in the pipeline can only mean
 * "the model answered with something that is not JSON", which is the one thing worth retrying.
 */
function parseContent<T>(text: string, provider: string, tokens = 0): T {
  try {
    return JSON.parse(text) as T;
  } catch (error) {
    throw new ContentParseError(
      `the ${provider} model content is not JSON: ${(error as Error).message}`,
      tokens,
    );
  }
}

function extractJson(text: string): string {
  const match = text.match(/\{[\s\S]*\}/);
  return match ? match[0] : "{}";
}
