import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAI } from "@ai-sdk/openai";
import { APICallError } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it } from "vitest";
import type { CanonicalMessage, TransportInput } from "../types";
import { createAiSdkTransport, runAiSdkStep, toAiSdkPrompt } from "./ai-sdk";

const messages: CanonicalMessage[] = [
  { role: "system", content: [{ type: "text", text: "system prompt" }] },
  { role: "user", content: [{ type: "text", text: "do it" }] },
  {
    role: "assistant",
    content: [
      {
        type: "reasoning",
        text: "thinking",
        providerOptions: { anthropic: { signature: "sig-1" } },
      },
      { type: "text", text: "calling" },
      {
        type: "tool_call",
        toolCallId: "call_1",
        toolName: "readDocument",
        args: { documentId: "d1" },
      },
    ],
  },
  {
    role: "tool",
    content: [
      {
        type: "tool_result",
        toolCallId: "call_1",
        toolName: "readDocument",
        result: { found: true, content: "data" },
      },
    ],
  },
];

function baseRequest(overrides: Partial<TransportInput> = {}): TransportInput {
  return {
    providerKind: "openai_compatible",
    baseUrl: "https://api.openai.com/v1",
    modelId: "gpt-4o-mini",
    apiKey: "test-key",
    system: undefined,
    messages,
    tools: [
      {
        name: "readDocument",
        description: "Read a document",
        inputSchema: { type: "object", properties: { documentId: { type: "string" } } },
      },
    ],
    ...overrides,
  };
}

describe("AR-C1 AI SDK adapter", () => {
  it("maps our canonical transcript to AI SDK messages without losing tool ids/provider options", () => {
    const prompt = toAiSdkPrompt(messages);
    expect(prompt.system).toBe("system prompt");
    expect(prompt.messages).toHaveLength(3);
    expect(prompt.messages[0]).toMatchObject({ role: "user", content: "do it" });
    const assistant = prompt.messages[1] as {
      role: string;
      content: Array<Record<string, unknown>>;
    };
    expect(assistant.role).toBe("assistant");
    expect(assistant.content[0]).toMatchObject({
      type: "reasoning",
      providerOptions: { anthropic: { signature: "sig-1" } },
    });
    expect(assistant.content[2]).toMatchObject({
      type: "tool-call",
      toolCallId: "call_1",
      toolName: "readDocument",
    });
    const tool = prompt.messages[2] as {
      role: string;
      content: Array<Record<string, unknown>>;
    };
    expect(tool.role).toBe("tool");
    expect(tool.content[0]).toMatchObject({
      type: "tool-result",
      toolCallId: "call_1",
      toolName: "readDocument",
    });
  });

  it("runs one AI SDK step, returns tool calls as content and never executes a tool", async () => {
    let received: unknown;
    const model = new MockLanguageModelV4({
      provider: "openai",
      modelId: "gpt-4o-mini",
      doGenerate: async (options) => {
        received = options;
        return {
          content: [
            {
              type: "reasoning",
              text: "think",
              providerMetadata: { anthropic: { signature: "s" } },
            },
            { type: "text", text: "hello" },
            {
              type: "tool-call",
              toolCallId: "call_1",
              toolName: "readDocument",
              input: JSON.stringify({ documentId: "d1" }),
            },
          ],
          finishReason: { unified: "tool-calls", raw: "tool_calls" },
          usage: {
            inputTokens: { total: 10, noCache: 8, cacheRead: 2, cacheWrite: 0 },
            outputTokens: { total: 5, text: 3, reasoning: 2 },
            raw: { prompt_tokens: 10 },
          },
          response: { id: "resp_1", modelId: "gpt-4o-mini" },
          warnings: [],
        };
      },
    });
    const response = await runAiSdkStep({
      model,
      request: baseRequest(),
    });
    expect((received as { tools?: unknown[] }).tools).toHaveLength(1);
    expect(response.finishReason).toBe("tool-calls");
    expect(response.message.content).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "reasoning", text: "think" }),
        expect.objectContaining({ type: "text", text: "hello" }),
        expect.objectContaining({
          type: "tool_call",
          toolCallId: "call_1",
          toolName: "readDocument",
          args: { documentId: "d1" },
        }),
      ]),
    );
    expect(response.usage).toMatchObject({
      inputTokens: 10,
      outputTokens: 5,
      totalTokens: 15,
    });
    expect(model.doGenerateCalls).toHaveLength(1);
  });

  it("disables SDK retries: a retryable provider error is surfaced after one provider call", async () => {
    const model = new MockLanguageModelV4({
      provider: "openai",
      modelId: "gpt-4o-mini",
      doGenerate: async () => {
        throw new APICallError({
          message: "rate limited",
          url: "https://example.invalid",
          requestBodyValues: {},
          statusCode: 429,
          responseHeaders: { "retry-after": "1" },
          responseBody: JSON.stringify({ error: { code: "rate_limit_exceeded" } }),
          isRetryable: true,
          data: { error: { code: "rate_limit_exceeded" } },
        });
      },
    });
    await expect(runAiSdkStep({ model, request: baseRequest() })).rejects.toBeInstanceOf(
      APICallError,
    );
    expect(model.doGenerateCalls).toHaveLength(1);
  });

  it("sends OpenAI the assistant tool_call id and the matching tool_call_id result", async () => {
    let body: Record<string, unknown> | undefined;
    const fakeFetch = async (_url: RequestInfo | URL, init?: RequestInit) => {
      body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          id: "chatcmpl-1",
          object: "chat.completion",
          created: 1,
          model: "gpt-4o-mini",
          choices: [
            { index: 0, message: { role: "assistant", content: "done" }, finish_reason: "stop" },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };
    const model = createOpenAI({ apiKey: "test-key", fetch: fakeFetch }).chat("gpt-4o-mini");
    await runAiSdkStep({ model, request: baseRequest() });
    const sent = (body?.messages ?? []) as Array<Record<string, unknown>>;
    const assistant = sent.find((message) => message.role === "assistant");
    const toolMessage = sent.find((message) => message.role === "tool");
    expect(JSON.stringify(assistant)).toContain("call_1");
    expect(JSON.stringify(assistant)).toContain("readDocument");
    expect(JSON.stringify(toolMessage)).toContain("call_1");
  });

  it("uses the provider row's base URL for the OpenAI-compatible transport (no env)", async () => {
    let requestedUrl = "";
    const transport = createAiSdkTransport({
      fetch: async (input) => {
        requestedUrl = typeof input === "string" ? input : input.toString();
        return new Response(
          JSON.stringify({
            id: "chatcmpl-override",
            object: "chat.completion",
            created: 1,
            model: "gpt-4o-mini",
            choices: [
              { index: 0, message: { role: "assistant", content: "done" }, finish_reason: "stop" },
            ],
            usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });
    const response = await transport.generate(
      baseRequest({ baseUrl: "https://override.example/v1" }),
    );
    expect(requestedUrl).toContain("override.example");
    expect(response.finishReason).toBe("stop");
  });

  it("sends Anthropic the signed thinking block and matching tool_use/tool_result ids", async () => {
    let body: Record<string, unknown> | undefined;
    const fakeFetch = async (_url: RequestInfo | URL, init?: RequestInit) => {
      body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          id: "msg_1",
          type: "message",
          role: "assistant",
          model: "claude-sonnet-4-20250514",
          content: [{ type: "text", text: "done" }],
          stop_reason: "end_turn",
          stop_sequence: null,
          usage: { input_tokens: 10, output_tokens: 2 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };
    const model = createAnthropic({ apiKey: "test-key", fetch: fakeFetch })(
      "claude-sonnet-4-20250514",
    );
    await runAiSdkStep({
      model,
      request: baseRequest({
        providerKind: "anthropic",
        baseUrl: null,
        modelId: "claude-sonnet-4-20250514",
      }),
    });
    const sent = (body?.messages ?? []) as Array<{ role: string; content: unknown }>;
    const assistant = sent.find((message) => message.role === "assistant");
    const user = sent.find(
      (message) =>
        message.role === "user" && JSON.stringify(message.content).includes("tool_result"),
    );
    expect(JSON.stringify(assistant)).toContain("thinking");
    expect(JSON.stringify(assistant)).toContain("sig-1");
    expect(JSON.stringify(assistant)).toContain("tool_use");
    expect(JSON.stringify(assistant)).toContain("call_1");
    expect(JSON.stringify(user)).toContain("tool_result");
    expect(JSON.stringify(user)).toContain("call_1");
  });
});
