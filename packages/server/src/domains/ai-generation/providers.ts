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
    async generate(req) {
      const response = await fetch(chatUrl, {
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
      });

      const data = (await response.json()) as any;
      const content = data.choices?.[0]?.message?.content ?? "{}";

      return {
        response: JSON.parse(content),
        model: data.model ?? model,
        tokens: data.usage?.total_tokens ?? 0,
      };
    },
  };
}

function createAnthropicProvider(apiKey: string): LLMProvider {
  return {
    async generate(req) {
      const response = await fetch("https://api.anthropic.com/v1/messages", {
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
      });

      const data = (await response.json()) as any;
      const content = data.content?.[0]?.text ?? "{}";

      return {
        response: JSON.parse(extractJson(content)),
        model: data.model ?? "claude-sonnet-4-20250514",
        tokens: (data.usage?.input_tokens ?? 0) + (data.usage?.output_tokens ?? 0),
      };
    },
  };
}

function createMockProvider(): LLMProvider {
  return {
    async generate(req) {
      return {
        response: AI_GENERATION_TARGET_REGISTRY[req.targetType].devResponse(req.prompt),
        model: "mock",
        tokens: 0,
      };
    },
  };
}

function extractJson(text: string): string {
  const match = text.match(/\{[\s\S]*\}/);
  return match ? match[0] : "{}";
}
