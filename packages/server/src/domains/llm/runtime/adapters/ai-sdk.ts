import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAI } from "@ai-sdk/openai";
import { APICallError, generateText, jsonSchema, type ModelMessage, type ToolSet, tool } from "ai";
import { noteSwallowed } from "../../../../platform/swallowed";
import { assertProviderBaseUrlAllowed } from "../../provider-url";
import {
  type CanonicalMessage,
  type CanonicalPart,
  type ModelCallErrorInfo,
  type ModelToolDescriptor,
  type ModelTransport,
  ModelTransportError,
  type TransportInput,
  type TransportOutput,
} from "../types";

/**
 * Provider adapter: the Vercel AI SDK is used only for the single-step provider call.
 *
 * The transport is chosen from the provider row (`providerKind` + `baseUrl`): `openai_compatible`
 * uses the OpenAI chat-completions shape against the row's base URL; `anthropic` uses the Anthropic
 * messages shape. No provider base URL or credential comes from the environment.
 *
 * `generateText` is called with `maxRetries: 0` (so the gateway is the only retry layer), with
 * tools that have no `execute` function (so the SDK never runs a tool or a loop) and no custom
 * stop condition beyond its one-step default. We map our canonical transcript to its messages and
 * map its response back, preserving per-part provider metadata (Anthropic signed thinking).
 */

interface AiSdkPrompt {
  system?: string;
  messages: ModelMessage[];
}

type AssistantModelMessage = Extract<ModelMessage, { role: "assistant" }>;
type ToolModelMessage = Extract<ModelMessage, { role: "tool" }>;
type AssistantContentPart = Exclude<AssistantModelMessage["content"], string>[number];
type ToolContentPart = ToolModelMessage["content"][number];
type ProviderOptions = NonNullable<AssistantModelMessage["providerOptions"]>;
type JsonValue = Extract<
  Extract<ToolContentPart, { type: "tool-result" }>["output"],
  { type: "json" }
>["value"];
type JsonSchemaInput = Parameters<typeof jsonSchema>[0];

/** Round-trip through JSON: provider options must be plain JSON and keep their wire shape. */
function providerOptionsOf(
  value: Record<string, unknown> | undefined,
): ProviderOptions | undefined {
  if (!value) return undefined;
  return JSON.parse(JSON.stringify(value)) as ProviderOptions;
}

function jsonValueOf(value: unknown): JsonValue {
  if (value === undefined) return null;
  const serialized = JSON.stringify(value);
  return (serialized === undefined ? null : JSON.parse(serialized)) as JsonValue;
}

/** Extract the system prompt and map our canonical transcript to AI SDK messages. */
export function toAiSdkPrompt(messages: readonly CanonicalMessage[]): AiSdkPrompt {
  const systemParts: string[] = [];
  const mapped: ModelMessage[] = [];
  for (const message of messages) {
    if (message.role === "system") {
      const text = message.content
        .filter((part): part is Extract<CanonicalPart, { type: "text" }> => part.type === "text")
        .map((part) => part.text)
        .join("\n");
      if (text) systemParts.push(text);
      continue;
    }
    if (message.role === "user") {
      const text = message.content
        .filter((part): part is Extract<CanonicalPart, { type: "text" }> => part.type === "text")
        .map((part) => part.text)
        .join("\n");
      mapped.push({ role: "user", content: text });
      continue;
    }
    if (message.role === "assistant") {
      const content: AssistantContentPart[] = [];
      const messageProviderOptions = providerOptionsOf(message.providerOptions);
      for (const part of message.content) {
        const partProviderOptions = providerOptionsOf(part.providerOptions);
        if (part.type === "text") {
          content.push({
            type: "text",
            text: part.text,
            ...(partProviderOptions ? { providerOptions: partProviderOptions } : {}),
          });
        } else if (part.type === "reasoning") {
          content.push({
            type: "reasoning",
            text: part.text,
            ...(partProviderOptions ? { providerOptions: partProviderOptions } : {}),
          });
        } else if (part.type === "tool_call") {
          content.push({
            type: "tool-call",
            toolCallId: part.toolCallId,
            toolName: part.toolName,
            input: part.args,
            ...(partProviderOptions ? { providerOptions: partProviderOptions } : {}),
          });
        }
      }
      mapped.push({
        role: "assistant",
        content,
        ...(messageProviderOptions ? { providerOptions: messageProviderOptions } : {}),
      });
      continue;
    }
    if (message.role === "tool") {
      const content: ToolContentPart[] = [];
      const messageProviderOptions = providerOptionsOf(message.providerOptions);
      for (const part of message.content) {
        if (part.type !== "tool_result") continue;
        const partProviderOptions = providerOptionsOf(part.providerOptions);
        const value = part.error
          ? { error: { type: part.error.type, message: part.error.message } }
          : part.result;
        content.push({
          type: "tool-result",
          toolCallId: part.toolCallId,
          toolName: part.toolName,
          output: { type: "json", value: jsonValueOf(value) },
          ...(partProviderOptions ? { providerOptions: partProviderOptions } : {}),
        });
      }
      mapped.push({
        role: "tool",
        content,
        ...(messageProviderOptions ? { providerOptions: messageProviderOptions } : {}),
      });
    }
  }
  return {
    ...(systemParts.length > 0 ? { system: systemParts.join("\n\n") } : {}),
    messages: mapped,
  };
}

function toAiSdkTools(tools: readonly ModelToolDescriptor[]): ToolSet {
  const result: ToolSet = {};
  for (const descriptor of tools) {
    result[descriptor.name] = tool({
      description: descriptor.description,
      inputSchema: jsonSchema(descriptor.inputSchema as unknown as JsonSchemaInput),
    });
  }
  return result;
}

function providerMetadata(part: {
  providerMetadata?: unknown;
}): Record<string, unknown> | undefined {
  return part.providerMetadata && typeof part.providerMetadata === "object"
    ? (part.providerMetadata as Record<string, unknown>)
    : undefined;
}

function responseMessageOf(content: readonly unknown[]): CanonicalMessage {
  const parts: CanonicalPart[] = [];
  for (const raw of content) {
    if (typeof raw !== "object" || raw === null) continue;
    const part = raw as Record<string, unknown>;
    if (part.type === "text" && typeof part.text === "string") {
      const meta = providerMetadata(part);
      parts.push({ type: "text", text: part.text, ...(meta ? { providerOptions: meta } : {}) });
      continue;
    }
    if (part.type === "reasoning" && typeof part.text === "string") {
      const meta = providerMetadata(part);
      parts.push({
        type: "reasoning",
        text: part.text,
        ...(meta ? { providerOptions: meta } : {}),
      });
      continue;
    }
    if (part.type === "tool-call") {
      const meta = providerMetadata(part);
      parts.push({
        type: "tool_call",
        toolCallId: String(part.toolCallId ?? ""),
        toolName: String(part.toolName ?? ""),
        args: part.input,
        ...(meta ? { providerOptions: meta } : {}),
      });
    }
  }
  return { role: "assistant", content: parts };
}

export interface AiSdkStepOptions {
  /** A real provider model or an `ai/test` mock. */
  model: Parameters<typeof generateText>[0]["model"];
  request: TransportInput;
}

/**
 * Run the single AI SDK step for one request. Exported separately from provider construction so
 * tests can pass an `ai/test` mock model and assert the exact call settings (no retries, no tool
 * execution) and canonical mapping without a network or credentials.
 */
export async function runAiSdkStep(input: AiSdkStepOptions): Promise<TransportOutput> {
  const prompt = toAiSdkPrompt(input.request.messages);
  const tools = toAiSdkTools(input.request.tools);
  const result = await generateText({
    model: input.model,
    ...(prompt.system ? { system: prompt.system } : {}),
    messages: prompt.messages,
    tools,
    maxRetries: 0,
    ...(input.request.abortSignal ? { abortSignal: input.request.abortSignal } : {}),
    ...(input.request.maxOutputTokens !== undefined
      ? { maxOutputTokens: input.request.maxOutputTokens }
      : {}),
    ...(input.request.toolChoice ? { toolChoice: input.request.toolChoice } : {}),
    ...(input.request.providerOptions
      ? {
          providerOptions: input.request.providerOptions as unknown as Parameters<
            typeof generateText
          >[0]["providerOptions"],
        }
      : {}),
  });

  return {
    message: responseMessageOf(result.content as unknown[]),
    finishReason: result.finishReason,
    ...(result.rawFinishReason !== undefined ? { rawFinishReason: result.rawFinishReason } : {}),
    usage: result.usage,
    ...(result.response?.id ? { responseId: result.response.id } : {}),
    ...(result.providerMetadata
      ? { providerMetadata: result.providerMetadata as Record<string, unknown> }
      : {}),
  };
}

function parseRetryAfter(
  headers: Headers | Record<string, string> | undefined,
): number | undefined {
  if (!headers) return undefined;
  const get = (name: string): string | null => {
    if (headers instanceof Headers) return headers.get(name);
    const found = Object.entries(headers).find(([key]) => key.toLowerCase() === name);
    return found?.[1] ?? null;
  };
  const ms = get("retry-after-ms");
  if (ms && /^\d+$/.test(ms.trim())) return Number(ms.trim());
  const value = get("retry-after");
  if (!value) return undefined;
  if (/^\d+$/.test(value.trim())) return Number(value.trim()) * 1000;
  const date = Date.parse(value);
  if (!Number.isNaN(date)) return Math.max(0, date - Date.now());
  return undefined;
}

function quotaError(status: number | undefined, body: unknown): boolean {
  if (status !== 402 && status !== 403 && status !== 429) return false;
  let text: string;
  try {
    text = typeof body === "string" ? body : JSON.stringify(body ?? "");
  } catch (cause) {
    noteSwallowed("llm.runtime.ai-sdk#quota-body", cause);
    text = "";
  }
  return /quota|billing|insufficient[_-]?quota|credit/i.test(text);
}

function connectFailure(cause: unknown): boolean {
  const codes = new Set<string>();
  const messages: string[] = [];
  let current: unknown = cause;
  for (let depth = 0; depth < 6 && current; depth += 1) {
    if (typeof current === "object") {
      const record = current as {
        code?: unknown;
        errno?: unknown;
        message?: unknown;
        cause?: unknown;
      };
      if (typeof record.code === "string") codes.add(record.code.toUpperCase());
      if (typeof record.errno === "string") codes.add(record.errno.toUpperCase());
      if (typeof record.message === "string") messages.push(record.message);
      if ("cause" in record) {
        current = record.cause;
        continue;
      }
    }
    break;
  }
  if (
    ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH", "ECONNABORTED"].some(
      (code) => codes.has(code),
    )
  ) {
    return true;
  }
  return codes.size === 0 && /fetch failed/i.test(messages.join(" "));
}

function transportErrorOf(cause: unknown): ModelTransportError {
  const transport = findTransportError(cause);
  if (transport) return transport;
  if (cause instanceof APICallError) {
    const status = cause.statusCode;
    // A redirect is never followed: the guarded fetch uses `redirect: "manual"` and reports 3xx as a
    // typed non-retryable failure. The SDK wraps a thrown fetch error in APICallError; mapping the
    // status here as well covers any provider/SDK path that surfaces the 3xx response directly.
    if (status !== undefined && status >= 300 && status < 400) return redirectError(status);
    const quota = quotaError(status, cause.data);
    const auth = status === 401 || (status === 403 && !quota);
    const headers = cause.responseHeaders;
    const usage = usageFromApiError(cause);
    const retryable =
      cause.isRetryable === true ? true : cause.isRetryable === false ? false : undefined;
    const reachedModel = status !== undefined ? status >= 500 : !connectFailure(cause);
    const info: ModelCallErrorInfo = {
      type: status === undefined && retryable ? "network" : "provider_error",
      message: "Provider request failed",
      ...(status !== undefined ? { status } : {}),
      ...(auth ? { auth: true, retryable: false } : {}),
      ...(quota ? { quota: true, retryable: false } : {}),
      ...(parseRetryAfter(headers) !== undefined ? { retryAfterMs: parseRetryAfter(headers) } : {}),
      ...(retryable !== undefined ? { retryable } : {}),
      ...(usage !== undefined ? { usage } : {}),
      reachedModel,
    };
    return new ModelTransportError("Provider request failed", info);
  }
  if (cause instanceof Error && (cause.name === "AbortError" || cause.name === "TimeoutError")) {
    return new ModelTransportError("Model attempt aborted", {
      type: "aborted",
      message: "Model attempt aborted",
    });
  }
  const message = cause instanceof Error ? cause.message : String(cause);
  const network =
    /fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|socket hang up|network/i.test(
      message,
    );
  return new ModelTransportError("Provider transport failed", {
    type: network ? "network" : "transport_error",
    message: network ? "Provider network failure" : "Provider transport failure",
    retryable: network,
    reachedModel: network ? !connectFailure(cause) : false,
  });
}

const REDIRECT_MESSAGE = "Provider endpoint redirect is not allowed (redirects are not followed)";

/** Typed, non-retryable failure for a 3xx provider answer (review round 2 P0-A). */
function redirectError(status: number): ModelTransportError {
  return new ModelTransportError(REDIRECT_MESSAGE, {
    type: "provider_redirect",
    message: "Provider endpoint redirect is not allowed",
    status,
    retryable: false,
    reachedModel: false,
  });
}

/** Unwrap an SDK-wrapped error to a transport error we threw from the guarded fetch. */
function findTransportError(cause: unknown): ModelTransportError | null {
  let current: unknown = cause;
  for (let depth = 0; depth < 5 && current; depth += 1) {
    if (current instanceof ModelTransportError) return current;
    if (typeof current === "object" && "cause" in current) {
      current = (current as { cause?: unknown }).cause;
      continue;
    }
    break;
  }
  return null;
}

function usageFromApiError(cause: APICallError): unknown {
  const bodies: unknown[] = [cause.data];
  if (typeof cause.responseBody === "string") {
    try {
      bodies.push(JSON.parse(cause.responseBody));
    } catch (parseCause) {
      noteSwallowed("llm.runtime.ai-sdk#error-body", parseCause);
    }
  }
  for (const body of bodies) {
    if (typeof body === "object" && body !== null && "usage" in body) {
      return (body as { usage?: unknown }).usage;
    }
  }
  return undefined;
}

export type AiSdkFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

/**
 * Guarded fetch for both provider SDKs (review round 2 P0-A): force `redirect: "manual"` so a
 * provider response can never move the server-side model call to another (internal) address, and map
 * any 3xx to a typed non-retryable `ModelTransportError`. The injectable fetch exists for tests.
 */
function createGuardedFetch(fetchImpl?: AiSdkFetch): AiSdkFetch {
  const base: AiSdkFetch = fetchImpl ?? ((input, init) => fetch(input, init));
  return async (input, init) => {
    const response = await base(input, { ...init, redirect: "manual" });
    if (response.status >= 300 && response.status < 400) {
      throw redirectError(response.status);
    }
    return response;
  };
}

/**
 * The AI SDK-backed transport used in production composition. Credentials, provider kind and base
 * URL all arrive on `TransportInput` from the gateway's resolved credential; the injectable `fetch`
 * exists for adapter tests only.
 */
export function createAiSdkTransport(options: { fetch?: AiSdkFetch } = {}): ModelTransport {
  return {
    async generate(request: TransportInput): Promise<TransportOutput> {
      try {
        // Defense in depth: re-apply the scope-aware SSRF rule at the model-call boundary too (the
        // resolver and provider create/update already enforce it; legacy/out-of-band rows and direct
        // transport callers must fail closed here as well).
        try {
          assertProviderBaseUrlAllowed(
            request.providerKind,
            request.baseUrl,
            request.providerScope,
          );
        } catch {
          throw new ModelTransportError("Provider base URL is not allowed for its scope", {
            type: "provider_endpoint_invalid",
            message: "Provider base URL is not allowed for its scope",
            retryable: false,
            reachedModel: false,
          });
        }
        const model = createProviderModel(
          request.providerKind,
          request.modelId,
          request.apiKey,
          request.baseUrl,
          createGuardedFetch(options.fetch),
        );
        return await runAiSdkStep({ model, request });
      } catch (cause) {
        throw transportErrorOf(cause);
      }
    },
  };
}

function createProviderModel(
  providerKind: TransportInput["providerKind"],
  modelId: string,
  apiKey: string,
  baseUrl: string | null,
  fetchImpl?: AiSdkFetch,
) {
  if (providerKind === "openai_compatible") {
    const client = createOpenAI({
      apiKey,
      ...(baseUrl ? { baseURL: baseUrl } : {}),
      ...(fetchImpl ? { fetch: fetchImpl } : {}),
    });
    return client.chat(modelId);
  }
  return createAnthropic({
    apiKey,
    ...(baseUrl ? { baseURL: baseUrl } : {}),
    ...(fetchImpl ? { fetch: fetchImpl } : {}),
  })(modelId);
}
